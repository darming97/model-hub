@echo off
setlocal
node "%~dp0run-commandcode-gateway.mjs" %*
exit /b %ERRORLEVEL%
