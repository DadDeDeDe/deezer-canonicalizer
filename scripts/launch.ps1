# Launches Deezer Canonicalizer server (if not already running) and opens it in your default browser.
param(
  [switch]$NoBrowser
)

$ErrorActionPreference = 'SilentlyContinue'
$ProjectDir = Split-Path -Parent $PSScriptRoot
$Port = 3456
$Url = "http://localhost:$Port"
$HealthUrl = "http://127.0.0.1:$Port/api/health"

# Ensure PATH includes standard Node.js install locations (helps right after fresh install)
$stdNodePaths = @(
  "$env:ProgramFiles\nodejs",
  "$env:LOCALAPPDATA\Programs\nodejs"
)
foreach ($p in $stdNodePaths) {
  if ((Test-Path $p) -and ($env:Path -notlike "*$p*")) {
    $env:Path = "$p;$env:Path"
  }
}

function Get-NodeInfo {
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $nodeCmd) { return $null }
  $verStr = (& $nodeCmd.Source -v 2>$null)
  if ($verStr -match '^v(\d+)\.(\d+)\.(\d+)') {
    return @{
      Path = $nodeCmd.Source
      Version = $verStr.Trim()
      Major = [int]$Matches[1]
      Minor = [int]$Matches[2]
      Supported = (([int]$Matches[1] -ge 24) -or (([int]$Matches[1] -eq 22) -and ([int]$Matches[2] -ge 13)))
    }
  }
  return $null
}

function Show-NodeMissingDialog($nodeInfo) {
  Add-Type -AssemblyName System.Windows.Forms | Out-Null
  $detail = if ($nodeInfo) {
    "Found Node.js $($nodeInfo.Version), which is too old (Node.js 24 LTS or 22.13+ is required for built-in SQLite)."
  } else {
    "Node.js was not found on this PC."
  }
  $msg = "$detail`n`nPlease run 'Install-Deezer-Canonicalizer.bat' in the app folder to install Node.js automatically, OR click Yes below to open the official Node.js download page (choose LTS)."
  $choice = [System.Windows.Forms.MessageBox]::Show(
    $msg,
    "Deezer Canonicalizer - Node.js Required",
    [System.Windows.Forms.MessageBoxButtons]::YesNo,
    [System.Windows.Forms.MessageBoxIcon]::Warning
  )
  if ($choice -eq [System.Windows.Forms.DialogResult]::Yes) {
    Start-Process "https://nodejs.org/"
  }
}

function Test-ServerReady {
  try {
    $res = Invoke-RestMethod -Uri $HealthUrl -UseBasicParsing -TimeoutSec 2
    return [bool]$res.ok
  } catch {
    return $false
  }
}

$nodeInfo = Get-NodeInfo
if (-not $nodeInfo -or -not $nodeInfo.Supported) {
  Show-NodeMissingDialog $nodeInfo
  exit 1
}

if (-not (Test-ServerReady)) {
  # Start Node server in a minimized terminal window so it's easy to spot & close when done
  $nodeExe = $nodeInfo.Path
  $cmd = "title Deezer Canonicalizer Server && cd /d `"$ProjectDir`" && `"$nodeExe`" server/index.mjs"
  Start-Process -FilePath "cmd.exe" -ArgumentList "/k", $cmd -WindowStyle Minimized

  # Wait up to 10 seconds for the server to become ready
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 250
    if (Test-ServerReady) { break }
  }
}

if (-not $NoBrowser) {
  Start-Process $Url
}
