"""Chrome/Edge Native Messaging Host & CLI helper for force-restarting 明月工作台.

Allows the browser extension's 「强制重启工作台」 button to recover both local
ports (18769 backend + 5173 frontend) even when both servers are completely
stopped or unresponsive.
"""
from __future__ import annotations

import json
import os
import shutil
import struct
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import psutil

ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ['TEMU_WORKBENCH_DATA']).resolve() if os.environ.get('TEMU_WORKBENCH_DATA', '').strip() else ROOT / 'data'
BACKEND_PORT = int(os.environ.get('TEMU_WORKBENCH_PORT', '18769'))
WEB_PORT = int(os.environ.get('TEMU_WORKBENCH_WEB_PORT', '5173'))
VINEXT = ROOT / 'node_modules' / 'vinext' / 'dist' / 'cli.js'
PORTABLE = (ROOT / 'web-dist' / 'index.html').is_file()
WEB_SERVER = ROOT / 'portable_web.py'
SUPERVISOR_TASK = 'Temu Workbench Supervisor'
_DIRECT_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
_CREATE_BREAKAWAY_FROM_JOB = 0x01000000


def _node_exe() -> Path | None:
    bundled = ROOT / 'runtime' / 'node.exe'
    if bundled.is_file():
        return bundled
    found = shutil.which('node')
    return Path(found).resolve() if found else None


def _log(msg: str):
    try:
        DATA.mkdir(parents=True, exist_ok=True)
        with (DATA / 'native-host.log').open('a', encoding='utf-8') as f:
            f.write(f'{time.strftime("%Y-%m-%d %H:%M:%S")} {msg}\n')
    except OSError:
        pass


def _pythonw() -> Path:
    for base in (
        ROOT / 'runtime' / 'python' / 'pythonw.exe',
        ROOT / 'runtime' / 'python' / 'python.exe',
        Path(sys.executable).resolve().with_name('pythonw.exe'),
        Path(sys.executable).resolve(),
    ):
        if base.is_file():
            return base
    return Path(sys.executable).resolve()


def _read_version() -> str:
    try:
        info = json.loads((ROOT / 'workbench-release.json').read_text(encoding='utf-8-sig'))
        return str(info.get('version') or '')
    except (OSError, ValueError):
        return ''


def _read_extension_version() -> str:
    try:
        info = json.loads((ROOT / 'browser_extension' / 'manifest.json').read_text(encoding='utf-8-sig'))
        return str(info.get('version') or '')
    except (OSError, ValueError):
        return ''


def _python_exe() -> Path:
    for base in (
        ROOT / 'runtime' / 'python' / 'python.exe',
        ROOT.parent / '.venv' / 'Scripts' / 'python.exe',
        Path(sys.executable).resolve().with_name('python.exe'),
        Path(sys.executable).resolve(),
    ):
        if base.is_file():
            return base
    return Path(sys.executable).resolve()


def _git_exe() -> Path | None:
    found = shutil.which('git')
    if found:
        return Path(found).resolve()
    local_app = os.environ.get('LOCALAPPDATA', '').strip()
    candidates = [
        Path(r'C:\Program Files\Git\cmd\git.exe'),
        Path(r'C:\Program Files\Git\bin\git.exe'),
        Path(r'C:\Program Files (x86)\Git\cmd\git.exe'),
    ]
    if local_app:
        candidates.append(Path(local_app) / 'Programs' / 'Git' / 'cmd' / 'git.exe')
    for cand in candidates:
        if cand.is_file():
            return cand
    return None


def _run_git(git_exe: Path, cwd: Path, *args: str, timeout: int = 90) -> subprocess.CompletedProcess:
    env = os.environ.copy()
    env['GIT_TERMINAL_PROMPT'] = '0'
    env['GCM_INTERACTIVE'] = 'never'
    env['LC_ALL'] = 'C'
    return subprocess.run(
        [str(git_exe), '-C', str(cwd), *args],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding='utf-8',
        errors='replace',
        timeout=timeout,
        env=env,
        creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
    )


def _update_status_file(data_dir: Path | None = None) -> Path:
    return (Path(data_dir).resolve() if data_dir is not None else DATA) / 'update-status.json'


def _write_update_status(payload: dict, data_dir: Path | None = None) -> dict:
    try:
        base_dir = Path(data_dir).resolve() if data_dir is not None else DATA
        base_dir.mkdir(parents=True, exist_ok=True)
        target = base_dir / 'update-status.json'
        tmp = target.with_suffix('.json.tmp')
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding='utf-8')
        os.replace(tmp, target)
    except OSError:
        pass
    return payload


def _pid_alive(pid: int) -> bool:
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        proc = psutil.Process(pid)
        return proc.is_running() and proc.status() != psutil.STATUS_ZOMBIE
    except psutil.Error:
        return False


def update_status(data_dir: Path | None = None) -> dict:
    disk_ext_ver = _read_extension_version()
    path = _update_status_file(data_dir)
    if not path.is_file():
        return {
            'ok': True,
            'state': 'idle',
            'stage': 'idle',
            'message': '',
            'extension_version': disk_ext_ver,
            'error': '',
        }
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
        if not isinstance(data, dict):
            raise ValueError('invalid status')
    except (OSError, ValueError):
        return {
            'ok': True,
            'state': 'idle',
            'stage': 'idle',
            'message': '',
            'extension_version': disk_ext_ver,
            'error': '',
        }
    if data.get('state') == 'running':
        owner_pid = data.get('pid')
        if owner_pid != os.getpid() and not _pid_alive(owner_pid):
            data = {
                **data,
                'ok': False,
                'state': 'error',
                'stage': 'error',
                'error': '上次更新进程意外中断，请重新点击「一键更新工作台」。',
                'message': '上次更新进程意外中断，请重新点击「一键更新工作台」。',
                'finished_at': time.strftime('%Y-%m-%d %H:%M:%S'),
            }
            _write_update_status(data, data_dir)
    data['extension_version'] = disk_ext_ver or data.get('extension_version', '')
    return data


def _sync_collector_browser_extension() -> bool:
    src = ROOT / 'browser_extension'
    dst = DATA / 'collector-browser' / 'extension'
    if not src.is_dir() or not dst.is_dir():
        return False
    try:
        shutil.copytree(
            src,
            dst,
            dirs_exist_ok=True,
            ignore=shutil.ignore_patterns('__pycache__', '*.pyc', '*.zip', '*.xpi'),
        )
        manifest_path = dst / 'manifest.json'
        if manifest_path.is_file():
            manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
            bg = manifest.get('background')
            if isinstance(bg, dict) and bg.get('service_worker'):
                manifest['background'] = {'service_worker': bg['service_worker']}
            manifest.pop('browser_specific_settings', None)
            manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
        return True
    except Exception as exc:
        _log(f'sync collector-browser extension failed: {exc}')
        return False


def _install_python_deps() -> str:
    req = ROOT / 'requirements.txt'
    if not req.is_file():
        return ''
    py = _python_exe()
    flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
    try:
        chk = subprocess.run(
            [str(py), '-m', 'pip', '--version'],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=15,
            creationflags=flags,
        )
        if chk.returncode != 0:
            return ''
        res = subprocess.run(
            [str(py), '-m', 'pip', 'install', '-r', str(req)],
            cwd=str(ROOT),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding='utf-8',
            errors='replace',
            timeout=180,
            creationflags=flags,
        )
        if res.returncode != 0:
            _log(f'pip install warning: {(res.stderr or res.stdout)[:400]}')
            return 'Python 依赖自动补齐未完全成功，若功能异常请双击「启动明月工作台.cmd」'
    except Exception as exc:
        _log(f'pip install error: {exc}')
    return ''


def _install_node_deps() -> str:
    if PORTABLE or not (ROOT / 'package.json').is_file():
        return ''
    flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
    pnpm = shutil.which('pnpm')
    npm = shutil.which('npm')
    cmds = []
    if pnpm:
        cmds.append([pnpm, 'install', '--frozen-lockfile'])
        cmds.append([pnpm, 'install'])
    elif npm:
        cmds.append([npm, 'install'])
    for cmd in cmds:
        try:
            res = subprocess.run(
                cmd,
                cwd=str(ROOT),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding='utf-8',
                errors='replace',
                timeout=240,
                creationflags=flags,
            )
            if res.returncode == 0:
                return ''
            _log(f'node deps command failed ({cmd[0]}): {(res.stderr or res.stdout)[:400]}')
        except Exception as exc:
            _log(f'node deps error ({cmd[0]}): {exc}')
    return '前端依赖更新未完全成功，如页面异常请双击「启动明月工作台.cmd」' if cmds else ''


def _resolve_git_upstream(git_exe: Path, repo_root: Path, branch: str) -> tuple[str, str]:
    remote_res = _run_git(git_exe, repo_root, 'config', '--get', f'branch.{branch}.remote', timeout=10)
    merge_res = _run_git(git_exe, repo_root, 'config', '--get', f'branch.{branch}.merge', timeout=10)
    remote = remote_res.stdout.strip() if remote_res.returncode == 0 else ''
    merge_ref = merge_res.stdout.strip() if merge_res.returncode == 0 else ''
    if merge_ref.startswith('refs/heads/'):
        remote_branch = merge_ref[len('refs/heads/'):]
    else:
        remote_branch = merge_ref
    if remote and remote_branch:
        return remote, remote_branch
    remotes_res = _run_git(git_exe, repo_root, 'remote', timeout=10)
    remotes = [line.strip() for line in remotes_res.stdout.splitlines() if line.strip()]
    if 'origin' in remotes:
        return 'origin', branch
    if remotes:
        return remotes[0], branch
    return '', ''


def pull_update(wait_timeout: int = 45) -> dict:
    """Safely fast-forward pull updates via Git, sync deps/extension, and restart when needed."""
    _log('pull_update requested')
    existing = update_status()
    if existing.get('state') == 'running' and existing.get('pid') != os.getpid() and _pid_alive(existing.get('pid')):
        return {
            **existing,
            'ok': True,
            'running': True,
            'message': existing.get('message') or '正在拉取最新更新，请稍候…',
        }

    started_at = time.strftime('%Y-%m-%d %H:%M:%S')
    base = {
        'ok': False,
        'state': 'running',
        'stage': 'checking',
        'pid': os.getpid(),
        'message': '正在检查本机 Git 仓库状态…',
        'updated': False,
        'already_latest': False,
        'branch': '',
        'before_commit': '',
        'after_commit': '',
        'commit_count': 0,
        'extension_changed': False,
        'extension_version': _read_extension_version(),
        'restarted': False,
        'started_at': started_at,
        'finished_at': '',
        'error': '',
    }

    def fail(msg: str) -> dict:
        _log(f'pull_update failed: {msg}')
        return _write_update_status({
            **base,
            'ok': False,
            'state': 'error',
            'stage': 'error',
            'message': msg,
            'error': msg,
            'extension_version': _read_extension_version(),
            'finished_at': time.strftime('%Y-%m-%d %H:%M:%S'),
        })

    _write_update_status(base)

    git_exe = _git_exe()
    if git_exe is None:
        return fail('未检测到本机 Git，请先安装 Git for Windows 或联系负责人。')

    top_res = _run_git(git_exe, ROOT, 'rev-parse', '--show-toplevel', timeout=15)
    if top_res.returncode != 0 or not top_res.stdout.strip():
        return fail('当前目录不是 Git 仓库（可能为离线便携包），暂不支持一键拉取，请联系负责人获取更新包。')
    repo_root = Path(top_res.stdout.strip()).resolve()

    branch_res = _run_git(git_exe, repo_root, 'rev-parse', '--abbrev-ref', 'HEAD', timeout=15)
    branch = branch_res.stdout.strip() if branch_res.returncode == 0 else ''
    if not branch or branch == 'HEAD':
        return fail('当前仓库处于游离版本状态，为防覆盖已取消更新，请联系负责人处理。')
    base['branch'] = branch

    dirty_res = _run_git(git_exe, repo_root, 'status', '--porcelain', '--untracked-files=no', timeout=20)
    if dirty_res.returncode != 0:
        return fail('无法读取本地仓库状态，请稍后重试。')
    if dirty_res.stdout.strip():
        return fail('检测到本地源码存在未提交改动，为保护修改已取消自动拉取；请先提交或联系负责人处理。')

    remote, remote_branch = _resolve_git_upstream(git_exe, repo_root, branch)
    if not remote or not remote_branch:
        return fail(f'分支 {branch} 未配置远端仓库，请联系负责人检查 Git 设置。')

    before_res = _run_git(git_exe, repo_root, 'rev-parse', 'HEAD', timeout=15)
    before_full = before_res.stdout.strip() if before_res.returncode == 0 else ''
    before_short = before_full[:7]
    base['before_commit'] = before_short
    base['after_commit'] = before_short

    base['stage'] = 'fetching'
    base['message'] = f'正在从 {remote}/{remote_branch} 拉取最新更新…'
    _write_update_status(base)

    try:
        fetch_res = _run_git(git_exe, repo_root, 'fetch', '--prune', remote, remote_branch, timeout=90)
    except subprocess.TimeoutExpired:
        return fail('连接远端仓库超时（90 秒），请检查网络后重试。')
    if fetch_res.returncode != 0:
        detail = (fetch_res.stderr or fetch_res.stdout or '').strip().splitlines()
        hint = detail[-1][:140] if detail else '请检查网络或仓库访问权限'
        return fail(f'连接仓库拉取失败：{hint}')

    count_res = _run_git(git_exe, repo_root, 'rev-list', '--left-right', '--count', 'HEAD...FETCH_HEAD', timeout=20)
    if count_res.returncode != 0:
        return fail('检查远端版本差异失败，请稍后重试。')
    parts = count_res.stdout.strip().split()
    try:
        ahead, behind = int(parts[0]), int(parts[1])
    except (IndexError, ValueError):
        return fail('无法解析远端版本差异，请稍后重试。')

    if behind == 0:
        _sync_collector_browser_extension()
        ext_ver = _read_extension_version()
        msg = f'当前已是最新版本（{before_short} · 扩展 v{ext_ver}），无需更新。'
        _log(f'pull_update already latest: {before_short}')
        return _write_update_status({
            **base,
            'ok': True,
            'state': 'done',
            'stage': 'done',
            'updated': False,
            'already_latest': True,
            'commit_count': 0,
            'extension_changed': False,
            'extension_version': ext_ver,
            'restarted': False,
            'message': msg,
            'error': '',
            'finished_at': time.strftime('%Y-%m-%d %H:%M:%S'),
        })

    if ahead > 0:
        return fail(f'本地分支比远端多出 {ahead} 条未同步提交，无法自动快进合并，请联系负责人协助同步。')

    base['stage'] = 'merging'
    base['message'] = f'发现 {behind} 条新更新，正在同步到本地…'
    _write_update_status(base)

    merge_res = _run_git(git_exe, repo_root, 'merge', '--ff-only', 'FETCH_HEAD', timeout=60)
    if merge_res.returncode != 0:
        detail = (merge_res.stderr or merge_res.stdout or '').strip().splitlines()
        hint = detail[-1][:140] if detail else '可能存在本地文件冲突'
        return fail(f'自动同步失败（未修改你的数据）：{hint}')

    after_res = _run_git(git_exe, repo_root, 'rev-parse', 'HEAD', timeout=15)
    after_full = after_res.stdout.strip() if after_res.returncode == 0 else before_full
    after_short = after_full[:7]
    base['after_commit'] = after_short
    base['commit_count'] = behind

    diff_res = _run_git(git_exe, repo_root, 'diff', '--name-only', before_full, after_full, timeout=30)
    changed_files = [line.strip().replace('\\', '/') for line in diff_res.stdout.splitlines() if line.strip()]

    try:
        rel_wb = ROOT.resolve().relative_to(repo_root).as_posix()
        wb_prefix = '' if rel_wb in ('', '.') else rel_wb.rstrip('/') + '/'
    except ValueError:
        wb_prefix = ''

    wb_files = [
        f[len(wb_prefix):] for f in changed_files
        if not wb_prefix or f.startswith(wb_prefix)
    ]
    ext_changed = any(f.startswith('browser_extension/') for f in wb_files)
    req_changed = 'requirements.txt' in wb_files
    pkg_changed = any(f in ('package.json', 'pnpm-lock.yaml', 'package-lock.json') for f in wb_files)
    native_changed = any(f in ('native_host.py', 'register_native_host.py') for f in wb_files)
    backend_changed = req_changed or pkg_changed or any(
        f.endswith('.py') or f == 'workbench-release.json' or (PORTABLE and f.startswith('web-dist/'))
        for f in wb_files
    )

    warnings = []
    if req_changed or pkg_changed:
        base['stage'] = 'deps'
        base['message'] = '代码已同步，正在自动补齐依赖…'
        _write_update_status(base)
        if req_changed:
            w = _install_python_deps()
            if w:
                warnings.append(w)
        if pkg_changed:
            w = _install_node_deps()
            if w:
                warnings.append(w)

    if ext_changed:
        _sync_collector_browser_extension()

    if native_changed:
        try:
            import register_native_host
            register_native_host.ensure_registered(ROOT)
        except Exception as exc:
            _log(f'refresh native host registration failed: {exc}')

    ports_healthy = bool(_probe_backend(timeout=1.2) and _probe_frontend(timeout=1.2))
    restart_needed = backend_changed or not ports_healthy
    restarted = False
    if restart_needed:
        base['stage'] = 'restarting'
        base['message'] = '代码已更新，正在重启明月工作台服务…'
        _write_update_status(base)
        restart_res = force_restart(wait_timeout=wait_timeout)
        restarted = bool(restart_res.get('ok'))
        if not restarted and restart_res.get('message'):
            warnings.append(restart_res['message'])

    ext_ver = _read_extension_version()
    summary = f'已更新 {behind} 条记录（{before_short} → {after_short} · 扩展 v{ext_ver}）'
    if restarted:
        summary += '，服务已重启'
    elif not restart_needed:
        summary += '，页面刷新即可生效'
    if ext_changed:
        summary += '，正在自动重载扩展'
    if warnings:
        summary += '；提示：' + '；'.join(warnings)

    _log(f'pull_update finished: {before_short}->{after_short} behind={behind} ext_changed={ext_changed} restarted={restarted}')
    return _write_update_status({
        **base,
        'ok': True,
        'state': 'done',
        'stage': 'done',
        'updated': True,
        'already_latest': False,
        'commit_count': behind,
        'extension_changed': ext_changed,
        'extension_version': ext_ver,
        'restarted': restarted,
        'message': summary,
        'error': '',
        'finished_at': time.strftime('%Y-%m-%d %H:%M:%S'),
    })


def _probe_backend(timeout=2.0):
    try:
        with _DIRECT_OPENER.open(f'http://127.0.0.1:{BACKEND_PORT}/api/health', timeout=timeout) as r:
            if r.status == 200:
                return json.loads(r.read().decode('utf-8'))
    except Exception:
        pass
    return None


def _probe_frontend(timeout=2.5) -> bool:
    try:
        with _DIRECT_OPENER.open(f'http://127.0.0.1:{WEB_PORT}/api/health', timeout=timeout) as r:
            return r.status == 200
    except Exception:
        return False


def _is_workspace_process(proc: psutil.Process) -> bool:
    try:
        if proc.pid == os.getpid():
            return False
        cmdline = proc.cmdline()
        if not cmdline:
            return False
        root_norm = str(ROOT.resolve()).lower()
        exe_name = Path(proc.exe()).name.lower()
        joined = ' '.join(cmdline).lower()
        if exe_name in ('python.exe', 'pythonw.exe'):
            for target in ('backend.py', 'service_supervisor.py', 'portable_web.py'):
                target_path = str((ROOT / target).resolve()).lower()
                if target_path in joined:
                    return True
                if len(cmdline) >= 2 and Path(cmdline[1]).name.lower() == target:
                    try:
                        if str(Path(proc.cwd()).resolve()).lower() == root_norm:
                            return True
                    except (psutil.Error, OSError):
                        pass
        if exe_name == 'node.exe' and 'vinext' in joined and root_norm in joined:
            return True
    except (psutil.Error, OSError, ValueError):
        return False
    return False


def _listener_pids(ports):
    pids = set()
    try:
        for conn in psutil.net_connections(kind='tcp'):
            if conn.status == psutil.CONN_LISTEN and conn.laddr and conn.laddr.port in ports and conn.pid:
                pids.add(conn.pid)
    except psutil.Error:
        pass
    return pids


def _stop_workspace_services():
    targets = []
    seen = set()
    for proc in psutil.process_iter():
        if _is_workspace_process(proc) and proc.pid not in seen:
            targets.append(proc)
            seen.add(proc.pid)
    # Also stop any stuck process directly holding our workbench ports if it runs from this workspace or node/python
    for pid in _listener_pids({BACKEND_PORT, WEB_PORT}):
        if pid in seen or pid == os.getpid():
            continue
        try:
            proc = psutil.Process(pid)
            exe = Path(proc.exe()).name.lower()
            if exe in ('python.exe', 'pythonw.exe', 'node.exe'):
                targets.append(proc)
                seen.add(pid)
        except (psutil.Error, OSError):
            pass

    for proc in targets:
        try:
            proc.terminate()
        except psutil.Error:
            pass
    _, alive = psutil.wait_procs(targets, timeout=6)
    for proc in alive:
        try:
            proc.kill()
        except psutil.Error:
            pass
    if alive:
        psutil.wait_procs(alive, timeout=3)


def _spawn_detached(cmd, log_name, env=None):
    DATA.mkdir(parents=True, exist_ok=True)
    base_flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0) | getattr(subprocess, 'DETACHED_PROCESS', 0) | getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0)
    with (DATA / log_name).open('ab') as log_file:
        for flags in (base_flags | _CREATE_BREAKAWAY_FROM_JOB, base_flags):
            try:
                subprocess.Popen(
                    cmd,
                    cwd=str(ROOT),
                    env=env or os.environ.copy(),
                    stdin=subprocess.DEVNULL,
                    stdout=log_file,
                    stderr=log_file,
                    close_fds=True,
                    creationflags=flags,
                )
                return
            except OSError:
                if flags == base_flags:
                    raise


def _has_matching_scheduled_supervisor() -> bool:
    """Return True when the local Windows Scheduled Task targets this workspace's supervisor."""
    if PORTABLE or not (ROOT / 'service_supervisor.py').is_file():
        return False
    flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
    try:
        res = subprocess.run(
            ['schtasks.exe', '/Query', '/TN', SUPERVISOR_TASK, '/XML'],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=6,
            creationflags=flags,
        )
        if res.returncode != 0:
            return False
        text = res.stdout.decode('utf-8', errors='ignore').lower()
        target = str((ROOT / 'service_supervisor.py').resolve()).lower()
        return target in text
    except (OSError, subprocess.SubprocessError):
        return False


def _clear_stale_vinext_lock():
    lock = ROOT / '.vinext' / 'dev' / 'lock.json'
    if not lock.is_file():
        return
    try:
        lock.unlink()
    except OSError:
        pass


def _run_schtasks(*args) -> bool:
    flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
    try:
        res = subprocess.run(
            ['schtasks.exe', *args],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=10,
            creationflags=flags,
        )
        return res.returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def _supervisor_running() -> bool:
    expected = (ROOT / 'service_supervisor.py').resolve()
    for proc in psutil.process_iter():
        try:
            args = proc.cmdline()
            if not args or len(args) < 2:
                continue
            if Path(proc.exe()).name.lower() not in ('python.exe', 'pythonw.exe'):
                continue
            script = Path(args[1])
            if not script.is_absolute():
                script = Path(proc.cwd()) / script
            if script.resolve() == expected:
                return True
        except (psutil.Error, OSError, ValueError):
            continue
    return False


def _spawn_direct_services():
    pyw = str(_pythonw())
    _spawn_detached([pyw, str(ROOT / 'backend.py')], 'backend.log')

    node = _node_exe()
    if PORTABLE and WEB_SERVER.is_file():
        _spawn_detached([pyw, str(WEB_SERVER)], 'frontend.log')
    elif node is not None and VINEXT.is_file():
        env = os.environ.copy()
        env['PATH'] = str(node.parent) + os.pathsep + env.get('PATH', '')
        _spawn_detached([str(node), str(VINEXT), 'dev'], 'frontend.log', env=env)

    time.sleep(1.5)
    if (ROOT / 'service_supervisor.py').is_file():
        _spawn_detached([pyw, str(ROOT / 'service_supervisor.py')], 'supervisor.log')


def force_restart(wait_timeout=45, task_verify_timeout=4.0):
    _log('force_restart requested')
    use_task = _has_matching_scheduled_supervisor()
    if use_task:
        _run_schtasks('/End', '/TN', SUPERVISOR_TASK)
    _stop_workspace_services()
    _clear_stale_vinext_lock()
    time.sleep(0.6)

    started_via_task = False
    fallback_direct = False
    if use_task:
        started_via_task = _run_schtasks('/Run', '/TN', SUPERVISOR_TASK)
        _log(f'scheduled task start: {started_via_task}')

    if started_via_task:
        verify_deadline = time.monotonic() + max(0.0, float(task_verify_timeout))
        task_alive = False
        while True:
            if _supervisor_running() or _probe_backend(timeout=0.6):
                task_alive = True
                break
            if time.monotonic() >= verify_deadline:
                break
            time.sleep(0.4)
        if not task_alive:
            _log('scheduled task did not launch supervisor; falling back to direct spawn')
            fallback_direct = True
            _spawn_direct_services()
    else:
        _spawn_direct_services()

    deadline = time.monotonic() + wait_timeout
    backend_info = None
    frontend_ok = False
    while time.monotonic() < deadline:
        if backend_info is None:
            backend_info = _probe_backend(timeout=2.0)
        if not frontend_ok:
            frontend_ok = _probe_frontend(timeout=2.5)
        if backend_info and frontend_ok:
            break
        time.sleep(0.8)

    ok = bool(backend_info and frontend_ok)
    version = (backend_info or {}).get('version') or _read_version()
    msg = (
        '明月工作台已强制重启并恢复在线'
        if ok
        else '已触发强制重启，服务正在初始化，请稍候 3 秒再打开'
        if (backend_info or frontend_ok)
        else '重启已下发，但端口仍在恢复中，请查看 data/backend.log 或 frontend.log'
    )
    _log(
        f'force_restart finished ok={ok} backend={bool(backend_info)} '
        f'frontend={frontend_ok} via_task={started_via_task} fallback_direct={fallback_direct}'
    )
    return {
        'ok': ok,
        'backend_online': bool(backend_info),
        'frontend_online': frontend_ok,
        'version': version,
        'message': msg,
        'error': '' if ok else msg,
        'fallback_direct': fallback_direct,
    }


def status_info():
    backend_info = _probe_backend(timeout=1.5)
    frontend_ok = _probe_frontend(timeout=1.5)
    return {
        'ok': True,
        'backend_online': bool(backend_info),
        'frontend_online': frontend_ok,
        'version': (backend_info or {}).get('version') or _read_version(),
        'workspace': str(ROOT),
    }


def _read_native_message():
    raw_len = sys.stdin.buffer.read(4)
    if not raw_len or len(raw_len) < 4:
        return None
    length = struct.unpack('<I', raw_len)[0]
    if length <= 0 or length > 1_000_000:
        return None
    payload = sys.stdin.buffer.read(length)
    return json.loads(payload.decode('utf-8'))


def _send_native_message(obj):
    data = json.dumps(obj, ensure_ascii=False).encode('utf-8')
    sys.stdout.buffer.write(struct.pack('<I', len(data)))
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def main():
    if '--force-restart' in sys.argv:
        time.sleep(0.3)
        res = force_restart()
        print(json.dumps(res, ensure_ascii=False))
        return
    if '--pull-update' in sys.argv:
        res = pull_update()
        print(json.dumps(res, ensure_ascii=False))
        return
    if '--update-status' in sys.argv:
        print(json.dumps(update_status(), ensure_ascii=False))
        return
    if '--status' in sys.argv:
        print(json.dumps(status_info(), ensure_ascii=False))
        return

    try:
        req = _read_native_message()
        if not isinstance(req, dict):
            _send_native_message({'ok': False, 'error': '无效请求'})
            return
        action = str(req.get('action') or 'status')
        if action == 'force_restart':
            _send_native_message(force_restart())
        elif action == 'pull_update':
            _send_native_message(pull_update())
        elif action == 'update_status':
            _send_native_message(update_status())
        elif action == 'status':
            _send_native_message(status_info())
        else:
            _send_native_message({'ok': False, 'error': f'不支持的指令：{action}'})
    except Exception as exc:
        _log(f'native host error: {exc}')
        try:
            _send_native_message({'ok': False, 'error': str(exc)})
        except Exception:
            pass


if __name__ == '__main__':
    main()
