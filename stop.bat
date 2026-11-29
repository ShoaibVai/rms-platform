@echo off
REM ===========================================================================
REM  RMS platform - stop everything start.bat launched.
REM
REM  Kills the recorded process trees first, then sweeps the ports start.bat
REM  picked for anything still listening (stale records, windows closed by
REM  hand, a child that outlived its launcher).
REM
REM  Usage:  stop.bat           stop the app processes
REM          stop.bat --stack   also stop the postgres/redis containers
REM ===========================================================================
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
set "ROOT=%CD%"
set "RUNDIR=%ROOT%\.run"

for %%A in (%*) do (
  if /i "%%~A"=="--stack" set "STOP_STACK=1"
)

echo.
echo  RMS stop ^| %ROOT%
echo.

if not exist "%RUNDIR%" (
  echo  Nothing to stop - ".run" does not exist.
  goto :stack
)

REM --- remembered ports ----------------------------------------------------
if exist "%RUNDIR%\env.cmd" call "%RUNDIR%\env.cmd"

REM --- recorded process trees ---------------------------------------------
if exist "%RUNDIR%\pids.txt" (
  for /f "usebackq tokens=1,2 delims==" %%A in ("%RUNDIR%\pids.txt") do (
    taskkill /PID %%B /T /F >nul 2>&1
    if errorlevel 1 (
      echo   [--] %%A ^(pid %%B^) was already gone
    ) else (
      echo   [ok] %%A ^(pid %%B^) stopped
    )
  )
  del /q "%RUNDIR%\pids.txt" >nul 2>&1
) else (
  echo  No pid record - falling back to the port sweep.
)

REM --- sweep the ports we may have used ------------------------------------
echo.
echo  Sweeping ports...
for %%P in (%API_PORT% %WORKER_METRICS_PORT% %VOICE_WS_PORT% %VOICE_METRICS_PORT% %GUEST_PORT% %STAFF_PORT% %KDS_PORT% %ADMIN_PORT%) do (
  if not "%%P"=="" call :killport %%P
)

echo.
echo  Done.

:stack
if defined STOP_STACK (
  echo.
  echo  Stopping postgres + redis...
  docker compose stop postgres redis
  echo  Stopped ^(data volumes are kept^).
)
echo.
exit /b 0

:killport
REM %1 = port; kills whatever still listens on it (tcp)
set "KP="
for /f "usebackq delims=" %%P in (`powershell -NoProfile -ExecutionPolicy Bypass -Command "$c = Get-NetTCPConnection -State Listen -LocalPort %~1 -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty OwningProcess; if ($c) { $c }"`) do set "KP=%%P"
if not defined KP exit /b 0
taskkill /PID %KP% /T /F >nul 2>&1
echo   [ok] freed port %~1 ^(pid %KP%^)
exit /b 0
