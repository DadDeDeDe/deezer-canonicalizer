# Launches Deezer Canonicalizer server (if not already running) and opens it in your default browser.
param(
  [switch]$NoBrowser
)

$ErrorActionPreference = 'SilentlyContinue'
$ProjectDir = Split-Path -Parent $PSScriptRoot
$Port = 3456
$Url = "http://localhost:$Port"
$HealthUrl = "http://127.0.0.1:$Port/api/health"

function Test-ServerReady {
  try {
    $res = Invoke-RestMethod -Uri $HealthUrl -UseBasicParsing -TimeoutSec 2
    return [bool]$res.ok
  } catch {
    return $false
  }
}

if (-not (Test-ServerReady)) {
  # Start Node server in a minimized terminal window so it's easy to spot & close when done
  $cmd = "title Deezer Canonicalizer Server && cd /d `"$ProjectDir`" && node server/index.mjs"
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
