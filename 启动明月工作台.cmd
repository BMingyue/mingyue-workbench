@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set PYTHONUTF8=1
set PYTHONDONTWRITEBYTECODE=1

set "PY_EXE="
if exist "%~dp0runtime\python\python.exe" set "PY_EXE=%~dp0runtime\python\python.exe"
if not defined PY_EXE if exist "%~dp0..\.venv\Scripts\python.exe" set "PY_EXE=%~dp0..\.venv\Scripts\python.exe"
if not defined PY_EXE (
  for /f "delims=" %%I in ('where python 2^>nul') do (
    if not defined PY_EXE "%%I" -c "import sys" >nul 2>nul && set "PY_EXE=%%I"
  )
)

if not defined PY_EXE (
  echo [明月工作台] 未找到 Python 运行环境，请先运行上级目录自动生图启动器或安装 Python 3.11+。
  pause
  exit /b 1
)

"%PY_EXE%" -c "import psutil, PIL; from zoneinfo import ZoneInfo; ZoneInfo('Asia/Shanghai')" >nul 2>nul
if errorlevel 1 (
  echo [明月工作台] 正在安装缺少的 Python 依赖 (psutil / Pillow / tzdata)...
  "%PY_EXE%" -m pip install -r "%~dp0requirements.txt"
  if errorlevel 1 (
    echo [明月工作台] Python 依赖安装失败，请检查网络或手动执行: "%PY_EXE%" -m pip install -r requirements.txt
    pause
    exit /b 1
  )
)

rem Older portable runtimes have no pip. Keep other features available in that case.
"%PY_EXE%" -E -B -c "import openpyxl, et_xmlfile" >nul 2>nul
if errorlevel 1 (
  "%PY_EXE%" -m pip --version >nul 2>nul
  if errorlevel 1 (
    echo [明月工作台] 缺少调价表格组件且当前 Python 不含 pip，请用新版完整便携包修复。其他功能可继续使用。
  ) else (
    echo [明月工作台] 正在安装调价表格组件 openpyxl...
    "%PY_EXE%" -m pip install -r "%~dp0requirements.txt"
    if errorlevel 1 echo [明月工作台] 调价表格组件安装失败，请检查网络后重新启动。
  )
)

if not exist "%~dp0web-dist\index.html" if not exist "%~dp0node_modules\vinext\dist\cli.js" (
  where pnpm >nul 2>nul
  if not errorlevel 1 (
    echo [明月工作台] 首次源码启动，正在安装前端依赖 (pnpm install)...
    call pnpm install --frozen-lockfile
    if errorlevel 1 call pnpm install
    if errorlevel 1 (
      echo [明月工作台] 前端依赖安装失败，已停止启动，请修复 pnpm install 后重试。
      pause
      exit /b 1
    )
  ) else (
    where npm >nul 2>nul
    if not errorlevel 1 (
      echo [明月工作台] 首次源码启动，正在安装前端依赖 (npm install)...
      call npm install
      if errorlevel 1 (
        echo [明月工作台] 前端依赖安装失败，已停止启动，请修复 npm install 后重试。
        pause
        exit /b 1
      )
    ) else (
      echo [明月工作台] 未检测到 web-dist 且本机缺少 Node.js / pnpm，请先安装 Node.js 20+ 后重试。
      pause
      exit /b 1
    )
  )
)

echo [明月工作台] 正在注册浏览器扩展强制重启通道并启动本地服务...
"%PY_EXE%" -E -B "%~dp0register_native_host.py" "%~dp0." >nul 2>nul
start "" "%PY_EXE%" -E -B "%~dp0launcher.py"
endlocal
