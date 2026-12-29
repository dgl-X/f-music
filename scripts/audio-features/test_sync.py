import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from extract import windows_for_duration, bounded_process, MODEL_SHA256, ANALYSIS_VERSION
from sync import plan, atomic_state, run


class SyncTest(unittest.TestCase):
    def snapshot(self):
        return {'digest': 'fixture_digest', 'model_sha256': MODEL_SHA256, 'analysis_version': ANALYSIS_VERSION, 'indexed': ['old'],
                'source_hashes': {'old': 'same'}, 'tracks': [{'id': 'old', 'fingerprint': 'same'}, {'id': 'new', 'fingerprint': 'new'}]}

    def test_only_new_and_changed_tracks_with_bounded_retries(self):
        snapshot = self.snapshot()
        self.assertEqual([x['id'] for x in plan(snapshot, {}, 100, 2)], ['new'])
        self.assertEqual(plan(snapshot, {'new': {'fingerprint': 'new', 'attempts': 3}}, 100, 2), [])
        self.assertEqual(plan(snapshot, {'new': {'fingerprint': 'new', 'retry_at': 101}}, 100, 2), [])
        self.assertEqual(len(plan(snapshot, {'new': {'fingerprint': 'old', 'attempts': 3}}, 100, 2)), 1)

    def test_model_and_legacy_safety(self):
        snapshot = self.snapshot();snapshot['model_sha256'] = 'other'
        with self.assertRaises(ValueError):
            plan(snapshot, {}, 0, 2)
        snapshot['model_sha256'] = None
        with self.assertRaises(ValueError):
            plan(snapshot, {}, 0, 2)
        self.assertEqual(len(plan(snapshot, {}, 0, 2, True)), 1)

    def test_windows_are_bounded_and_cover_different_sections(self):
        for duration in [3, 10, 29, 30, 200, 7200]:
            windows = windows_for_duration(duration)
            self.assertLessEqual(len(windows), 3)
            for start, length in windows:
                self.assertGreaterEqual(start, 0);self.assertLessEqual(start + length, duration)
                self.assertGreaterEqual(length, 3);self.assertLessEqual(length, 15)
        for duration in [0, 2, float('nan'), float('inf')]:
            with self.assertRaises(ValueError):
                windows_for_duration(duration)

    def test_process_timeout_and_output_limit(self):
        with self.assertRaises(TimeoutError):
            bounded_process([sys.executable, '-c', 'import time;time.sleep(10)'], 0.1, 100)
        with self.assertRaises(ValueError):
            bounded_process([sys.executable, '-c', 'print("x"*1000)'], 2, 10)

    def test_finished_vector_survives_failed_publication_without_second_analysis(self):
        with tempfile.TemporaryDirectory() as folder:
            config = {'state_dir': folder, 'model_path': 'fixture'}
            with patch('sync.Bridge') as bridge, patch('sync.Extractor') as extractor:
                bridge.return_value.json.side_effect = [self.snapshot(), RuntimeError('publish unavailable')]
                extractor.return_value.extract.return_value = [1] + [0] * 199
                with self.assertRaises(RuntimeError):
                    run(config)
                self.assertIn('new', json.loads((Path(folder) / 'pending-vectors.json').read_text()))
                self.assertEqual(extractor.return_value.extract.call_count, 1)
            with patch('sync.Bridge') as bridge, patch('sync.Extractor') as extractor:
                bridge.return_value.json.side_effect = [self.snapshot(), {'applied': ['new']}]
                result = run(config)
                self.assertEqual(result['added'], 1)
                extractor.assert_not_called();bridge.return_value.source.assert_not_called()
                self.assertEqual(json.loads((Path(folder) / 'failures.json').read_text()), {})
                self.assertEqual(json.loads((Path(folder) / 'pending-vectors.json').read_text()), {})

    def test_source_error_is_retried_without_blocking_uploads_or_loading_model(self):
        with tempfile.TemporaryDirectory() as folder:
            with patch('sync.Bridge') as bridge, patch('sync.Extractor') as extractor:
                bridge.return_value.json.return_value = self.snapshot()
                bridge.return_value.source.side_effect = RuntimeError('source unavailable')
                result = run({'state_dir': folder})
                self.assertEqual(result['added'], 0);self.assertEqual(result['failed_sources'], 1)
                self.assertEqual(bridge.return_value.json.call_count, 1)
                extractor.assert_not_called()
                self.assertEqual(json.loads((Path(folder) / 'failures.json').read_text())['new']['attempts'], 1)

    def test_atomic_checkpoint_and_dry_run_no_model_no_source(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'state.json';atomic_state(path, {'ok': 1})
            self.assertEqual(json.loads(path.read_text()), {'ok': 1})
            with patch('sync.Bridge') as bridge, patch('sync.Extractor') as extractor:
                bridge.return_value.json.return_value = self.snapshot()
                result = run({'state_dir': folder}, dry_run=True)
                self.assertEqual(result['next_batch'], 1)
                extractor.assert_not_called();bridge.return_value.source.assert_not_called()


if __name__ == '__main__':
    unittest.main()
