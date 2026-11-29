@echo off
REM ===========================================================================
REM  RMS platform - local launcher
REM
REM  Starts Postgres + Redis (docker compose), then the api, the worker, the
REM  voice gateway and the four Vite dev servers, each in its own window.
REM
REM  Every port is probed before use: if it is already listening (another
REM  app, a docker proxy) or reserved by Windows (Hyper-V/WSL exclusion
REM  ranges), the next free port is used and the effective URLs are printed.
REM
REM  Usage:  start.bat [--rebuild] [--no-voice]
REM ===========================================================================
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"
set "ROOT=%CD%"
set "RUNDIR=%ROOT%\.run"
REM Password for the seeded demo accounts; the caret keeps the "!" alive.
set "DEMO_PW=demo1234^!"

for %%A in (%*) do (
  if /i "%%~A"=="--rebuild"  set "FORCE_BUILD=1"
  if /i "%%~A"=="--no-voice" set "SKIP_VOICE=1"
)

echo.
echo  RMS launcher ^| %ROOT%
echo.

if not exist "%RUNDIR%" mkdir "%RUNDIR%"

REM --- refuse to start twice ------------------------------------------------
if exist "%RUNDIR%\pids.txt" (
  set "ALIVE="
  for /f "usebackq tokens=1,2 delims==" %%A in ("%RUNDIR%\pids.txt") do (
    tasklist /FI "PID eq %%B" /NH 2>nul | findstr /R /C:" %%B " >nul && set "ALIVE=1"
  )
  if defined ALIVE (
    echo  [x] RMS already looks like it is running.
    echo      Run stop.bat first, or delete "%RUNDIR%\pids.txt" if that record is stale.
    echo.
    exit /b 1
  )
  del /q "%RUNDIR%\pids.txt" >nul 2>&1
)

REM --- data services --------------------------------------------------------
echo  [1/3] data services (postgres + redis)...
docker compose up -d --wait postgres redis >nul 2>&1
if errorlevel 1 (
  echo  [x] docker compose failed - is Docker Desktop running?
  echo.
  exit /b 1
)
echo        ok

REM --- build the service bundles when needed --------------------------------
if defined FORCE_BUILD goto :do_build
if not exist "%ROOT%\services\api\dist\main.js" goto :do_build
if not exist "%ROOT%\services\worker\dist\main.js" goto :do_build
if not exist "%ROOT%\services\voice-gateway\dist\main.js" goto :do_build
goto :ports

:do_build
echo  [2/3] building workspace ^(pnpm build^) - this takes a minute...
call pnpm build
if errorlevel 1 (
  echo  [x] build failed.
  echo.
  exit /b 1
)
echo        ok

:ports
echo  [3/3] selecting ports...
set "MINPORT=0"
call :pickport 3000  API_PORT
call :pickport 3100  VOICE_WS_PORT
call :pickport 3101  WORKER_METRICS_PORT
call :pickport 3102  VOICE_METRICS_PORT
call :pickport 4101  GUEST_PORT
call :pickport 4102  STAFF_PORT
call :pickport 4103  KDS_PORT
call :pickport 4104  ADMIN_PORT
echo        api=%API_PORT% worker=%WORKER_METRICS_PORT% voice=%VOICE_WS_PORT% ^| guest=%GUEST_PORT% staff=%STAFF_PORT% kds=%KDS_PORT% admin=%ADMIN_PORT%

REM --- shared environment for every child window ---------------------------
>  "%RUNDIR%\env.cmd" echo @echo off
>> "%RUNDIR%\env.cmd" echo set "RMS_ROOT=%ROOT%"
>> "%RUNDIR%\env.cmd" echo set "API_PORT=%API_PORT%"
>> "%RUNDIR%\env.cmd" echo set "WORKER_METRICS_PORT=%WORKER_METRICS_PORT%"
>> "%RUNDIR%\env.cmd" echo set "VOICE_WS_PORT=%VOICE_WS_PORT%"
>> "%RUNDIR%\env.cmd" echo set "VOICE_METRICS_PORT=%VOICE_METRICS_PORT%"
>> "%RUNDIR%\env.cmd" echo set "RMS_API_URL=http://127.0.0.1:%API_PORT%"
>> "%RUNDIR%\env.cmd" echo set "RMS_VOICE_URL=http://127.0.0.1:%VOICE_WS_PORT%"
>> "%RUNDIR%\env.cmd" echo set "API_INTERNAL_URL=http://127.0.0.1:%API_PORT%/i"
>> "%RUNDIR%\env.cmd" echo set "GUEST_PORT=%GUEST_PORT%"
>> "%RUNDIR%\env.cmd" echo set "STAFF_PORT=%STAFF_PORT%"
>> "%RUNDIR%\env.cmd" echo set "KDS_PORT=%KDS_PORT%"
>> "%RUNDIR%\env.cmd" echo set "ADMIN_PORT=%ADMIN_PORT%"

REM --- launchers ------------------------------------------------------------
call :writeapi
call :writeworker
call :writevoice
call :writeguest
call :writestaff
call :writekds
call :writeadmin

REM --- spawn ---------------------------------------------------------------
echo.
call :spawn api    "RMS api"
call :spawn worker "RMS worker"
if not defined SKIP_VOICE (
  call :spawn voice "RMS voice"
) else (
  echo   [--] voice gateway skipped ^(--no-voice^)
)
call :spawn guest "RMS guest-web"
call :spawn staff "RMS staff-app"
call :spawn kds   "RMS kds-app"
call :spawn admin "RMS admin-web"

REM --- wait for the api health probe --------------------------------------
echo.
set /a TRIES=0
:waitapi
set /a TRIES+=1
curl -fsS "http://127.0.0.1:%API_PORT%/health" >nul 2>&1
if not errorlevel 1 goto :ready
if %TRIES% geq 30 goto :notready
ping -n 2 127.0.0.1 >nul
goto :waitapi

:notready
echo  [!] api has not answered on port %API_PORT% yet - check the "RMS api" window.
goto :summary

:ready
echo  [ok] api healthy on http://127.0.0.1:%API_PORT%/health

:summary
echo.
echo  ------------------------------------------------------------------
echo   api           http://127.0.0.1:%API_PORT%/health
echo   worker        http://127.0.0.1:%WORKER_METRICS_PORT%/health
if not defined SKIP_VOICE echo   voice         ws://127.0.0.1:%VOICE_WS_PORT%/voice/stream
echo.
echo   guest         http://127.0.0.1:%GUEST_PORT%/guest/?table=qr-branch-1-t01
echo   staff         http://127.0.0.1:%STAFF_PORT%/staff/
echo   kds           http://127.0.0.1:%KDS_PORT%/kds/
echo   admin         http://127.0.0.1:%ADMIN_PORT%/admin/
echo.
echo   login         waiter@demo.rms / !DEMO_PW!   (chef@, manager@, ...)
echo  ------------------------------------------------------------------
echo   stop.bat  stops everything     start.bat --rebuild  forces a build
echo.
exit /b 0

REM ===========================================================================
REM  helpers
REM ===========================================================================

:pickport
REM %1 = preferred port, %2 = variable receiving a free port
setlocal EnableDelayedExpansion
set "BASE=%~1"
if !MINPORT! gtr !BASE! set "BASE=!MINPORT!"
set "P="
for /f "usebackq delims=" %%P in (`powershell -NoProfile -ExecutionPolicy Bypass -Command "$p=!BASE!; while ($true) { $busy = Get-NetTCPConnection -State Listen -LocalPort $p -ErrorAction SilentlyContinue; if (-not $busy) { try { $l=[System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Any,$p); $l.Start(); $l.Stop() } catch { $busy = $true } }; if (-not $busy) { break }; $p++ }; $p"`) do set "P=%%P"
if not defined P set "P=!BASE!"
endlocal & set "%~2=%P%" & set /a MINPORT=%P%+1
exit /b 0

:spawn
REM %1 = launcher name (.run\%1.cmd), %2 = label / window title
set "SP_NAME=%~1"
set "SP_LABEL=%~2"
set "SP_PID="
for /f "usebackq delims=" %%P in (`powershell -NoProfile -ExecutionPolicy Bypass -Command "$p = Start-Process -FilePath $env:ComSpec -ArgumentList '/c','.run\!SP_NAME!.cmd' -WorkingDirectory '!ROOT!' -PassThru; $p.Id"`) do set "SP_PID=%%P"
if not defined SP_PID (
  echo   [x] %SP_LABEL% failed to start
  exit /b 0
)
>> "%RUNDIR%\pids.txt" echo %SP_NAME%=%SP_PID%
echo   [ok] %SP_LABEL%  ^(pid %SP_PID%^)
exit /b 0

:writeapi
>  "%RUNDIR%\api.cmd" echo @echo off
>> "%RUNDIR%\api.cmd" echo call "%%~dp0env.cmd"
>> "%RUNDIR%\api.cmd" echo cd /d "%%RMS_ROOT%%"
>> "%RUNDIR%\api.cmd" echo title RMS api - port %%API_PORT%%
>> "%RUNDIR%\api.cmd" echo node services\api\dist\main.js
>> "%RUNDIR%\api.cmd" echo echo.
>> "%RUNDIR%\api.cmd" echo echo [RMS] api stopped.
>> "%RUNDIR%\api.cmd" echo pause
exit /b 0

:writeworker
>  "%RUNDIR%\worker.cmd" echo @echo off
>> "%RUNDIR%\worker.cmd" echo call "%%~dp0env.cmd"
>> "%RUNDIR%\worker.cmd" echo cd /d "%%RMS_ROOT%%"
>> "%RUNDIR%\worker.cmd" echo title RMS worker
>> "%RUNDIR%\worker.cmd" echo node services\worker\dist\main.js
>> "%RUNDIR%\worker.cmd" echo echo.
>> "%RUNDIR%\worker.cmd" echo echo [RMS] worker stopped.
>> "%RUNDIR%\worker.cmd" echo pause
exit /b 0

:writevoice
>  "%RUNDIR%\voice.cmd" echo @echo off
>> "%RUNDIR%\voice.cmd" echo call "%%~dp0env.cmd"
>> "%RUNDIR%\voice.cmd" echo cd /d "%%RMS_ROOT%%"
>> "%RUNDIR%\voice.cmd" echo title RMS voice gateway
>> "%RUNDIR%\voice.cmd" echo node services\voice-gateway\dist\main.js
>> "%RUNDIR%\voice.cmd" echo echo.
>> "%RUNDIR%\voice.cmd" echo echo [RMS] voice gateway stopped.
>> "%RUNDIR%\voice.cmd" echo pause
exit /b 0

:writeguest
>  "%RUNDIR%\guest.cmd" echo @echo off
>> "%RUNDIR%\guest.cmd" echo call "%%~dp0env.cmd"
>> "%RUNDIR%\guest.cmd" echo cd /d "%%RMS_ROOT%%"
>> "%RUNDIR%\guest.cmd" echo title RMS guest-web
>> "%RUNDIR%\guest.cmd" echo pnpm --filter @rms/guest-web exec vite --host 127.0.0.1 --port %%GUEST_PORT%% --strictPort
>> "%RUNDIR%\guest.cmd" echo echo.
>> "%RUNDIR%\guest.cmd" echo echo [RMS] guest-web stopped.
>> "%RUNDIR%\guest.cmd" echo pause
exit /b 0

:writestaff
>  "%RUNDIR%\staff.cmd" echo @echo off
>> "%RUNDIR%\staff.cmd" echo call "%%~dp0env.cmd"
>> "%RUNDIR%\staff.cmd" echo cd /d "%%RMS_ROOT%%"
>> "%RUNDIR%\staff.cmd" echo title RMS staff-app
>> "%RUNDIR%\staff.cmd" echo pnpm --filter @rms/staff-app exec vite --host 127.0.0.1 --port %%STAFF_PORT%% --strictPort
>> "%RUNDIR%\staff.cmd" echo echo.
>> "%RUNDIR%\staff.cmd" echo echo [RMS] staff-app stopped.
>> "%RUNDIR%\staff.cmd" echo pause
exit /b 0

:writekds
>  "%RUNDIR%\kds.cmd" echo @echo off
>> "%RUNDIR%\kds.cmd" echo call "%%~dp0env.cmd"
>> "%RUNDIR%\kds.cmd" echo cd /d "%%RMS_ROOT%%"
>> "%RUNDIR%\kds.cmd" echo title RMS kds-app
>> "%RUNDIR%\kds.cmd" echo pnpm --filter @rms/kds-app exec vite --host 127.0.0.1 --port %%KDS_PORT%% --strictPort
>> "%RUNDIR%\kds.cmd" echo echo.
>> "%RUNDIR%\kds.cmd" echo echo [RMS] kds-app stopped.
>> "%RUNDIR%\kds.cmd" echo pause
exit /b 0

:writeadmin
>  "%RUNDIR%\admin.cmd" echo @echo off
>> "%RUNDIR%\admin.cmd" echo call "%%~dp0env.cmd"
>> "%RUNDIR%\admin.cmd" echo cd /d "%%RMS_ROOT%%"
>> "%RUNDIR%\admin.cmd" echo title RMS admin-web
>> "%RUNDIR%\admin.cmd" echo pnpm --filter @rms/admin-web exec vite --host 127.0.0.1 --port %%ADMIN_PORT%% --strictPort
>> "%RUNDIR%\admin.cmd" echo echo.
>> "%RUNDIR%\admin.cmd" echo echo [RMS] admin-web stopped.
>> "%RUNDIR%\admin.cmd" echo pause
exit /b 0
