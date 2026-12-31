@echo off
title ClipIA Auto - subir a GitHub
cd /d "%~dp0"
chcp 65001 >nul
if not exist .github\workflows\automatico.yml (echo [X] Falta la carpeta .github: descomprime aqui automatizacion-github.zip & pause & exit /b 1)
where git >nul 2>nul || (echo [X] Falta Git: winget install Git.Git   ^(luego abre esto otra vez^) & pause & exit /b 1)
where gh >nul 2>nul || (echo [X] Falta GitHub CLI: winget install GitHub.cli   ^(luego abre esto otra vez^) & pause & exit /b 1)
gh auth status >nul 2>nul || gh auth login --hostname github.com --git-protocol https --web --scopes workflow
gh auth status >nul 2>nul || (echo [X] No se inicio sesion en GitHub. & pause & exit /b 1)
gh auth setup-git
if not exist .git git init -q -b main
git config user.name >nul || git config user.name "ClipIA Auto"
git config user.email >nul || git config user.email "clipia@users.noreply.github.com"
git add -A
git diff --cached --quiet || git commit -q -m "ClipIA Auto"
git remote get-url origin >nul 2>nul
if errorlevel 1 (
  gh repo create clipia-auto --private --source . --remote origin --push || (echo [X] No se pudo crear el repositorio. & pause & exit /b 1)
) else (
  git pull -q --rebase
  git push -q -u origin main || (echo [X] No se pudo subir. & pause & exit /b 1)
)
if exist .credenciales.json (
  gh secret set YOUTUBE_CREDENCIALES < .credenciales.json && echo [OK] Tu permiso de YouTube quedo como secreto en GitHub.
) else (
  echo [i] Falta conectar tu canal: abre 3-conectar-youtube.bat
)
echo [OK] Subido a GitHub.
gh repo view --web
pause
