@echo off
title ClipIA Auto - automatico en este PC
cd /d "%~dp0"
chcp 65001 >nul
schtasks /Create /F /TN "ClipIA Auto" /SC HOURLY /MO 3 /TR "wscript.exe \"%~dp0src\oculto.vbs\"" || (echo [X] Windows no dejo crear la tarea. & pause & exit /b 1)
node -e "const f='config.json',fs=require('fs');fs.writeFileSync(f,fs.readFileSync(f,'utf8').replace(/\x22motor\x22: *\x22\w+\x22/,'\x22motor\x22: \x22pc\x22'))"
node src\pc.js --solo-sincronizar
schtasks /Run /TN "ClipIA Auto" >nul
echo.
echo [OK] Cada 3 horas, con el PC encendido, trabaja solo y sin ventanas.
echo      Lo que va haciendo queda en registro.txt
pause
