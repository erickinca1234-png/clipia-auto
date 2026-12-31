@echo off
title ClipIA Auto - montar en GitHub
cd /d "%~dp0"
chcp 65001 >nul
rem Recien instalados, Windows no los muestra a las ventanas ya abiertas: se buscan donde quedan siempre.
set "PATH=%PATH%;%ProgramFiles%\nodejs;%ProgramFiles%\Git\cmd;%ProgramFiles%\GitHub CLI;%LOCALAPPDATA%\Programs\Git\cmd"
where node >nul 2>nul || winget install --id OpenJS.NodeJS.LTS -e
where git >nul 2>nul || winget install --id Git.Git -e
where gh >nul 2>nul || winget install --id GitHub.cli -e
set FALTA=
where node >nul 2>nul || set FALTA=%FALTA% Node.js
where git >nul 2>nul || set FALTA=%FALTA% Git
where gh >nul 2>nul || set FALTA=%FALTA% GitHub-CLI
if defined FALTA goto falta
node src\empezar.js
pause
exit /b
:falta
echo.
echo [X] Windows no encuentra:%FALTA%
echo     Reinicia el PC y abre EMPEZAR otra vez.
pause
