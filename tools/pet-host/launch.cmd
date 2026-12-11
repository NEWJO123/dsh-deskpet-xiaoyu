@echo off
REM Manually start one pet window (troubleshooting only). The plugin spawns its own.
REM Home dir is never hardcoded: prefer %DESKPET_HOME%, then plugin\.deskpet-home,
REM otherwise PetHost guesses from its exe location and EXITS if it cannot find one.
if "%DESKPET_HOME%"=="" set DESKPET_HOME=%~dp0..\..\.deskpet-home
if not exist "%DESKPET_HOME%" (
  echo [launch.cmd] home dir not found: %DESKPET_HOME%
  echo [launch.cmd] set DESKPET_HOME to your deskpet state dir first, then retry.
  echo [launch.cmd] example: set DESKPET_HOME=^<your-deskpet-state-dir^>
  pause
  exit /b 1
)
start "" "%~dp0PetHost.exe"
