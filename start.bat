@echo off
setlocal
cd /d "%~dp0"

title Media Remote Receiver

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [Media Remote] Node.js 18 or newer is required to run the Windows receiver.
  echo Install it from https://nodejs.org/ ^(LTS^), then double-click start.bat again.
  echo.
  pause
  exit /b 1
)

for /f "tokens=1 delims=." %%v in ('node -p "process.versions.node"') do set "NODE_MAJOR=%%v"
if %NODE_MAJOR% LSS 18 (
  echo.
  echo [Media Remote] Node.js 18 or newer is required. Found version:
  node -v
  echo.
  pause
  exit /b 1
)

:: Check that all three modules actually load on this PC. This catches a
:: missing install as well as a node_modules folder copied from another OS
:: (Koffi ships platform-specific Windows binaries).
node -e "require('express');require('ws');require('koffi');" >nul 2>nul
if errorlevel 1 (
  if exist "node_modules" (
    echo [Media Remote] Refreshing receiver dependencies for this PC...
    rmdir /s /q "node_modules"
  ) else (
    echo [Media Remote] Installing receiver dependencies ^(first run only^)...
  )
  call npm install --omit=dev
  if errorlevel 1 (
    echo.
    echo [Media Remote] npm install failed. Check your internet connection and try again.
    echo.
    pause
    exit /b 1
  )
  node -e "require('express');require('ws');require('koffi');" >nul 2>nul
  if errorlevel 1 (
    echo.
    echo [Media Remote] Receiver dependencies could not be loaded in this Node.js installation.
    echo Use 64-bit Node.js 18 or newer, then double-click start.bat again.
    echo.
    pause
    exit /b 1
  )
)

echo.
echo Starting Media Remote receiver. Keep this window open while using the remote.
echo Press Ctrl+C to stop.
echo.
node receiver\server.js
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
  echo.
  echo [Media Remote] Receiver exited with code %EXIT_CODE%.
  pause
)
endlocal
