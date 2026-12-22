import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import launcher


class SupervisorIdentityTests(unittest.TestCase):
    def process(self, args, cwd=None, executable='C:/Python/python.exe'):
        process = Mock()
        process.cmdline.return_value = args
        process.cwd.return_value = str(cwd or launcher.ROOT)
        process.exe.return_value = executable
        return process

    @patch.object(launcher.psutil, 'process_iter')
    def test_current_workspace_supervisor_is_detected(self, process_iter):
        process_iter.return_value = [self.process(['python', str(launcher.SUPERVISOR)])]
        self.assertTrue(launcher.supervisor_running())

    @patch.object(launcher.psutil, 'process_iter')
    def test_relative_current_workspace_supervisor_is_detected(self, process_iter):
        process_iter.return_value = [self.process(['python', 'service_supervisor.py'])]
        self.assertTrue(launcher.supervisor_running())

    @patch.object(launcher.psutil, 'process_iter')
    def test_old_workspace_supervisor_is_not_reused(self, process_iter):
        process_iter.return_value = [
            self.process(['python', 'service_supervisor.py'], cwd='C:/old/temu-workbench')
        ]
        self.assertFalse(launcher.supervisor_running())

    @patch.object(launcher.psutil, 'process_iter')
    def test_embedded_path_is_not_reused(self, process_iter):
        process_iter.return_value = [
            self.process(['python', '-c', str(launcher.SUPERVISOR)])
        ]
        self.assertFalse(launcher.supervisor_running())

    @patch.object(launcher.psutil, 'process_iter')
    def test_non_python_process_is_not_reused(self, process_iter):
        process_iter.return_value = [
            self.process(['notepad', str(launcher.SUPERVISOR)], executable='C:/Windows/notepad.exe')
        ]
        self.assertFalse(launcher.supervisor_running())

    @patch.object(launcher.subprocess, 'run')
    def test_scheduled_supervisor_is_requested(self, run):
        xml = f'<Task><Arguments>"{launcher.SUPERVISOR.resolve()}"</Arguments></Task>'.encode('utf-8')
        run.side_effect = [Mock(returncode=0, stdout=xml), Mock(returncode=0)]
        self.assertTrue(launcher.request_scheduled_supervisor())
        self.assertEqual(
            run.call_args.args[0],
            ['schtasks.exe', '/Run', '/TN', launcher.SUPERVISOR_TASK],
        )

    @patch.object(launcher.subprocess, 'run')
    def test_missing_scheduled_task_allows_fallback(self, run):
        run.return_value = Mock(returncode=1, stdout=b'')
        self.assertFalse(launcher.request_scheduled_supervisor())

    @patch.object(launcher.time, 'sleep')
    @patch.object(launcher.subprocess, 'Popen')
    @patch.object(launcher, 'request_scheduled_supervisor', return_value=True)
    @patch.object(launcher, 'supervisor_running', return_value=False)
    def test_ensure_supervisor_falls_back_when_scheduled_task_exits(self, _running, _req, popen, _sleep):
        with tempfile.TemporaryDirectory() as tmp:
            mode = launcher.ensure_supervisor_started(Path(tmp), 0, verify_timeout=0.0)
        self.assertEqual(mode, 'direct')
        popen.assert_called_once()

    @patch.object(launcher.subprocess, 'Popen')
    @patch.object(launcher, 'request_scheduled_supervisor', return_value=True)
    @patch.object(launcher, 'supervisor_running', side_effect=[False, True])
    def test_ensure_supervisor_accepts_running_scheduled_task(self, _running, _req, popen):
        with tempfile.TemporaryDirectory() as tmp:
            mode = launcher.ensure_supervisor_started(Path(tmp), 0, verify_timeout=1.0)
        self.assertEqual(mode, 'scheduled')
        popen.assert_not_called()


if __name__ == '__main__':
    unittest.main()
