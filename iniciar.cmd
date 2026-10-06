@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Instale o Node.js 22.13 ou mais recente para iniciar o projeto.
  pause
  exit /b 1
)
node -e "const parts=process.versions.node.split('.').map(Number); process.exit(parts[0] > 22 || (parts[0] === 22 && parts[1] >= 13) ? 0 : 1)"
if errorlevel 1 (
  echo Este projeto precisa do Node.js 22.13 ou mais recente.
  pause
  exit /b 1
)
if not defined HOST set HOST=127.0.0.1
if not defined PORT set PORT=4173
echo Abra http://%HOST%:%PORT% no navegador depois que o servidor iniciar.
echo Mantenha esta janela aberta enquanto estiver usando o projeto.
call npm start
if errorlevel 1 pause
