@echo off
title Mike the Bin Man — Voice Logger
cd /d "%~dp0"
echo Starting Bin Man...
if not exist node_modules (
    echo Installing dependencies...
    npm install
)
node_modules\.bin\electron .
pause
