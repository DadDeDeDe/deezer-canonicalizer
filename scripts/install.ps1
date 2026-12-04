# First-time setup for Deezer Canonicalizer on a Windows PC:
# 1. Verifies Node.js 24 LTS (or 22.13+) is installed, and offers 1-click install via winget or nodejs.org.
# 2. Creates the custom-icon Desktop shortcut pointing to THIS folder.
# 3. Optionally launches the server and opens the web app.

$ErrorActionPreference = 'Stop'
$ProjectDir = Split-Path -Parent $PSScriptRoot

Write-Host ""
Write-Host "=====================================================" -ForegroundColor Magenta
Write-Host "   Deezer Canonicalizer - Windows Setup" -ForegroundColor White
Write-Host "=====================================================" -ForegroundColor Magenta
Write-Host "App folder: $ProjectDir" -ForegroundColor DarkGray
Write-Host ""

function Refresh-PathFromRegistry {
  $machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
  $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
  $env:Path = "$machinePath;$userPath"
  foreach ($p in @("$env:ProgramFiles\nodejs", "$env:LOCALAPPDATA\Programs\nodejs")) {
    if ((Test-Path $p) -and ($env:Path -notlike "*$p*")) {
      $env:Path = "$p;$env:Path"
    }
  }
}

function Get-NodeInfo {
  Refresh-PathFromRegistry
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $cmd) { return $null }
  $verStr = (& $cmd.Source -v 2>$null)
  if ($verStr -match '^v(\d+)\.(\d+)\.(\d+)') {
    $maj = [int]$Matches[1]
    $min = [int]$Matches[2]
    return @{
      Path = $cmd.Source
      Version = $verStr.Trim()
      Major = $maj
      Minor = $min
      Supported = (($maj -ge 24) -or (($maj -eq 22) -and ($min -ge 13)))
    }
  }
  return $null
}

# ---- Step 1: Check Node.js ----
Write-Host "[1/3] Checking Node.js runtime..." -ForegroundColor Cyan
$node = Get-NodeInfo

if ($node -and $node.Supported) {
  Write-Host "  OK: Found Node.js $($node.Version) at $($node.Path)" -ForegroundColor Green
} else {
  if ($node) {
    Write-Host "  Found Node.js $($node.Version), which is too old." -ForegroundColor Yellow
    Write-Host "  Deezer Canonicalizer requires Node.js 24 LTS (or 22.13+) for built-in SQLite." -ForegroundColor Yellow
  } else {
    Write-Host "  Node.js is not installed on this PC yet." -ForegroundColor Yellow
    Write-Host "  Deezer Canonicalizer needs Node.js 24 LTS (free, official runtime)." -ForegroundColor Yellow
  }
  Write-Host ""

  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if ($winget) {
    $ans = Read-Host "Install Node.js LTS automatically using Windows Package Manager (winget)? [Y/n]"
    if ($ans -eq '' -or $ans -match '^[Yy]') {
      Write-Host "  Installing OpenJS.NodeJS.LTS via winget (you may see a Windows confirmation prompt)..." -ForegroundColor Cyan
      & winget install --id OpenJS.NodeJS.LTS --exact --accept-source-agreements --accept-package-agreements
      Start-Sleep -Seconds 2
      $node = Get-NodeInfo
    }
  }

  if (-not $node -or -not $node.Supported) {
    Write-Host ""
    Write-Host "Opening https://nodejs.org/ in your browser..." -ForegroundColor Cyan
    Write-Host "  1. Download and run the 'LTS' Windows installer (.msi)." -ForegroundColor White
    Write-Host "  2. Keep all default install options." -ForegroundColor White
    Write-Host "  3. Come back here and press Enter once installation finishes." -ForegroundColor White
    Start-Process "https://nodejs.org/"
    Read-Host "`nPress Enter after Node.js finishes installing"
    $node = Get-NodeInfo
  }

  if (-not $node -or -not $node.Supported) {
    Write-Host ""
    Write-Host "Could not detect Node.js 22.13+ / 24 LTS yet." -ForegroundColor Red
    Write-Host "If you just installed Node.js, close this window and double-click Install-Deezer-Canonicalizer.bat again." -ForegroundColor Yellow
    Write-Host ""
    Read-Host "Press Enter to exit"
    exit 1
  }

  Write-Host "  OK: Node.js $($node.Version) is ready!" -ForegroundColor Green
}

# ---- Step 2: Verify pre-built frontend ----
Write-Host ""
Write-Host "[2/3] Checking built web UI..." -ForegroundColor Cyan
$distIndex = Join-Path $ProjectDir "client\dist\index.html"
if (Test-Path $distIndex) {
  Write-Host "  OK: Pre-built frontend found (client\dist\index.html) - no npm install needed!" -ForegroundColor Green
} else {
  Write-Host "  Pre-built frontend not found; installing frontend packages & building..." -ForegroundColor Yellow
  Push-Location (Join-Path $ProjectDir "client")
  try {
    & npm install
    & npm run build
  } finally {
    Pop-Location
  }
}

# ---- Step 3: Create Desktop Shortcut ----
Write-Host ""
Write-Host "[3/3] Creating Desktop launcher shortcut..." -ForegroundColor Cyan
$createShortcut = Join-Path $ProjectDir "scripts\create-shortcut.ps1"
& $createShortcut

Write-Host ""
Write-Host "=====================================================" -ForegroundColor Green
Write-Host "   Setup Complete!" -ForegroundColor Green
Write-Host "=====================================================" -ForegroundColor Green
Write-Host "  - Double-click 'Deezer Canonicalizer' on your Desktop anytime to launch." -ForegroundColor White
Write-Host "  - Or double-click 'Start Deezer Canonicalizer.bat' in this folder." -ForegroundColor White
Write-Host "  - Keep this folder where it is (the Desktop icon points to it)." -ForegroundColor DarkGray
Write-Host ""

$launchNow = Read-Host "Launch Deezer Canonicalizer now? [Y/n]"
if ($launchNow -eq '' -or $launchNow -match '^[Yy]') {
  & (Join-Path $ProjectDir "scripts\launch.ps1")
}
