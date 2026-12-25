@echo off
REM ============================================================
REM  RO Designer - one-click launcher
REM  Prefer the packaged application, otherwise open the source desktop.
REM ============================================================
setlocal
cd /d "%~dp0"

echo === RO Designer launcher ===

if exist "dist\RO-Designer-3D.exe" (
    start "" "dist\RO-Designer-3D.exe"
    goto :eof
)

if exist "dist\RO-Designer.exe" (
    start "" "dist\RO-Designer.exe"
    goto :eof
)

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
%PY% desktop.py
if errorlevel 1 goto :err
goto :eof

:err
echo.
echo FAILED - read the messages above.
pause
