$ErrorActionPreference = 'SilentlyContinue'
$AppDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Url = 'http://127.0.0.1:4321'
$Repo = 'ederalor/synapse-studio'
$Branch = 'main'
$Token = ''

# Leer config local (data\config.json NUNCA se sube a GitHub)
$cfgPath = Join-Path $AppDir 'data\config.json'
if (Test-Path $cfgPath) {
  try {
    $cfg = Get-Content $cfgPath -Raw | ConvertFrom-Json
    if ($cfg.githubRepo) { $Repo = $cfg.githubRepo }
    if ($cfg.githubBranch) { $Branch = $cfg.githubBranch }
    if ($cfg.githubToken) { $Token = [string]$cfg.githubToken }
  } catch {}
}

# 1. Auto-chequeo silencioso de actualizaciones en GitHub (soporta repo privado)
try {
  $headers = @{ 'User-Agent' = 'SynapseStudio-Updater/1.2' }
  if ($Token) { $headers['Authorization'] = "Bearer $Token" }

  $localVer = '0.0.0'
  $localVerFile = Join-Path $AppDir 'version.json'
  if (Test-Path $localVerFile) {
    $localVer = (Get-Content $localVerFile -Raw | ConvertFrom-Json).version
  }
  $rawBase = "https://raw.githubusercontent.com/$Repo/$Branch"
  $remote = Invoke-RestMethod -Uri "$rawBase/version.json?ts=$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())" -Headers $headers -TimeoutSec 3
  if ($remote.version -and ([version]$remote.version -gt [version]$localVer)) {
    $backupDir = Join-Path $AppDir 'data\backups'
    New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
    $dbPath = Join-Path $AppDir 'data\synapse_studio.db'
    if (Test-Path $dbPath) {
      Copy-Item $dbPath (Join-Path $backupDir "synapse_studio_auto_$(Get-Date -Format 'yyyyMMdd_HHmmss').db") -Force
    }
    foreach ($rel in $remote.files) {
      if ($rel -and (-not $rel.StartsWith('data'))) {
        $dst = Join-Path $AppDir ($rel -replace '/', '\')
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dst) | Out-Null
        Invoke-WebRequest -Uri "$rawBase/$rel" -Headers $headers -OutFile $dst -TimeoutSec 8 -UseBasicParsing
      }
    }
    # Refrescar accesos directos e icono synapse.ico en Windows
    $ws = New-Object -ComObject WScript.Shell
    $icoPath = Join-Path $AppDir 'public\synapse.ico'
    $vbsPath = Join-Path $AppDir 'INICIAR_SYNAPSE.vbs'
    foreach ($lnk in @((Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Synapse Studio.lnk'), (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Synapse Studio.lnk'))) {
      $s = $ws.CreateShortcut($lnk)
      $s.TargetPath = 'wscript.exe'
      $s.Arguments = "`"$vbsPath`""
      $s.WorkingDirectory = $AppDir
      $s.IconLocation = "$icoPath,0"
      $s.Save()
    }
    & ie4uinit.exe -show | Out-Null
  }
} catch {}

# 2. Iniciar servidor local oculto si no esta activo
$running = $false
try {
  $r = Invoke-WebRequest -Uri "$Url/api/health" -TimeoutSec 1 -UseBasicParsing
  if ($r.StatusCode -eq 200) { $running = $true }
} catch {}

if (-not $running) {
  Start-Process -FilePath 'node' -ArgumentList 'server.js' -WorkingDirectory $AppDir -WindowStyle Hidden
  for ($i = 0; $i -lt 15; $i++) {
    Start-Sleep -Milliseconds 250
    try {
      $r = Invoke-WebRequest -Uri "$Url/api/health" -TimeoutSec 1 -UseBasicParsing
      if ($r.StatusCode -eq 200) { break }
    } catch {}
  }
}

# 3. Abrir como ventana de aplicacion nativa
$edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
$edge64 = "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
$chrome = "$env:ProgramFiles\Google\Chrome\Application\chrome.exe"
$chrome86 = "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe"

if (Test-Path $chrome) {
  Start-Process -FilePath $chrome -ArgumentList "--app=$Url"
} elseif (Test-Path $chrome86) {
  Start-Process -FilePath $chrome86 -ArgumentList "--app=$Url"
} elseif (Test-Path $edge64) {
  Start-Process -FilePath $edge64 -ArgumentList "--app=$Url"
} elseif (Test-Path $edge) {
  Start-Process -FilePath $edge -ArgumentList "--app=$Url"
} else {
  Start-Process $Url
}
