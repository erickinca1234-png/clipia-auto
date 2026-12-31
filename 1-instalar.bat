@echo off
title ClipIA Auto - instalar
cd /d "%~dp0"
where node >nul 2>nul || (echo [X] Falta Node.js: winget install OpenJS.NodeJS.LTS & pause & exit /b 1)
where ffmpeg >nul 2>nul || (echo [X] Falta ffmpeg: winget install Gyan.FFmpeg & pause & exit /b 1)
set PY=python
python --version >nul 2>nul || set PY=py
%PY% --version >nul 2>nul || (echo [X] Falta Python: winget install Python.Python.3.12 & pause & exit /b 1)
echo Instalando lo que falta (la primera vez tarda unos minutos)...
%PY% -m pip install -q -U -r requirements.txt || (echo [X] No se pudo instalar. Revisa tu internet y prueba otra vez. & pause & exit /b 1)
echo.
echo [OK] Todo listo.
pause
