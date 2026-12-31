@echo off
title ClipIA Auto - canales
cd /d "%~dp0"
chcp 65001 >nul
node src\canal.js && node src\pc.js --solo-sincronizar
pause
