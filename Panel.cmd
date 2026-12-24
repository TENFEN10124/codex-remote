@echo off
setlocal
pushd "%~dp0"
if "%~1"=="" (
  node plugins\codex-remote\bin\panel.mjs
) else (
  node plugins\codex-remote\bin\panel.mjs --workspace "%~f1"
)
if errorlevel 1 pause
popd
endlocal
