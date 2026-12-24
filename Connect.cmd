@echo off
setlocal
pushd "%~dp0"
node plugins\codex-remote\bin\agent.mjs --choose
if errorlevel 1 pause
popd
endlocal
