@echo off
setlocal
rem dyops portable launcher - uses bundled node and ffmpeg when present
cd /d "%~dp0"

set "NODE_EXE=%~dp0runtime\node\node.exe"
if not exist "%NODE_EXE%" set "NODE_EXE=node"

set "PATH=%~dp0runtime\node;%~dp0runtime\ffmpeg\bin;%PATH%"

if "%~1"=="" (
  "%NODE_EXE%" "%~dp0bin\dyops.js"
) else (
  "%NODE_EXE%" "%~dp0bin\dyops.js" %*
)
endlocal
