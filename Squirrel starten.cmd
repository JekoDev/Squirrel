@echo off
setlocal DisableDelayedExpansion
title Squirrel
cd /d "%~dp0" || goto problem
if not exist "%ProgramFiles%\nodejs\node.exe" goto missing
"%ProgramFiles%\nodejs\node.exe" scripts\quickstart.mjs
if errorlevel 1 goto problem
exit /b 0
:missing
echo Bitte zuerst Node.js 24 LTS fuer Windows installieren.
echo https://nodejs.org/de/download
echo Danach diese Datei erneut oeffnen.
pause
exit /b 1
:problem
echo Squirrel konnte nicht starten. Bitte den Hinweis oben lesen.
pause
exit /b 1
