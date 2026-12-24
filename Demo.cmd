@echo off
setlocal
pushd "%~dp0"
if exist "dist\demo.mjs" (
  node dist\demo.mjs
) else (
  node scripts\demo.ts
)
if errorlevel 1 pause
popd
endlocal
