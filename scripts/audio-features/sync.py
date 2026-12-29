#!/usr/bin/env python3
"""Operator-run incremental index sync over existing SSH; no public endpoint."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import shlex
import subprocess
import tempfile
import time
from extract import Extractor, MODEL_SHA256, ANALYSIS_VERSION


def plan(snapshot, state, now, limit, adopt_legacy=False):
    model = snapshot.get('model_sha256')
    if model is not None and (model != MODEL_SHA256 or snapshot.get('analysis_version') != ANALYSIS_VERSION):
        raise ValueError('incompatible_index')
    if model is None and not adopt_legacy:
        raise ValueError('legacy_index_requires_explicit_adoption')
    indexed = set(snapshot['indexed'])
    pending = []
    for track in snapshot['tracks']:
        if snapshot.get('source_hashes', {}).get(track['id']) == track['fingerprint']:
            continue
        if model is None and track['id'] in indexed:
            continue
        previous = state.get(track['id'], {})
        if previous.get('fingerprint') == track['fingerprint'] and (previous.get('attempts', 0) >= 3 or previous.get('retry_at', 0) > now):
            continue
        pending.append(track)
    return pending[:limit]


def atomic_state(path, state):
    temporary = path.with_suffix('.tmp')
    with temporary.open('w') as stream:
        json.dump(state, stream)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, path)


class Bridge:
    def __init__(self, config):
        self.config = config

    def command(self, action, extra=()):
        c = self.config
        remote = [c['remote_node'], c['remote_bridge'], action, c['remote_app'], c['remote_index'], *extra]
        if action == 'publish':
            remote = ['flock', '-w', '10', c['remote_index'] + '.sync.lock', *remote]
        return ['ssh', '-F', '/dev/null', '-i', c['ssh_key'], '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes',
                '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15',
                '-o', 'ServerAliveCountMax=2', '-o', 'UserKnownHostsFile=' + c['known_hosts'], c['host'], shlex.join(remote)]

    def json(self, action, value=None):
        # JSON snapshot is bounded by the bridge catalog limit; never return source bytes here.
        result = subprocess.run(self.command(action), input=json.dumps(value).encode() if value is not None else None,
                                capture_output=True, timeout=60)
        if result.returncode or len(result.stdout) > 32 * 1024 * 1024:
            raise RuntimeError('bridge_' + action + '_failed')
        return json.loads(result.stdout)

    def source(self, track, target):
        with target.open('wb') as stream:
            result = subprocess.run(self.command('source', [track['id'], track['fingerprint']]), stdout=stream,
                                    stderr=subprocess.DEVNULL, timeout=180)
        if result.returncode or target.stat().st_size <= 0 or target.stat().st_size > 512 * 1024 * 1024:
            raise RuntimeError('source_transfer_failed')


def run(config, dry_run=False):
    os.umask(0o077)
    folder = Path(config['state_dir']); folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    lock = (folder / 'sync.lock').open('a')
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        lock.close()
        return {'status': 'busy'}
    try:
        state_path = folder / 'failures.json'
        state = json.loads(state_path.read_text()) if state_path.exists() else {}
        outbox_path = folder / 'pending-vectors.json'
        outbox = json.loads(outbox_path.read_text()) if outbox_path.exists() else {}
        bridge = Bridge(config); snapshot = bridge.json('snapshot')
        limit = int(config.get('batch_size', 2))
        if not 1 <= limit <= 8:
            raise ValueError('invalid_batch_size')
        outbox = {key: value for key, value in outbox.items() if any(t['id'] == key and t['fingerprint'] == value['fingerprint'] for t in snapshot['tracks'])}
        eligible = plan(snapshot, {key: value for key, value in state.items() if key not in outbox}, time.time(), len(snapshot['tracks']), config.get('adopt_legacy_index') is True)
        total_missing = len(plan(snapshot, {}, time.time(), len(snapshot['tracks']), config.get('adopt_legacy_index') is True))
        pending = eligible[:limit]
        if dry_run:
            return {'status': 'dry_run', 'catalog': len(snapshot['tracks']), 'indexed': len(snapshot['indexed']), 'next_batch': len(pending), 'missing_sources': total_missing}
        updates = []; extractor = None
        for track in pending:
            if track['id'] in outbox:
                updates.append(outbox[track['id']])
                continue
            old = state.get(track['id'], {})
            attempts = old.get('attempts', 0) + 1 if old.get('fingerprint') == track['fingerprint'] else 1
            state[track['id']] = {'fingerprint': track['fingerprint'], 'attempts': attempts,
                'retry_at': time.time() + 120 * 2 ** (attempts - 1), 'error': 'interrupted'}
            atomic_state(state_path, state)
            try:
                with tempfile.TemporaryDirectory(prefix='audio-', dir=folder) as temporary:
                    source = Path(temporary) / 'source.audio'
                    bridge.source(track, source)
                    if extractor is None:
                        extractor = Extractor(Path(config['model_path']))
                    vector = extractor.extract(source, track.get('duration_seconds'))
                outbox[track['id']] = {'id': track['id'], 'fingerprint': track['fingerprint'], 'vector': vector}
                atomic_state(outbox_path, outbox)
                updates.append(outbox[track['id']])
            except Exception as error:
                state[track['id']] = {'fingerprint': track['fingerprint'], 'attempts': attempts,
                    'retry_at': time.time() + 120 * 2 ** (attempts - 1), 'error': type(error).__name__}
                atomic_state(state_path, state)
        if updates or snapshot.get('model_sha256') is None:
            result = bridge.json('publish', {'expected_digest': snapshot['digest'], 'model_sha256': MODEL_SHA256,
                'analysis_version': ANALYSIS_VERSION, 'seed_legacy': config.get('adopt_legacy_index') is True, 'updates': updates})
            for track_id in result['applied']:
                state.pop(track_id, None)
                outbox.pop(track_id, None)
            atomic_state(outbox_path, outbox)
        else:
            result = {'applied': []}
        allowed = {track['id'] for track in snapshot['tracks']}
        state = {key: value for key, value in state.items() if key in allowed}
        atomic_state(state_path, state)
        summary = {'status': 'ok', 'catalog': len(snapshot['tracks']), 'previously_indexed': len(snapshot['indexed']),
                   'attempted': len(pending), 'added': len(result['applied']), 'remaining_sources': total_missing-len(result['applied']), 'failed_sources': len(state), 'time': time.time()}
        atomic_state(folder / 'status.json', summary)
        return summary
    finally:
        lock.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', required=True, type=Path)
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args()
    try:
        print(json.dumps(run(json.loads(args.config.read_text()), args.dry_run)))
    except Exception as error:
        print(json.dumps({'status': 'error', 'error': type(error).__name__}))
        raise SystemExit(1)
