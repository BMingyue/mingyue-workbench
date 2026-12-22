import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import image_studio_bridge
import native_host
import register_native_host


class ColleagueCompatibilityTests(unittest.TestCase):
    def test_unpacked_extension_id_is_32_char_chromium_alphabet(self):
        with tempfile.TemporaryDirectory() as tmp:
            ext_dir = Path(tmp) / 'browser_extension'
            ext_dir.mkdir()
            eid = register_native_host.compute_unpacked_extension_id(ext_dir)
            self.assertEqual(len(eid), 32)
            self.assertTrue(all('a' <= ch <= 'p' for ch in eid))
            self.assertEqual(eid, register_native_host.compute_unpacked_extension_id(ext_dir))

    def test_register_writes_clean_data_files_without_hardcoded_personal_ids(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / 'mingyue-workbench'
            (root / 'browser_extension').mkdir(parents=True)
            (root / 'native_host.py').write_text('# stub\n', encoding='utf-8')
            with patch.dict(os.environ, {'LOCALAPPDATA': str(Path(tmp) / 'empty-appdata')}):
                res = register_native_host.register(root, write_registry=False)
            cmd_path = Path(res['cmd_path'])
            manifest_path = Path(res['manifest_path'])
            self.assertTrue(cmd_path.is_file())
            self.assertTrue(manifest_path.is_file())
            self.assertEqual(cmd_path.parent, (root / 'data' / 'native-host').resolve())
            manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
            self.assertEqual(manifest['name'], register_native_host.HOST_NAME)
            expected_main = register_native_host.compute_unpacked_extension_id(root / 'browser_extension')
            expected_colleague = register_native_host.compute_unpacked_extension_id(
                root / 'data' / 'collector-browser' / 'extension'
            )
            self.assertIn(f'chrome-extension://{expected_main}/', manifest['allowed_origins'])
            self.assertIn(f'chrome-extension://{expected_colleague}/', manifest['allowed_origins'])
            self.assertEqual(len(manifest['allowed_origins']), 2)

    def test_image_studio_bridge_discovers_parent_monorepo_without_hardcoded_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo_root = Path(tmp) / 'automated-image-pure'
            (repo_root / 'services').mkdir(parents=True)
            (repo_root / 'app.py').write_text('# studio\n', encoding='utf-8')
            wb_root = repo_root / 'mingyue-workbench'
            wb_root.mkdir()
            with patch.object(image_studio_bridge, 'ROOT', wb_root), \
                 patch.dict(os.environ, {'TEMU_IMAGE_STUDIO_DIR': '', 'TEMU_WORKBENCH_DATA': str(wb_root / 'data')}):
                found = image_studio_bridge.locate_studio_dir()
                self.assertEqual(found, repo_root.resolve())

    def test_image_studio_bridge_honors_untracked_studio_dir_override(self):
        with tempfile.TemporaryDirectory() as tmp:
            studio = Path(tmp) / 'custom-studio'
            (studio / 'services').mkdir(parents=True)
            (studio / 'app.py').write_text('# studio\n', encoding='utf-8')
            wb_root = Path(tmp) / 'standalone-wb'
            data_dir = wb_root / 'data'
            data_dir.mkdir(parents=True)
            (data_dir / 'studio-dir.txt').write_text(str(studio), encoding='utf-8')
            with patch.object(image_studio_bridge, 'ROOT', wb_root), \
                 patch.dict(os.environ, {'TEMU_IMAGE_STUDIO_DIR': '', 'TEMU_WORKBENCH_DATA': str(data_dir)}):
                found = image_studio_bridge.locate_studio_dir()
                self.assertEqual(found, studio.resolve())


class NativeHostForceRestartFallbackTests(unittest.TestCase):
    def test_falls_back_to_direct_spawn_when_scheduled_task_does_not_launch_supervisor(self):
        with patch.object(native_host, '_log'), \
             patch.object(native_host, '_has_matching_scheduled_supervisor', return_value=True), \
             patch.object(native_host, '_run_schtasks', return_value=True), \
             patch.object(native_host, '_stop_workspace_services'), \
             patch.object(native_host, '_clear_stale_vinext_lock'), \
             patch.object(native_host, '_supervisor_running', return_value=False), \
             patch.object(native_host, '_spawn_direct_services') as spawn_direct, \
             patch.object(native_host, '_probe_backend', side_effect=[None, {'version': '2026.12.09.1'}]), \
             patch.object(native_host, '_probe_frontend', return_value=True), \
             patch.object(native_host.time, 'sleep'):
            res = native_host.force_restart(wait_timeout=1.0, task_verify_timeout=0.0)
            spawn_direct.assert_called_once()
            self.assertTrue(res['ok'])
            self.assertTrue(res['fallback_direct'])
            self.assertEqual(res['error'], '')

    def test_uses_scheduled_task_without_direct_spawn_when_supervisor_starts(self):
        with patch.object(native_host, '_log'), \
             patch.object(native_host, '_has_matching_scheduled_supervisor', return_value=True), \
             patch.object(native_host, '_run_schtasks', return_value=True), \
             patch.object(native_host, '_stop_workspace_services'), \
             patch.object(native_host, '_clear_stale_vinext_lock'), \
             patch.object(native_host, '_supervisor_running', return_value=True), \
             patch.object(native_host, '_spawn_direct_services') as spawn_direct, \
             patch.object(native_host, '_probe_backend', return_value={'version': '2026.12.09.1'}), \
             patch.object(native_host, '_probe_frontend', return_value=True), \
             patch.object(native_host.time, 'sleep'):
            res = native_host.force_restart(wait_timeout=1.0, task_verify_timeout=0.0)
            spawn_direct.assert_not_called()
            self.assertTrue(res['ok'])
            self.assertFalse(res['fallback_direct'])
            self.assertEqual(res['error'], '')

    def test_failed_restart_exposes_actionable_error_field(self):
        with patch.object(native_host, '_log'), \
             patch.object(native_host, '_has_matching_scheduled_supervisor', return_value=False), \
             patch.object(native_host, '_stop_workspace_services'), \
             patch.object(native_host, '_clear_stale_vinext_lock'), \
             patch.object(native_host, '_spawn_direct_services') as spawn_direct, \
             patch.object(native_host, '_probe_backend', return_value=None), \
             patch.object(native_host, '_probe_frontend', return_value=False), \
             patch.object(native_host.time, 'sleep'):
            res = native_host.force_restart(wait_timeout=0.0, task_verify_timeout=0.0)
            spawn_direct.assert_called_once()
            self.assertFalse(res['ok'])
            self.assertEqual(res['error'], res['message'])
            self.assertTrue(bool(res['error']))


if __name__ == '__main__':
    unittest.main()
