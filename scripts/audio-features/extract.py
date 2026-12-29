"""Pinned MusiCNN analysis of local authorized audio; two CPU threads, no GPU."""
from importlib.metadata import version
import hashlib
import json
import math
import os
from pathlib import Path
import selectors
import subprocess
import time

for key, value in {'CUDA_VISIBLE_DEVICES': '-1', 'OMP_NUM_THREADS': '2', 'OPENBLAS_NUM_THREADS': '2',
                   'MKL_NUM_THREADS': '2', 'TF_NUM_INTRAOP_THREADS': '2', 'TF_NUM_INTEROP_THREADS': '1',
                   'TF_CPP_MIN_LOG_LEVEL': '2'}.items():
    os.environ[key] = value
MODEL_SHA256 = 'cdea0722bcee7f731286843f2233e3aa69887bb5c3e2dce011eff55f38d04f3e'
ANALYSIS_VERSION = 'musicnn-three-windows-v1'
RATE = 16000


def digest_file(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def bounded_process(command, timeout, maximum_bytes):
    process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    out, err = bytearray(), bytearray()
    selector = selectors.DefaultSelector()
    try:
        selector.register(process.stdout, selectors.EVENT_READ, out)
        selector.register(process.stderr, selectors.EVENT_READ, err)
        deadline = time.monotonic() + timeout
        while selector.get_map():
            if time.monotonic() >= deadline:
                raise TimeoutError('media_timeout')
            for key, _ in selector.select(0.2):
                chunk = os.read(key.fileobj.fileno(), 65536)
                if not chunk:
                    selector.unregister(key.fileobj)
                else:
                    key.data.extend(chunk)
                    if len(out) > maximum_bytes or len(err) > 65536:
                        raise ValueError('media_output_limit')
        if process.wait(timeout=2):
            raise ValueError('media_decode_failed')
        return bytes(out)
    finally:
        if process.poll() is None:
            process.kill()
        process.wait()
        selector.close()
        process.stdout.close()
        process.stderr.close()


def windows_for_duration(duration):
    if not math.isfinite(duration) or duration < 3:
        raise ValueError('audio_too_short')
    margin = 5 * RATE if duration >= 30 else 0
    usable = math.floor(duration * RATE) - 2 * margin
    count = min(3, max(1, usable // (3 * RATE)))
    length = min(15 * RATE, usable // count)
    starts = [margin + i * (usable - length) // (count - 1) for i in range(count)] if count > 1 else [margin]
    return [(start / RATE, length / RATE) for start in starts]


class Extractor:
    def __init__(self, model_path):
        if version('essentia-tensorflow') != '2.1b6.dev1389' or version('numpy') != '2.5.4':
            raise ValueError('extractor_dependency_mismatch')
        if digest_file(model_path) != MODEL_SHA256:
            raise ValueError('model_hash_mismatch')
        import numpy as np
        from essentia.standard import TensorflowPredictMusiCNN
        self.np = np
        self.model = TensorflowPredictMusiCNN(graphFilename=str(model_path), output='model/dense/BiasAdd',
                                            batchSize=32, patchSize=187, patchHopSize=93, lastPatchMode='repeat')

    def extract(self, path, declared_duration=None):
        np = self.np
        metadata = json.loads(bounded_process(['ffprobe', '-protocol_whitelist', 'file,pipe', '-v', 'error',
                              '-show_entries', 'stream=codec_type,duration:format=duration', '-of', 'json', str(path)], 15, 65536))
        audio = [stream for stream in metadata.get('streams', []) if stream.get('codec_type') == 'audio']
        if not audio:
            raise ValueError('no_audio_stream')
        duration = None
        for value in [audio[0].get('duration'), metadata.get('format', {}).get('duration'), declared_duration]:
            try:
                candidate = float(value)
                if math.isfinite(candidate) and candidate > 0:
                    duration = candidate
                    break
            except (TypeError, ValueError):
                pass
        if duration is None:
            raise ValueError('duration_missing')
        values = []
        for start, length in windows_for_duration(duration):
            signal = bounded_process(['ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error', '-threads', '1',
                '-filter_threads', '1', '-ss', str(start), '-protocol_whitelist', 'file,pipe', '-i', str(path),
                '-t', str(length), '-map', '0:a:0', '-vn', '-sn', '-dn', '-ac', '1', '-ar', str(RATE),
                '-c:a', 'pcm_f32le', '-threads', '1', '-f', 'f32le', 'pipe:1'], 30, (math.ceil(length * RATE) + RATE // 10) * 4)
            if len(signal) % 4:
                raise ValueError('incomplete_samples')
            signal = np.frombuffer(signal, dtype='<f4').copy()
            if len(signal) < RATE * 3 or not np.isfinite(signal).all() or np.max(np.abs(signal)) < 1e-10:
                raise ValueError('invalid_audio_samples')
            patches = np.asarray(self.model(signal), dtype=np.float32)
            if patches.ndim != 2 or patches.shape[1] != 200 or not len(patches) or not np.isfinite(patches).all():
                raise ValueError('invalid_embedding')
            values.append(patches.mean(axis=0, dtype=np.float64))
        vector = np.mean(values, axis=0, dtype=np.float64)
        norm = float(np.linalg.norm(vector))
        if not math.isfinite(norm) or norm < 1e-12:
            raise ValueError('invalid_embedding_norm')
        return (vector / norm).astype(np.float32).tolist()
