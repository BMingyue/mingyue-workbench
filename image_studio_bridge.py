"""Local bridge for the colleague's automated-image-pure service."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

import psutil

ROOT = Path(__file__).resolve().parent
START_LOCK = threading.Lock()
LAST_START_AT = 0.0
START_PROCESS: subprocess.Popen | None = None
STATUS_LOCK = threading.Lock()
STATUS_CACHE: dict[bool, tuple[float, dict]] = {}
STATUS_TTL = 5.0
DEFAULT_PORT = 8030
LEGACY_PORT = 18030


def _data_dir() -> Path:
    return Path(os.environ.get('TEMU_WORKBENCH_DATA', ROOT / 'data'))


def _valid_local_url(raw: str, default: str = f'http://127.0.0.1:{DEFAULT_PORT}') -> str:
    value = (raw or '').strip().rstrip('/')
    parsed = urllib.parse.urlparse(value)
    try:
        valid = parsed.scheme in ('http', 'https') and parsed.hostname in ('127.0.0.1', 'localhost')
        if not valid:
            return default
        return value if parsed.port is not None else f'{parsed.scheme}://{parsed.hostname}:{DEFAULT_PORT}'
    except ValueError:
        return default


def _url_override() -> str:
    file = _data_dir() / 'studio-url.txt'
    if file.is_file():
        try:
            value = file.read_text(encoding='utf-8-sig').strip()
            if value:
                return _valid_local_url(value)
        except OSError:
            pass
    return ''


def _validate_studio_dir(folder: Path | str | None) -> Path | None:
    if not folder:
        return None
    try:
        path = Path(folder).expanduser().resolve()
        if (path / 'app.py').is_file() and (path / 'services').is_dir():
            return path
    except (OSError, RuntimeError, TypeError, ValueError):
        pass
    return None


def _official_registered_dirs() -> list[Path]:
    local_appdata = os.environ.get('LOCALAPPDATA', '')
    if not local_appdata:
        return []
    folder = Path(local_appdata) / 'AutomatedImagePure' / 'Autostart'
    entries: list[tuple[float, Path]] = []
    try:
        files = list(folder.glob('*.json'))
    except OSError:
        return []
    for file in files:
        try:
            payload = json.loads(file.read_text(encoding='utf-8-sig'))
            root = payload.get('project_root') if isinstance(payload, dict) else None
            if not isinstance(root, str):
                continue
            path = _validate_studio_dir(root)
            if not path:
                continue
            raw_stamp = payload.get('updated_at')
            stamp: float | None = None
            if isinstance(raw_stamp, (int, float)):
                stamp = float(raw_stamp)
            elif isinstance(raw_stamp, str) and raw_stamp.strip():
                try:
                    stamp = datetime.fromisoformat(raw_stamp.strip().replace('Z', '+00:00')).timestamp()
                except ValueError:
                    stamp = None
            if stamp is None:
                stamp = file.stat().st_mtime
            entries.append((stamp, path))
        except (OSError, ValueError, TypeError):
            continue
    return [path for _, path in sorted(entries, key=lambda item: item[0], reverse=True)]


def _argument_value(args: list[str], name: str) -> str:
    for index, arg in enumerate(args):
        if arg == name and index + 1 < len(args):
            return args[index + 1]
        if arg.startswith(name + '='):
            return arg.split('=', 1)[1]
    return ''


def _commandline(process) -> list[str]:
    try:
        return [str(part) for part in process.cmdline()]
    except (psutil.Error, OSError, ValueError, AttributeError):
        return []


def _process_app_dir(args: list[str]) -> Path | None:
    return _validate_studio_dir(_argument_value(args, '--app-dir'))


def _process_is_studio_command(args: list[str]) -> bool:
    lowered = [item.lower() for item in args]
    joined = ' '.join(lowered)
    website = 'scripts.website_on_demand' in lowered or any(
        item.replace('\\', '/').endswith('scripts/website_on_demand.py') for item in lowered
    )
    return 'app:app' in lowered and ('uvicorn' in lowered or website) or (
        'app:app' in joined and 'scripts.website_on_demand' in joined
    )


def _running_studio_dirs() -> list[Path]:
    found: list[Path] = []
    try:
        processes = psutil.process_iter()
    except psutil.Error:
        return found
    for process in processes:
        args = _commandline(process)
        if not args or not _process_is_studio_command(args):
            continue
        path = _process_app_dir(args)
        if path and path not in found:
            found.append(path)
    return found


def locate_studio_dir() -> Path | None:
    candidates: list[Path] = []
    env_dir = os.environ.get('TEMU_IMAGE_STUDIO_DIR', '').strip()
    if env_dir:
        candidates.append(Path(env_dir))
    override = _data_dir() / 'studio-dir.txt'
    if override.is_file():
        try:
            value = override.read_text(encoding='utf-8-sig').strip()
            if value:
                candidates.append(Path(value))
        except OSError:
            pass
    candidates.extend((
        ROOT.parent,
        ROOT.parent / 'automated-image-pure',
        ROOT.parent / 'colleague-image-evaluation' / 'automated-image-pure',
        ROOT.parent.parent / 'automated-image-pure',
    ))
    candidates.extend(_running_studio_dirs())
    candidates.extend(_official_registered_dirs())
    for candidate in candidates:
        path = _validate_studio_dir(candidate)
        if path:
            return path
    return None


def _configured_port(studio_dir: Path | None) -> int:
    if studio_dir is None:
        return DEFAULT_PORT
    port = DEFAULT_PORT
    for name in ('config.json', 'config.local.json'):
        file = studio_dir / name
        if not file.is_file():
            continue
        try:
            payload = json.loads(file.read_text(encoding='utf-8-sig'))
            server = payload.get('server') if isinstance(payload, dict) else None
            if isinstance(server, dict) and server.get('port') is not None:
                value = int(server['port'])
                if 1 <= value <= 65535:
                    port = value
        except (OSError, ValueError, TypeError):
            continue
    return port


def _studio_port(base_url: str) -> tuple[str, int]:
    parsed = urllib.parse.urlparse(base_url)
    try:
        port = int(parsed.port or DEFAULT_PORT)
    except ValueError:
        port = DEFAULT_PORT
    return parsed.hostname or '127.0.0.1', port


def _listener_processes(port: int) -> list[psutil.Process]:
    found: list[psutil.Process] = []
    seen: set[int] = set()
    try:
        connections = psutil.net_connections(kind='tcp')
    except psutil.Error:
        return found
    for connection in connections:
        if connection.status != psutil.CONN_LISTEN or not connection.laddr or connection.laddr.port != port:
            continue
        if not connection.pid or connection.pid in seen:
            continue
        seen.add(connection.pid)
        try:
            found.append(psutil.Process(connection.pid))
        except psutil.Error:
            continue
    return found


def is_our_studio_process(proc, studio_dir: Path | None, port: int) -> bool:
    if studio_dir is None:
        return False
    expected = _validate_studio_dir(studio_dir)
    if expected is None:
        return False
    args = _commandline(proc)
    if not args:
        return False
    lowered = [item.lower() for item in args]
    try:
        executable = Path(proc.exe()).name.lower()
    except (psutil.Error, OSError, ValueError, AttributeError):
        executable = Path(args[0]).name.lower()
    if executable in {'powershell.exe', 'pwsh.exe'}:
        launcher = (expected / '启动器' / 'Windows' / 'start-local.ps1').resolve()
        matched_launcher = False
        for arg in args:
            if arg.lower().endswith('start-local.ps1'):
                try:
                    if Path(arg).resolve() == launcher:
                        matched_launcher = True
                        break
                except OSError:
                    pass
        if not matched_launcher:
            return False
        override = _argument_value(args, '-PortOverride') or _argument_value(args, '--PortOverride')
        return override == str(port) if override else _configured_port(expected) == port
    if 'app:app' not in lowered or _process_app_dir(args) != expected or _argument_value(args, '--port') != str(port):
        return False
    website = 'scripts.website_on_demand' in lowered or any(
        item.replace('\\', '/').endswith('scripts/website_on_demand.py') for item in lowered
    )
    uvicorn = 'uvicorn' in lowered or any('uvicorn' in item for item in lowered)
    return bool(website or uvicorn)


def _verified_listeners(studio_dir: Path | None, port: int) -> list[psutil.Process]:
    return [proc for proc in _listener_processes(port) if is_our_studio_process(proc, studio_dir, port)]


def _resolve_studio_target() -> tuple[str, Path | None, int]:
    studio_dir = locate_studio_dir()
    explicit = os.environ.get('TEMU_IMAGE_STUDIO_URL', '').strip()
    if explicit:
        base = _valid_local_url(explicit)
        return base, studio_dir, _studio_port(base)[1]
    override = _url_override()
    if override:
        return override, studio_dir, _studio_port(override)[1]
    preferred = _configured_port(studio_dir)
    ports = [preferred] + [port for port in (LEGACY_PORT, DEFAULT_PORT) if port != preferred]
    for port in ports:
        if _verified_listeners(studio_dir, port):
            return f'http://127.0.0.1:{port}', studio_dir, port
    port = preferred if studio_dir else DEFAULT_PORT
    return f'http://127.0.0.1:{port}', studio_dir, port


def studio_base_url() -> str:
    return _resolve_studio_target()[0]


def _views(base_url: str, has_goose_wash: bool = False) -> dict[str, str]:
    views = {
        'automation': f'{base_url}/?view=automation',
        'current': f'{base_url}/?view=current',
        'listing_hub': f'{base_url}/?view=listing',
        'ideas': f'{base_url}/ideas',
        'fission': f'{base_url}/fission',
        'accounts': f'{base_url}/?view=accounts',
        'analytics': f'{base_url}/?view=analytics',
        'listing': f'{base_url}/listing-templates?embedded=1',
    }
    if has_goose_wash:
        views['goose_wash'] = f'{base_url}/goose-wash'
    return views


def _port_open(host: str, port: int, timeout: float = 0.35) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def _fetch_json(url: str, timeout: float = 5.0) -> dict | None:
    request = urllib.request.Request(url, headers={'Accept': 'application/json'})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            if response.status != 200:
                return None
            value = json.loads(response.read().decode('utf-8', errors='replace'))
            return value if isinstance(value, dict) else None
    except (OSError, urllib.error.URLError, ValueError):
        return None


def _process_alive(proc) -> bool:
    checker = getattr(proc, 'is_running', None)
    if not callable(checker):
        return False
    try:
        return bool(checker())
    except (psutil.Error, OSError):
        return False


def _studio_processes(studio_dir: Path, port: int) -> list[psutil.Process]:
    result: list[psutil.Process] = []
    seen: set[int] = set()
    try:
        candidates = list(psutil.process_iter())
    except psutil.Error:
        candidates = []
    for process in candidates:
        marker = getattr(process, 'pid', id(process))
        if marker in seen:
            continue
        if is_our_studio_process(process, studio_dir, port):
            result.append(process)
            seen.add(marker)
    return result


def _worker_running(studio_dir: Path | None, port: int, listeners: list[psutil.Process]) -> bool:
    if not listeners or studio_dir is None:
        return False
    for listener in listeners:
        args = _commandline(listener)
        lowered = [item.lower() for item in args]
        if '--worker' in lowered or any(item.startswith('--worker=') for item in lowered):
            return True
        if 'uvicorn' in lowered:
            return True
    return any('--worker' in [item.lower() for item in _commandline(proc)] for proc in _studio_processes(studio_dir, port))


def _base_payload(base_url: str, studio_dir: Path | None, port: int, has_goose_wash: bool) -> dict:
    return {
        'online': False, 'state': 'offline', 'sleeping': False, 'foreign_port': False,
        'has_goose_wash': has_goose_wash, 'base_url': base_url, 'port': port,
        'studio_dir': str(studio_dir) if studio_dir else '', 'can_start': studio_dir is not None,
        'can_stop': False, 'views': _views(base_url, has_goose_wash),
        'batch': {'status': 'offline', 'active_task': None, 'recoverable_count': 0},
        'dianxiaomi': {'browser_connected': False, 'form_open': False, 'message': '服务未连接'},
        'listing_job': {'job_id': '', 'status': 'idle', 'message': '', 'template_name': ''},
    }


def _status_uncached(wake: bool = False) -> dict:
    base_url, studio_dir, port = _resolve_studio_target()
    host, _ = _studio_port(base_url)
    has_goose_wash = bool(studio_dir and (studio_dir / 'services' / 'goose_wash_routes.py').is_file())
    payload = _base_payload(base_url, studio_dir, port, has_goose_wash)
    listeners = _listener_processes(port)
    verified = [proc for proc in listeners if is_our_studio_process(proc, studio_dir, port)]
    if listeners and not verified:
        payload.update(state='foreign_port', foreign_port=True)
        return payload
    if not verified:
        if not wake or not _port_open(host, port):
            return payload
        payload.update(online=True, state='online')
    else:
        worker = _worker_running(studio_dir, port, verified)
        payload.update(online=True, sleeping=not worker, state='online' if worker else 'sleeping', can_stop=True)
    if not wake:
        return payload
    endpoints = {'batch': f'{base_url}/api/tasks/batch/active', 'dxm': f'{base_url}/api/dianxiaomi/status'}
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = {key: pool.submit(_fetch_json, url, 5.0) for key, url in endpoints.items()}
        results = {}
        for key, future in futures.items():
            try:
                results[key] = future.result(timeout=5.5)
            except Exception:
                results[key] = None
    if any(isinstance(v, dict) for v in results.values()):
        payload.update(online=True, sleeping=False, state='online')
    batch = results.get('batch') or {}
    dxm = results.get('dxm') or {}
    recoverable = batch.get('recoverable_tasks')
    payload['batch'] = {
        'status': str(batch.get('status') or ('idle' if payload['online'] else 'offline')),
        'active_task': batch.get('active_task'),
        'recoverable_count': len(recoverable) if isinstance(recoverable, list) else 0,
    }
    payload['dianxiaomi'] = {'browser_connected': bool(dxm.get('browser_connected')),
                             'form_open': bool(dxm.get('form_open')), 'message': str(dxm.get('message') or '')}
    return payload


def _clear_status_cache() -> None:
    with STATUS_LOCK:
        STATUS_CACHE.clear()


def status(force: bool = False, wake: bool = False) -> dict:
    now = time.monotonic()
    with STATUS_LOCK:
        cached = STATUS_CACHE.get(wake)
        if not force and cached and now - cached[0] < STATUS_TTL:
            return dict(cached[1])
    value = _status_uncached(wake=wake)
    with STATUS_LOCK:
        STATUS_CACHE[wake] = (time.monotonic(), dict(value))
    return value


def _start_command(studio_dir: Path, port: int, data_dir: Path | None):
    launcher = studio_dir / '启动器' / 'Windows' / 'start-local.ps1'
    venv_python = studio_dir / '.venv' / 'Scripts' / 'python.exe'
    if os.name == 'nt' and launcher.is_file():
        command = ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', str(launcher),
                   '-PortOverride', str(port), '-NoOpenBrowser', '-SkipAutostartRegistration']
    else:
        python = venv_python if venv_python.is_file() else Path(sys.executable)
        command = [str(python), '-E', '-m', 'uvicorn', 'app:app', '--app-dir', str(studio_dir), '--host', '127.0.0.1', '--port', str(port)]
    env = os.environ.copy()
    for key in ('PYTHONHOME', 'PYTHONPATH', 'TCL_LIBRARY', 'TK_LIBRARY'):
        env.pop(key, None)
    env['PYTHONUTF8'] = '1'
    log_handle = subprocess.DEVNULL
    log_file = None
    if data_dir is not None:
        Path(data_dir).mkdir(parents=True, exist_ok=True)
        log_file = open(Path(data_dir) / f'image-studio-{port}-launch.log', 'ab')
        log_handle = log_file
    try:
        return subprocess.Popen(command, cwd=studio_dir, env=env, stdin=subprocess.DEVNULL, stdout=log_handle, stderr=log_handle,
                                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    finally:
        if log_file is not None:
            log_file.close()


def start(data_dir: Path | None = None) -> dict:
    global LAST_START_AT, START_PROCESS
    current = status(force=True, wake=True)
    if current['online']:
        return {**current, 'ok': True, 'already_running': True, 'message': f"{current['port']} 自动生图工作台已在线"}
    studio_dir = locate_studio_dir()
    if not studio_dir:
        raise ValueError('未检测到本机 automated-image-pure 工作台目录，请确认安装路径')
    _, _, port = _resolve_studio_target()
    with START_LOCK:
        current = status(force=True, wake=True)
        if current['online']:
            return {**current, 'ok': True, 'already_running': True, 'message': f'{port} 自动生图工作台已在线'}
        if current.get('foreign_port'):
            raise ValueError(f'端口 {port} 当前被其他程序占用，未执行启动')
        if START_PROCESS is None or START_PROCESS.poll() is not None:
            now = time.monotonic()
            if now - LAST_START_AT >= 4.0:
                START_PROCESS = _start_command(studio_dir, port, data_dir)
                LAST_START_AT = now
    deadline = time.monotonic() + 25.0
    while time.monotonic() < deadline:
        time.sleep(0.35)
        current = status(force=True, wake=False)
        if current['online']:
            return {**current, 'ok': True, 'already_running': False, 'message': f'{port} 自动生图工作台已启动'}
    current = status(force=True, wake=False)
    return {**current, 'ok': False, 'already_running': False, 'message': '已发送启动指令，服务仍在初始化，请稍候刷新'}


def stop() -> dict:
    """Stop only verified studio processes and report a failed release honestly."""
    _clear_status_cache()
    base_url, studio_dir, port = _resolve_studio_target()
    host, _ = _studio_port(base_url)
    listeners = _listener_processes(port)
    if not listeners and not _port_open(host, port):
        current = status(force=True, wake=False)
        return {**current, 'ok': True, 'stopped': False, 'already_stopped': True, 'message': f'上新工作台（{port}）当前已关闭'}
    if any(not is_our_studio_process(proc, studio_dir, port) for proc in listeners):
        raise ValueError(f'端口 {port} 当前被其他程序占用，未执行关闭')
    targets = _studio_processes(studio_dir, port) if studio_dir else []
    if not targets:
        raise ValueError(f'端口 {port} 当前被其他程序占用，未执行关闭')
    for process in targets:
        try:
            process.terminate()
        except (psutil.NoSuchProcess, psutil.Error):
            pass
    try:
        _, alive = psutil.wait_procs(targets, timeout=6)
    except psutil.Error:
        alive = targets
    for process in alive:
        try:
            process.kill()
        except (psutil.NoSuchProcess, psutil.Error):
            pass
    try:
        if alive:
            _, alive = psutil.wait_procs(alive, timeout=3)
    except psutil.Error:
        pass
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        remaining = [proc for proc in alive if _process_alive(proc)]
        if not remaining and not _port_open(host, port):
            alive = []
            break
        alive = remaining
        time.sleep(0.2)
    released = not alive and not _port_open(host, port)
    _clear_status_cache()
    current = status(force=True, wake=False)
    if not released:
        return {**current, 'ok': False, 'stopped': False, 'already_stopped': False, 'message': f'已发送关闭指令，但端口 {port} 仍未释放'}
    current.update(online=False, state='offline', sleeping=False, can_stop=False)
    return {**current, 'ok': True, 'stopped': True, 'already_stopped': False, 'message': f'已关闭上新工作台（{port}），释放 CPU 与内存'}
