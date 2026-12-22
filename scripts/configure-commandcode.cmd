@echo off
setlocal
node "%~dp0configure-commandcode.mjs" %*
exit /b %ERRORLEVEL%
