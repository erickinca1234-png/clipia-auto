@echo off
title ClipIA Auto - apagar en este PC
cd /d "%~dp0"
chcp 65001 >nul
schtasks /Delete /F /TN "ClipIA Auto"
node -e "const f='config.json',fs=require('fs');fs.writeFileSync(f,fs.readFileSync(f,'utf8').replace(/\x22motor\x22: *\x22\w+\x22/,'\x22motor\x22: \x22github\x22'))"
node src\pc.js --solo-sincronizar
echo [OK] Este PC ya no hace los cortes. Vuelve a intentarlo GitHub.
pause
