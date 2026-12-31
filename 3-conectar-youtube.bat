@echo off
title ClipIA Auto - conectar tu canal
cd /d "%~dp0"
chcp 65001 >nul
node src\conectar.js
pause
