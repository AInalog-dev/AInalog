@echo off
setlocal EnableExtensions
chcp 65001 >nul 2>&1
cd /d "%~dp0" || exit /b 1
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"

echo ==========================================
echo   AInalog (Windows 启动器)
echo ==========================================

set "PY_CMD="
set "PY_ARG="

if exist ".venv\Scripts\python.exe" (
  ".venv\Scripts\python.exe" -X utf8 -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)" >nul 2>&1
  if not errorlevel 1 (
    set "PY_CMD=.venv\Scripts\python.exe"
    goto :launch
  )
)

where py >nul 2>&1
if %ERRORLEVEL%==0 (
  for %%V in (3.15 3.14 3.13 3.12 3.11 3) do (
    py -%%V -X utf8 -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)" >nul 2>&1
    if not errorlevel 1 (
      set "PY_CMD=py"
      set "PY_ARG=-%%V"
      goto :launch
    )
  )
)

for %%C in (python3.exe python.exe) do (
  for /f "delims=" %%P in ('where %%C 2^>nul') do (
    echo "%%P" | findstr /i "\WindowsApps\" >nul 2>&1
    if errorlevel 1 (
      "%%P" -X utf8 -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)" >nul 2>&1
      if not errorlevel 1 (
        set "PY_CMD=%%P"
        goto :launch
      )
    )
  )
)

for %%V in (315 314 313 312 311) do (
  if exist "%LOCALAPPDATA%\Programs\Python\Python%%V\python.exe" (
    set "PY_CMD=%LOCALAPPDATA%\Programs\Python\Python%%V\python.exe"
    goto :launch
  )
  if exist "%ProgramFiles%\Python%%V\python.exe" (
    set "PY_CMD=%ProgramFiles%\Python%%V\python.exe"
    goto :launch
  )
)

echo [AInalog] 需要 Python 3.11+。
echo   推荐安装方式：winget install Python.Python.3.12
echo   或从官网下载：https://www.python.org/downloads/windows/ （安装时勾选 Add Python to PATH）
pause
exit /b 1

:launch
echo [AInalog] 环境检查通过，正在启动本机工作台助手（请保持此窗口运行）…
echo.
if defined PY_ARG (
  "%PY_CMD%" %PY_ARG% -X utf8 -E -s -B tools\dev\launch_connector.py %*
) else (
  "%PY_CMD%" -X utf8 -E -s -B tools\dev\launch_connector.py %*
)
set "LAUNCH_STATUS=%ERRORLEVEL%"
if not "%LAUNCH_STATUS%"=="0" (
  echo.
  echo 未能启动。请查看上方提示信息。
  pause
)
exit /b %LAUNCH_STATUS%
