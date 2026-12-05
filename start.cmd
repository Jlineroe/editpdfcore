@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if not %errorlevel%==0 (
  echo No se encontro Node.js.
  echo Instala Node.js 18 o superior desde https://nodejs.org y vuelve a ejecutar start.cmd.
  pause
  exit /b 1
)

echo Iniciando EditPDFcore v1...
echo.
start "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Milliseconds 900; Start-Process 'http://127.0.0.1:5173/'"
node server.mjs
