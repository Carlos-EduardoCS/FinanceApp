@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Instale o Node.js 24 LTS antes de conectar a Vercel.
  pause
  exit /b 1
)
set "npm_config_cache=%CD%\.cache\npm"
set "NO_UPDATE_NOTIFIER=1"
set "VERCEL_TELEMETRY_DISABLED=1"
echo Preparando a ferramenta oficial da Vercel...
echo Abra o endereco informado, entre na sua conta e conclua Allow Access.
echo Aguarde esta janela confirmar o acesso antes de fecha-la.
call npx --yes --package vercel@62.4.0 vercel --global-config .cache/vercel login
if errorlevel 1 (
  echo O acesso nao foi concluido. Voce pode abrir este arquivo para tentar novamente.
  pause
  exit /b 1
)
echo Acesso concluido. Volte ao Codex para continuar a conexao com o Neon.
pause
