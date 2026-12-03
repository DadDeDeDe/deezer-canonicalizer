$ProjectDir = Split-Path -Parent $PSScriptRoot
$Desktop = [Environment]::GetFolderPath('Desktop')
$ShortcutPath = Join-Path $Desktop "Deezer Canonicalizer.lnk"
$LaunchScript = Join-Path $ProjectDir "scripts\launch.ps1"
$IconPath = Join-Path $ProjectDir "assets\canonicalizer.ico"

$WshShell = New-Object -ComObject WScript.Shell
$Shortcut = $WshShell.CreateShortcut($ShortcutPath)
$Shortcut.TargetPath = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$Shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$LaunchScript`""
$Shortcut.WorkingDirectory = $ProjectDir
$Shortcut.IconLocation = "$IconPath,0"
$Shortcut.Description = "Launch Deezer Canonicalizer server and open the web UI"
$Shortcut.Save()

Write-Output "Created Desktop shortcut: $ShortcutPath"
