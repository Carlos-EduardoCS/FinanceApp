@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Instale o Node.js 24 LTS para iniciar o projeto.
  pause
  exit /b 1
)
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)"
if errorlevel 1 (
  echo Este projeto precisa do Node.js 24 ou mais recente.
  pause
  exit /b 1
)
if not defined HOST set HOST=127.0.0.1
if not defined PORT set PORT=4173
if not exist "node_modules\@neondatabase\serverless\package.json" (
  echo Instalando a dependencia do banco de dados...
  call npm ci --omit=dev --cache .cache\npm --no-audit --no-fund
  if errorlevel 1 (
    echo Nao foi possivel instalar. Confira sua conexao e tente novamente.
    pause
    exit /b 1
  )
)
echo Abra http://%HOST%:%PORT% no navegador depois que o servidor iniciar.
echo Mantenha esta janela aberta enquanto estiver usando o projeto.
call npm start
if errorlevel 1 pause
