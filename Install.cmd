@echo off
setlocal
pushd "%~dp0"
node dist\install.mjs
set "result=%errorlevel%"
popd
if /i not "%~1"=="--no-pause" pause
exit /b %result%
