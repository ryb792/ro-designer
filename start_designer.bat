@echo off
REM ============================================================
REM  RO Designer - one-click launcher
REM  Starts the local server and opens the browser.
REM ============================================================
setlocal
cd /d "%~dp0"

echo === RO Designer launcher ===

REM 1) Prefer the system Python if deps are already installed
set PY=python
%PY% -c "import fastapi, uvicorn, numpy, scipy, reportlab" >nul 2>&1
if %errorlevel%==0 goto :run

REM 2) Otherwise build an isolated venv
if not exist ".venv\Scripts\python.exe" (
    echo [setup] Creating venv with %PY% ...
    %PY% -m venv .venv || goto :err
)
echo [setup] Installing dependencies into .venv ...
".venv\Scripts\python.exe" -m pip install -r requirements.txt || goto :err
set PY=.venv\Scripts\python.exe

:run
echo [start] http://127.0.0.1:8000  (Ctrl+C to stop)
start "" http://127.0.0.1:8000
%PY% -m uvicorn main:app --host 127.0.0.1 --port 8000 --app-dir backend
goto :eof

:err
echo.
echo FAILED - read the messages above.
pause
