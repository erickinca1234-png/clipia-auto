@echo off
title ClipIA Auto - una vuelta ahora
cd /d "%~dp0"
chcp 65001 >nul
node src\pc.js
if exist docs\index.html start "" docs\index.html
pause
