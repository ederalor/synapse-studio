@echo off
chcp 65001 >nul
title Instalador de Synapse Studio en Windows
set "SRC=%~dp0"
set "DEST=%LOCALAPPDATA%\SynapseStudio"
set "OLD=%LOCALAPPDATA%\ForjaStudio"

echo.
echo  =========================================================
echo   INSTALANDO SYNAPSE STUDIO EN WINDOWS
echo   Destino: %DEST%
echo  =========================================================
echo.

if not exist "%DEST%" mkdir "%DEST%"
if not exist "%DEST%\data\backups" mkdir "%DEST%\data\backups"

if exist "%DEST%\data\synapse_studio.db" (
  copy /Y "%DEST%\data\synapse_studio.db" "%DEST%\data\backups\synapse_studio_prev.db" >nul
  echo  [OK] Base de datos existente respaldada. No se sobreescribe.
)

if not exist "%DEST%\data\synapse_studio.db" (
  if exist "%OLD%\data\forja_studio.db" (
    copy /Y "%OLD%\data\forja_studio.db" "%DEST%\data\synapse_studio.db" >nul
    echo  [OK] Base de datos migrada desde Forja Studio.
  )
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

if not exist "%DEST%\.git" (
  where git >nul 2>nul && (
    pushd "%DEST%"
    git init >nul 2>nul
    git add -A >nul 2>nul
    git commit -m "Synapse Studio instalado v1.2.0" >nul 2>nul
    popd
  )
)

powershell -NoProfile -ExecutionPolicy Bypass -Command "$ws = New-Object -ComObject WScript.Shell; $startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Synapse Studio.lnk'; $desktop = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Synapse Studio.lnk'; foreach ($lnkPath in @($startMenu, $desktop)) { $s = $ws.CreateShortcut($lnkPath); $s.TargetPath = 'wscript.exe'; $s.Arguments = '\"%DEST%\INICIAR_SYNAPSE.vbs\"'; $s.WorkingDirectory = '%DEST%'; $s.Description = 'Synapse Studio - Estudio visual de desarrollo con IA'; $s.IconLocation = '%DEST%\public\synapse.ico,0'; $s.Save(); }"

echo.
echo  [OK] Instalado en: %DEST%
echo  [OK] Accesos directos creados con el icono oficial synapse.ico en Menu Inicio y Escritorio.
echo       Busca Synapse Studio en Inicio - clic derecho - Anclar a Inicio.
echo.
pause
