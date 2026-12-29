@echo off
chcp 65001 >nul
title Actualizador de Synapse Studio
set "SRC=%~dp0"
set "DEST=%LOCALAPPDATA%\SynapseStudio"
echo.
echo  Actualizando Synapse Studio desde Google Drive...
if not exist "%DEST%" mkdir "%DEST%"
if not exist "%DEST%\data\backups" mkdir "%DEST%\data\backups"
if exist "%DEST%\data\synapse_studio.db" (
  copy /Y "%DEST%\data\synapse_studio.db" "%DEST%\data\backups\synapse_studio_prev.db" >nul
  echo  [OK] Base de datos respaldada. No se sobreescribe.
)
xcopy /E /I /Y "%SRC%public" "%DEST%\public" >nul
copy /Y "%SRC%server.js" "%DEST%\server.js" >nul
copy /Y "%SRC%package.json" "%DEST%\package.json" >nul
copy /Y "%SRC%schema_synapse_studio.sql" "%DEST%\schema_synapse_studio.sql" >nul
copy /Y "%SRC%version.json" "%DEST%\version.json" >nul
copy /Y "%SRC%INICIAR_APP.ps1" "%DEST%\INICIAR_APP.ps1" >nul
copy /Y "%SRC%INICIAR_SYNAPSE.vbs" "%DEST%\INICIAR_SYNAPSE.vbs" >nul
copy /Y "%SRC%INICIAR_SYNAPSE.bat" "%DEST%\INICIAR_SYNAPSE.bat" >nul
copy /Y "%SRC%ACTUALIZAR_SYNAPSE.bat" "%DEST%\ACTUALIZAR_SYNAPSE.bat" >nul
copy /Y "%SRC%DESINSTALAR_SYNAPSE.bat" "%DEST%\DESINSTALAR_SYNAPSE.bat" >nul
copy /Y "%SRC%README_PC.md" "%DEST%\README_PC.md" >nul
echo  [OK] Synapse Studio actualizado a la version mas reciente.
echo.
pause
