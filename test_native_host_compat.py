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


class ImageStudioStopAndCacheTests(unittest.TestCase):
    def _mock_proc(self, pid, exe, cmdline):
        from unittest.mock import Mock
        proc = Mock()
        proc.pid = pid
        proc.exe.return_value = exe
        proc.cmdline.return_value = cmdline
        return proc

    def test_stop_is_idempotent_when_already_offline(self):
        image_studio_bridge._clear_status_cache()
        with patch.object(image_studio_bridge, '_listener_processes', return_value=[]), \
             patch.object(image_studio_bridge, '_port_open', return_value=False):
            res = image_studio_bridge.stop()
        self.assertTrue(res['ok'])
        self.assertFalse(res['stopped'])
        self.assertTrue(res['already_stopped'])
        self.assertFalse(res['online'])

    def test_stop_rejects_unrelated_process_on_18030(self):
        with tempfile.TemporaryDirectory() as tmp:
            studio = Path(tmp) / 'automated-image-pure'
            (studio / 'services').mkdir(parents=True)
            (studio / 'app.py').write_text('# studio\n', encoding='utf-8')
            foreign = self._mock_proc(999, 'C:/Other/node.exe', ['node', 'other_server.js'])
            with patch.object(image_studio_bridge, 'locate_studio_dir', return_value=studio), \
                 patch.object(image_studio_bridge, '_listener_processes', return_value=[foreign]):
                with self.assertRaisesRegex(ValueError, '其他程序占用'):
                    image_studio_bridge.stop()
                foreign.terminate.assert_not_called()

    def test_stop_terminates_verified_studio_uvicorn_tree(self):
        with tempfile.TemporaryDirectory() as tmp:
            studio = Path(tmp) / 'automated-image-pure'
            (studio / 'services').mkdir(parents=True)
            (studio / 'app.py').write_text('# studio\n', encoding='utf-8')
            cmd = ['python.exe', '-E', '-m', 'uvicorn', 'app:app', '--app-dir', str(studio), '--host', '127.0.0.1', '--port', '18030']
            parent = self._mock_proc(101, 'C:/venv/python.exe', cmd)
            child = self._mock_proc(102, 'C:/base/python.exe', cmd)
            with patch.object(image_studio_bridge, 'locate_studio_dir', return_value=studio), \
                 patch.object(image_studio_bridge, '_listener_processes', return_value=[child]), \
                 patch.object(image_studio_bridge.psutil, 'process_iter', return_value=[parent, child]), \
                 patch.object(image_studio_bridge.psutil, 'wait_procs', return_value=([parent, child], [])), \
                 patch.object(image_studio_bridge, '_port_open', return_value=False):
                res = image_studio_bridge.stop()
            self.assertTrue(res['ok'])
            self.assertTrue(res['stopped'])
            self.assertFalse(res['online'])
            parent.terminate.assert_called_once()
            child.terminate.assert_called_once()

    def test_status_uses_short_cache_and_force_bypasses(self):
        image_studio_bridge._clear_status_cache()
        fake = {'online': False, 'base_url': 'http://127.0.0.1:8030', 'can_start': True, 'can_stop': False}
        with patch.object(image_studio_bridge, '_status_uncached', return_value=fake) as uncached:
            self.assertFalse(image_studio_bridge.status()['online'])
            self.assertFalse(image_studio_bridge.status()['online'])
            self.assertEqual(uncached.call_count, 1)
            self.assertFalse(image_studio_bridge.status(force=True)['online'])
            self.assertEqual(uncached.call_count, 2)

    def test_locate_studio_dir_from_official_autostart_and_running_process(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            studio_old = root / 'studio-old'
            studio_new = root / 'studio-new'
            for d in (studio_old, studio_new):
                (d / 'services').mkdir(parents=True)
                (d / 'app.py').write_text('# studio\n', encoding='utf-8')
            local_app = root / 'localappdata'
            autostart = local_app / 'AutomatedImagePure' / 'Autostart'
            autostart.mkdir(parents=True)
            (autostart / 'old.json').write_text(
                json.dumps({'version': 1, 'enabled': True, 'project_root': str(studio_old), 'updated_at': '2026-12-01T00:00:00Z'}),
                encoding='utf-8',
            )
            (autostart / 'new.json').write_text(
                json.dumps({'version': 1, 'enabled': True, 'project_root': str(studio_new), 'updated_at': '2026-12-24T12:00:00Z'}),
                encoding='utf-8',
            )
            isolated_wb = root / 'isolated' / 'wb'
            isolated_wb.mkdir(parents=True)
            with patch.object(image_studio_bridge, 'ROOT', isolated_wb), \
                 patch.object(image_studio_bridge, '_running_studio_dirs', return_value=[]), \
                 patch.dict(os.environ, {'TEMU_IMAGE_STUDIO_DIR': '', 'TEMU_WORKBENCH_DATA': str(isolated_wb / 'data'), 'LOCALAPPDATA': str(local_app)}):
                self.assertEqual(image_studio_bridge.locate_studio_dir(), studio_new.resolve())

            running_proc = self._mock_proc(
                501,
                'C:/Python/python.exe',
                ['python.exe', '-E', '-S', '-m', 'scripts.website_on_demand', 'app:app', '--app-dir', str(studio_old), '--port', '8030'],
            )
            with patch.object(image_studio_bridge, 'ROOT', isolated_wb), \
                 patch.object(image_studio_bridge.psutil, 'process_iter', return_value=[running_proc]), \
                 patch.dict(os.environ, {'TEMU_IMAGE_STUDIO_DIR': '', 'TEMU_WORKBENCH_DATA': str(isolated_wb / 'data'), 'LOCALAPPDATA': str(local_app)}):
                self.assertEqual(image_studio_bridge.locate_studio_dir(), studio_old.resolve())

    def test_studio_base_url_reads_colleague_config_port_default_8030_and_custom_18030(self):
        with tempfile.TemporaryDirectory() as tmp:
            studio = Path(tmp) / 'automated-image-pure'
            (studio / 'services').mkdir(parents=True)
            (studio / 'app.py').write_text('# studio\n', encoding='utf-8')
            with patch.object(image_studio_bridge, 'locate_studio_dir', return_value=studio), \
                 patch.object(image_studio_bridge, '_verified_listeners', return_value=[]), \
                 patch.dict(os.environ, {'TEMU_IMAGE_STUDIO_URL': '', 'TEMU_WORKBENCH_DATA': str(Path(tmp) / 'data')}):
                self.assertEqual(image_studio_bridge.studio_base_url(), 'http://127.0.0.1:8030')
                (studio / 'config.local.json').write_text(json.dumps({'server': {'port': 18030}}), encoding='utf-8')
                self.assertEqual(image_studio_bridge.studio_base_url(), 'http://127.0.0.1:18030')

    def test_website_on_demand_recognition_passive_sleep_and_active_wake(self):
        with tempfile.TemporaryDirectory() as tmp:
            studio = Path(tmp) / 'automated-image-pure'
            (studio / 'services').mkdir(parents=True)
            (studio / 'app.py').write_text('# studio\n', encoding='utf-8')
            (studio / '启动器' / 'Windows').mkdir(parents=True)
            ps1 = studio / '启动器' / 'Windows' / 'start-local.ps1'
            ps1.write_text('# launcher\n', encoding='utf-8')

            listener = self._mock_proc(
                201,
                'C:/Python/python.exe',
                ['python.exe', '-E', '-S', '-m', 'scripts.website_on_demand', 'app:app', '--app-dir', str(studio), '--port', '8030', '--venv-python', 'C:/venv/python.exe'],
            )
            worker = self._mock_proc(
                202,
                'C:/Python/python.exe',
                ['python.exe', '-E', str(studio / 'scripts' / 'website_on_demand.py'), 'app:app', '--app-dir', str(studio), '--port', '8030', '--worker', '--idle-seconds', '120'],
            )
            launcher = self._mock_proc(
                203,
                'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
                ['powershell.exe', '-File', str(ps1), '-PortOverride', '8030', '-NoOpenBrowser'],
            )
            self.assertTrue(image_studio_bridge.is_our_studio_process(listener, studio, 8030))
            self.assertTrue(image_studio_bridge.is_our_studio_process(worker, studio, 8030))
            self.assertTrue(image_studio_bridge.is_our_studio_process(launcher, studio, 8030))
            self.assertFalse(image_studio_bridge.is_our_studio_process(launcher, studio, 18030))

            # Passive probe while sleeping: must NOT touch _port_open or _fetch_json, and hides goose_wash when absent
            image_studio_bridge._clear_status_cache()
            with patch.object(image_studio_bridge, '_resolve_studio_target', return_value=('http://127.0.0.1:8030', studio, 8030)), \
                 patch.object(image_studio_bridge, '_listener_processes', return_value=[listener]), \
                 patch.object(image_studio_bridge.psutil, 'process_iter', return_value=[listener]), \
                 patch.object(image_studio_bridge, '_port_open', side_effect=AssertionError('passive probe must not touch TCP')), \
                 patch.object(image_studio_bridge, '_fetch_json', side_effect=AssertionError('passive probe must not call HTTP')):
                st = image_studio_bridge.status(force=True, wake=False)
            self.assertTrue(st['online'])
            self.assertTrue(st['sleeping'])
            self.assertEqual(st['state'], 'sleeping')
            self.assertFalse(st['has_goose_wash'])
            self.assertNotIn('goose_wash', st['views'])
            self.assertIn('listing_hub', st['views'])

            # Active wake: probes ONLY batch/active and dianxiaomi/status (never listings/auto/status) and flips sleeping->False
            called_urls = []
            def fake_fetch(url, timeout=5.0):
                called_urls.append(url)
                return {'status': 'idle', 'recoverable_tasks': []} if 'batch/active' in url else {'browser_connected': False}

            (studio / 'services' / 'goose_wash_routes.py').write_text('# goose\n', encoding='utf-8')
            image_studio_bridge._clear_status_cache()
            with patch.object(image_studio_bridge, '_resolve_studio_target', return_value=('http://127.0.0.1:8030', studio, 8030)), \
                 patch.object(image_studio_bridge, '_listener_processes', return_value=[listener]), \
                 patch.object(image_studio_bridge.psutil, 'process_iter', return_value=[listener]), \
                 patch.object(image_studio_bridge, '_fetch_json', side_effect=fake_fetch):
                woke = image_studio_bridge.status(force=True, wake=True)
            self.assertTrue(woke['online'])
            self.assertFalse(woke['sleeping'])
            self.assertEqual(woke['state'], 'online')
            self.assertTrue(woke['has_goose_wash'])
            self.assertIn('goose_wash', woke['views'])
            self.assertFalse(any('listings/auto/status' in u for u in called_urls))

            # Stop reports ok=False honestly if port remains open
            image_studio_bridge._clear_status_cache()
            listener.is_running.return_value = False
            with patch.object(image_studio_bridge, '_resolve_studio_target', return_value=('http://127.0.0.1:8030', studio, 8030)), \
                 patch.object(image_studio_bridge, '_listener_processes', return_value=[listener]), \
                 patch.object(image_studio_bridge.psutil, 'process_iter', return_value=[listener]), \
                 patch.object(image_studio_bridge.psutil, 'wait_procs', return_value=([listener], [])), \
                 patch.object(image_studio_bridge, '_port_open', return_value=True), \
                 patch.object(image_studio_bridge.time, 'sleep'), \
                 patch.object(image_studio_bridge.time, 'monotonic', side_effect=[0.0, 10.0, 10.0, 10.0]):
                failed_stop = image_studio_bridge.stop()
            self.assertFalse(failed_stop['ok'])
            self.assertFalse(failed_stop['stopped'])


class NativeHostPullUpdateTests(unittest.TestCase):
    def _git(self, cwd: Path, *args: str):
        import subprocess
        res = subprocess.run(
            ['git', '-C', str(cwd), *args],
            capture_output=True,
            text=True,
            encoding='utf-8',
            check=True,
        )
        return res.stdout.strip()

    def _init_monorepo_pair(self, tmp: Path):
        remote = tmp / 'remote.git'
        seed = tmp / 'seed'
        col = tmp / 'colleague'
        remote.mkdir()
        seed.mkdir()
        self._git(remote, 'init', '--bare')
        self._git(seed, 'init', '-b', 'feature/mingyue-workbench')
        self._git(seed, 'config', 'user.email', 'test@example.com')
        self._git(seed, 'config', 'user.name', 'Test User')
        wb = seed / 'mingyue-workbench'
        (wb / 'browser_extension').mkdir(parents=True)
        (wb / 'app').mkdir(parents=True)
        (wb / 'backend.py').write_text('VERSION = 1\n', encoding='utf-8')
        (wb / 'app' / 'page.css').write_text('body { color: #111; }\n', encoding='utf-8')
        (wb / 'browser_extension' / 'manifest.json').write_text(
            json.dumps({
                'manifest_version': 3,
                'name': '明月工作台',
                'version': '0.33.15',
                'background': {'service_worker': 'service-worker.js', 'scripts': ['service-worker.js']},
                'browser_specific_settings': {'gecko': {'id': 'test@local'}},
            }),
            encoding='utf-8',
        )
        self._git(seed, 'add', '-A')
        self._git(seed, 'commit', '-m', 'init')
        self._git(seed, 'remote', 'add', 'origin', str(remote))
        self._git(seed, 'push', '-u', 'origin', 'feature/mingyue-workbench')

        import subprocess
        subprocess.run(
            ['git', 'clone', '-b', 'feature/mingyue-workbench', str(remote), str(col)],
            capture_output=True,
            text=True,
            check=True,
        )
        self._git(col, 'config', 'user.email', 'col@example.com')
        self._git(col, 'config', 'user.name', 'Colleague')
        return remote, seed, col

    def test_pull_update_fast_forwards_monorepo_subdir_and_syncs_collector_extension(self):
        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            _, seed, col = self._init_monorepo_pair(tmp)
            col_wb = col / 'mingyue-workbench'
            col_data = col_wb / 'data'
            col_data.mkdir(parents=True)
            (col_data / 'user.db').write_text('keep-my-data', encoding='utf-8')
            (col / 'config.local.json').write_text('{"personal":true}', encoding='utf-8')
            col_ext = col_data / 'collector-browser' / 'extension'
            col_ext.mkdir(parents=True)
            (col_ext / 'manifest.json').write_text('{"version":"0.33.15"}', encoding='utf-8')

            # Push backend + extension update on remote
            seed_wb = seed / 'mingyue-workbench'
            (seed_wb / 'backend.py').write_text('VERSION = 2\n', encoding='utf-8')
            m = json.loads((seed_wb / 'browser_extension' / 'manifest.json').read_text(encoding='utf-8'))
            m['version'] = '0.33.16'
            (seed_wb / 'browser_extension' / 'manifest.json').write_text(json.dumps(m), encoding='utf-8')
            self._git(seed, 'add', '-A')
            self._git(seed, 'commit', '-m', 'bump backend and extension')
            self._git(seed, 'push', 'origin', 'feature/mingyue-workbench')

            with patch.object(native_host, 'ROOT', col_wb), \
                 patch.object(native_host, 'DATA', col_data), \
                 patch.object(native_host, 'PORTABLE', False), \
                 patch.object(native_host, '_probe_backend', return_value={'ok': True}), \
                 patch.object(native_host, '_probe_frontend', return_value=True), \
                 patch.object(native_host, 'force_restart', return_value={'ok': True, 'message': 'restarted'}) as restart_mock:
                res = native_host.pull_update()
                self.assertTrue(res['ok'], res)
                self.assertTrue(res['updated'])
                self.assertFalse(res['already_latest'])
                self.assertEqual(res['commit_count'], 1)
                self.assertTrue(res['extension_changed'])
                self.assertEqual(res['extension_version'], '0.33.16')
                self.assertTrue(res['restarted'])
                restart_mock.assert_called_once()
                self.assertEqual((col_wb / 'backend.py').read_text(encoding='utf-8'), 'VERSION = 2\n')
                self.assertEqual((col_data / 'user.db').read_text(encoding='utf-8'), 'keep-my-data')
                self.assertEqual((col / 'config.local.json').read_text(encoding='utf-8'), '{"personal":true}')
                synced_manifest = json.loads((col_ext / 'manifest.json').read_text(encoding='utf-8'))
                self.assertEqual(synced_manifest['version'], '0.33.16')
                self.assertEqual(synced_manifest['background'], {'service_worker': 'service-worker.js'})
                self.assertNotIn('browser_specific_settings', synced_manifest)

                # Calling again reports already latest and skips restart
                restart_mock.reset_mock()
                res2 = native_host.pull_update()
                self.assertTrue(res2['ok'])
                self.assertFalse(res2['updated'])
                self.assertTrue(res2['already_latest'])
                self.assertFalse(res2['restarted'])
                restart_mock.assert_not_called()

    def test_pull_update_frontend_only_skips_restart_when_ports_healthy(self):
        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            _, seed, col = self._init_monorepo_pair(tmp)
            col_wb = col / 'mingyue-workbench'
            col_data = col_wb / 'data'
            (seed / 'mingyue-workbench' / 'app' / 'page.css').write_text('body { color: #222; }\n', encoding='utf-8')
            self._git(seed, 'add', '-A')
            self._git(seed, 'commit', '-m', 'css only')
            self._git(seed, 'push', 'origin', 'feature/mingyue-workbench')

            with patch.object(native_host, 'ROOT', col_wb), \
                 patch.object(native_host, 'DATA', col_data), \
                 patch.object(native_host, 'PORTABLE', False), \
                 patch.object(native_host, '_probe_backend', return_value={'ok': True}), \
                 patch.object(native_host, '_probe_frontend', return_value=True), \
                 patch.object(native_host, 'force_restart') as restart_mock:
                res = native_host.pull_update()
                self.assertTrue(res['ok'], res)
                self.assertTrue(res['updated'])
                self.assertFalse(res['extension_changed'])
                self.assertFalse(res['restarted'])
                restart_mock.assert_not_called()

    def test_pull_update_refuses_dirty_tracked_tree_without_discarding(self):
        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            _, _, col = self._init_monorepo_pair(tmp)
            col_wb = col / 'mingyue-workbench'
            col_data = col_wb / 'data'
            (col_wb / 'backend.py').write_text('LOCAL_EDIT = True\n', encoding='utf-8')
            with patch.object(native_host, 'ROOT', col_wb), \
                 patch.object(native_host, 'DATA', col_data):
                res = native_host.pull_update()
                self.assertFalse(res['ok'])
                self.assertIn('未提交改动', res['message'])
                self.assertEqual((col_wb / 'backend.py').read_text(encoding='utf-8'), 'LOCAL_EDIT = True\n')

    def test_pull_update_refuses_diverged_branch(self):
        with tempfile.TemporaryDirectory() as tmp_str:
            tmp = Path(tmp_str)
            _, seed, col = self._init_monorepo_pair(tmp)
            col_wb = col / 'mingyue-workbench'
            col_data = col_wb / 'data'
            (seed / 'mingyue-workbench' / 'app' / 'page.css').write_text('/* remote */\n', encoding='utf-8')
            self._git(seed, 'add', '-A')
            self._git(seed, 'commit', '-m', 'remote change')
            self._git(seed, 'push', 'origin', 'feature/mingyue-workbench')

            (col_wb / 'app' / 'page.css').write_text('/* local */\n', encoding='utf-8')
            self._git(col, 'add', '-A')
            self._git(col, 'commit', '-m', 'local diverge')

            with patch.object(native_host, 'ROOT', col_wb), \
                 patch.object(native_host, 'DATA', col_data):
                res = native_host.pull_update()
                self.assertFalse(res['ok'])
                self.assertIn('无法自动快进合并', res['message'])

    def test_pull_update_refuses_non_git_portable_dir(self):
        with tempfile.TemporaryDirectory() as tmp_str:
            root = Path(tmp_str) / 'portable-wb'
            root.mkdir()
            with patch.object(native_host, 'ROOT', root), \
                 patch.object(native_host, 'DATA', root / 'data'):
                res = native_host.pull_update()
                self.assertFalse(res['ok'])
                self.assertIn('不是 Git 仓库', res['message'])

    def test_update_status_recovers_stale_dead_pid(self):
        with tempfile.TemporaryDirectory() as tmp_str:
            data = Path(tmp_str) / 'data'
            data.mkdir()
            (data / 'update-status.json').write_text(
                json.dumps({'ok': False, 'state': 'running', 'stage': 'fetching', 'pid': 99999999, 'message': '拉取中'}),
                encoding='utf-8',
            )
            with patch.object(native_host, '_pid_alive', return_value=False):
                st = native_host.update_status(data_dir=data)
                self.assertEqual(st['state'], 'error')
                self.assertIn('意外中断', st['message'])


if __name__ == '__main__':
    unittest.main()
