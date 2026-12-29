@echo off
chcp 65001 >nul
title Desinstalar Synapse Studio
set "DEST=%LOCALAPPDATA%\SynapseStudio"
echo.
echo  Eliminando accesos directos de Synapse Studio...
del /Q "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Synapse Studio.lnk" >nul 2>nul
del /Q "%USERPROFILE%\Desktop\Synapse Studio.lnk" >nul 2>nul
echo  [OK] Accesos directos eliminados.
echo  Tu base de datos se conserva segura en: %DEST%\data
echo.
pause
