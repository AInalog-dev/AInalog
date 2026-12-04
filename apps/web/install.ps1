# AInalog / SpiceOwl Connector one-line installer for Windows (PowerShell 5.1 & 7+).
# Usage:
#   irm https://ainalog-dev.github.io/AInalog/install.ps1 | iex
# Optional env vars:
#   $env:AINALOG_AUTOSTART = "0"   # Disable silent login autostart (enabled by default)
#   $env:SPICEOWL_SOURCE   = "..." # Override SpiceOwl package source URL or local path
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$AInalogUrl = 'https://ainalog-dev.github.io/AInalog/'
$SpiceOwlSource = if (-not [string]::IsNullOrWhiteSpace($env:SPICEOWL_SOURCE)) {
  $env:SPICEOWL_SOURCE.Trim().Trim('"', "'")
} else {
  'https://github.com/spiceowl-dev/spiceowl/archive/refs/heads/main.zip'
}
$LocalApp = if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) { $env:LOCALAPPDATA } else { Join-Path $HOME 'AppData\Local' }
$AppHome = Join-Path $LocalApp 'SpiceOwl'
$VenvDir = Join-Path $AppHome 'venv'
$VenvPy = Join-Path $VenvDir 'Scripts\python.exe'
$UvDir = Join-Path $AppHome 'bin'
$UvExe = Join-Path $UvDir 'uv.exe'

function Invoke-NativeProbe {
  param(
    [Parameter(Mandatory = $true)][string]$Exe,
    [string[]]$Arguments = @()
  )
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $null = & $Exe @Arguments 2>&1
    return ($LASTEXITCODE -eq 0)
  } catch {
    return $false
  } finally {
    $ErrorActionPreference = $prev
  }
}

function Test-Python311 {
  param(
    [Parameter(Mandatory = $true)][string]$Exe,
    [string[]]$PrefixArgs = @()
  )
  if ($Exe -match '(?i)[\\/]WindowsApps[\\/]python') { return $false }
  $argsList = @()
  $argsList += $PrefixArgs
  $argsList += @('-X', 'utf8', '-c', 'import ssl, sqlite3, sys, venv; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)')
  return Invoke-NativeProbe -Exe $Exe -Arguments $argsList
}

Write-Host ''
Write-Host '============================================================'
Write-Host '  AInalog Local Connector Installer (Windows / SpiceOwl)'
Write-Host '============================================================'
Write-Host ''

New-Item -ItemType Directory -Force -Path $AppHome | Out-Null

# Stop any running Connector before upgrading site-packages on Windows.
if (Test-Path $VenvPy) {
  $null = Invoke-NativeProbe -Exe $VenvPy -Arguments @('-X', 'utf8', '-m', 'spiceowl', 'connector', 'stop')
}

$PyCmd = $null
$PyArgs = @()
$ReuseVenv = $false
$UseUv = $null

Write-Host '[1/4] Checking Python 3.11+ runtime...'
if ((Test-Path $VenvPy) -and (Invoke-NativeProbe -Exe $VenvPy -Arguments @('-X', 'utf8', '-c', 'import ssl, sqlite3, sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)'))) {
  $PyCmd = $VenvPy
  $ReuseVenv = $true
}

if (-not $PyCmd) {
  $pyLauncher = Get-Command py -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($pyLauncher) {
    foreach ($ver in @('-3.15', '-3.14', '-3.13', '-3.12', '-3.11', '-3')) {
      if (Test-Python311 -Exe $pyLauncher.Source -PrefixArgs @($ver)) {
        $PyCmd = $pyLauncher.Source
        $PyArgs = @($ver)
        break
      }
    }
  }
}

if (-not $PyCmd) {
  foreach ($cand in @('python3.exe', 'python.exe')) {
    $matches = @(Get-Command $cand -All -ErrorAction SilentlyContinue)
    foreach ($item in $matches) {
      if ($item.Source -and (Test-Python311 -Exe $item.Source)) {
        $PyCmd = $item.Source
        break
      }
    }
    if ($PyCmd) { break }
  }
}

if (-not $PyCmd) {
  foreach ($minor in @('315', '314', '313', '312', '311')) {
    foreach ($base in @(
      (Join-Path $LocalApp "Programs\Python\Python$minor\python.exe"),
      (Join-Path $env:ProgramFiles "Python$minor\python.exe")
    )) {
      if ($base -and (Test-Path $base) -and (Test-Python311 -Exe $base)) {
        $PyCmd = $base
        break
      }
    }
    if ($PyCmd) { break }
  }
}

if (-not $PyCmd) {
  Write-Host '  No system Python 3.11+ found; bootstrapping standalone uv runtime (no admin required)...'
  New-Item -ItemType Directory -Force -Path $UvDir | Out-Null
  if (Test-Path $UvExe) {
    $UseUv = $UvExe
  } else {
    $uvFound = Get-Command uv -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($uvFound) {
      $UseUv = $uvFound.Source
    } else {
      $env:UV_UNMANAGED_INSTALL = $UvDir
      Invoke-RestMethod 'https://astral.sh/uv/install.ps1' | Invoke-Expression
      if (Test-Path $UvExe) {
        $UseUv = $UvExe
      } else {
        throw 'Failed to bootstrap Python 3.12. Install Python 3.12 from https://www.python.org/downloads/windows/ and retry.'
      }
    }
  }
  Write-Host "[2/4] Creating isolated virtualenv at $VenvDir..."
  & $UseUv python install 3.12
  if ($LASTEXITCODE -ne 0) { throw 'uv failed to install Python 3.12.' }
  $null = Invoke-NativeProbe -Exe $UseUv -Arguments @('venv', '--python', '3.12', '--seed', '--clear', $VenvDir)
  if (-not (Test-Path $VenvPy)) {
    & $UseUv venv --python 3.12 --clear $VenvDir
    if ($LASTEXITCODE -ne 0) { throw "Failed to create virtualenv at $VenvDir." }
  }
  & $UseUv pip install --python $VenvPy --upgrade --no-deps $SpiceOwlSource
  if ($LASTEXITCODE -ne 0) { throw "Failed to install SpiceOwl from $SpiceOwlSource." }
} else {
  Write-Host "[2/4] Installing SpiceOwl Connector into $VenvDir..."
  if (-not $ReuseVenv) {
    $venvArgs = @()
    $venvArgs += $PyArgs
    $venvArgs += @('-m', 'venv', '--clear', $VenvDir)
    & $PyCmd @venvArgs
    if ($LASTEXITCODE -ne 0) { throw "Failed to create virtualenv at $VenvDir." }
  }
  $hasPip = Invoke-NativeProbe -Exe $VenvPy -Arguments @('-X', 'utf8', '-m', 'pip', '--version')
  if (-not $hasPip) {
    $uvFallback = if (Test-Path $UvExe) { $UvExe } else { (Get-Command uv -ErrorAction SilentlyContinue | Select-Object -First 1).Source }
    if ($uvFallback) {
      & $uvFallback pip install --python $VenvPy --upgrade --no-deps $SpiceOwlSource
      if ($LASTEXITCODE -ne 0) { throw "Failed to install SpiceOwl from $SpiceOwlSource." }
    } else {
      $null = Invoke-NativeProbe -Exe $VenvPy -Arguments @('-X', 'utf8', '-m', 'ensurepip', '--upgrade')
      & $VenvPy -X utf8 -m pip install --upgrade --no-deps $SpiceOwlSource
      if ($LASTEXITCODE -ne 0) { throw "Failed to install SpiceOwl from $SpiceOwlSource." }
    }
  } else {
    & $VenvPy -X utf8 -m pip install --upgrade --no-deps --quiet $SpiceOwlSource
    if ($LASTEXITCODE -ne 0) {
      & $VenvPy -X utf8 -m pip install --upgrade --no-deps $SpiceOwlSource
      if ($LASTEXITCODE -ne 0) { throw "Failed to install SpiceOwl from $SpiceOwlSource." }
    }
  }
}

Write-Host '[3/4] Registering spiceowl:// protocol and starting headless Connector...'
$autostartDisabled = ($env:AINALOG_AUTOSTART -eq '0') -or ($env:CHIPDOCK_AUTOSTART -eq '0')
$installArgs = @('-X', 'utf8', '-m', 'spiceowl', 'connector', 'install', '--restart')
if ($autostartDisabled) { $installArgs += '--no-autostart' }
& $VenvPy @installArgs
if ($LASTEXITCODE -ne 0) { throw 'SpiceOwl Connector registration/start failed.' }

Write-Host '[4/4] Verifying local Connector health across loopback ports...'
$ReadyUrl = $null
$Ports = @(8765, 18765, 28765, 38765, 48765)
for ($attempt = 0; $attempt -lt 15 -and (-not $ReadyUrl); $attempt++) {
  foreach ($port in $Ports) {
    try {
      $resp = Invoke-RestMethod -Uri "http://127.0.0.1:$port/health" -Headers @{ Origin = 'https://ainalog-dev.github.io' } -TimeoutSec 1
      if ($resp -and $resp.ok -eq $true -and $resp.product -eq 'spiceowl') {
        $ReadyUrl = "http://127.0.0.1:$port"
        break
      }
    } catch {}
  }
  if (-not $ReadyUrl) { Start-Sleep -Milliseconds 400 }
}

Write-Host ''
Write-Host '============================================================'
if ($ReadyUrl) {
  Write-Host "  [OK] AInalog / SpiceOwl Connector is ready at $ReadyUrl/health"
} else {
  Write-Host '  [INFO] Connector installed; starting in background.'
  Write-Host "  Log: $LocalApp\spiceowl\connector.log"
}
Write-Host "  Install dir : $AppHome"
Write-Host '  Protocol    : spiceowl://start registered'
Write-Host "  Open AInalog: $AInalogUrl"
Write-Host '============================================================'
Write-Host ''
