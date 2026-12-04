@echo off
setlocal
rem dyops skill shim - lets the agent call dyops from the skill folder
rem works from skill\ or from anywhere else on disk
set "HERE=%~dp0"
for %%I in ("%HERE%..") do set "ROOT=%%~fI"
if exist "%ROOT%\start.cmd" (
  call "%ROOT%\start.cmd" %*
) else (
  echo dyops bundle not found next to the skill folder: %ROOT%
  exit /b 1
)
endlocal
