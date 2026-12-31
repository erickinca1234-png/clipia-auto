@echo off
title ClipIA - descargas de este PC
cd /d "%~dp0"
chcp 65001 >nul
set "PATH=%PATH%;%ProgramFiles%\nodejs;%ProgramFiles%\Git\cmd;%ProgramFiles%\GitHub CLI;%LOCALAPPDATA%\Programs\Git\cmd"
if "%1"=="apagar" goto apagar
set PY=python
python --version >nul 2>nul || set PY=py
echo Preparando el descargador...
%PY% -m pip install -q -U "yt-dlp[default]"
if "%1"=="oculto" goto vuelta
%PY% -m yt_dlp --version >nul 2>nul || (echo [X] No se pudo instalar yt-dlp. Revisa tu internet y prueba otra vez. & pause & exit /b 1)
node src\descargas-pc.js --encender
if errorlevel 1 (pause & exit /b 1)
schtasks /Create /F /TN "ClipIA Descargas" /SC HOURLY /MO 3 /TR "wscript.exe \"%~dp0src\descargas-oculto.vbs\"" >nul || (echo [X] Windows no dejo programar la descarga automatica. & pause & exit /b 1)
echo.
echo [OK] Encendido. Cada 3 horas, si el PC esta prendido, baja lo que GitHub pida.
pause
exit /b
:vuelta
node src\descargas-pc.js
exit /b
:apagar
schtasks /Delete /F /TN "ClipIA Descargas" >nul 2>nul
node src\descargas-pc.js --apagar
pause
