param([string]$DataDir = '')
$ErrorActionPreference = 'Stop'
$base = Split-Path -Parent $PSScriptRoot
$exe = Join-Path $base 'node_modules\electron\dist\electron.exe'
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
$dest = Join-Path $desktop 'PaperDesk.lnk'
if (!(Test-Path -LiteralPath $exe)) { throw 'Run npm ci and npm start once before creating the shortcut.' }
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($dest)
if ((Test-Path -LiteralPath $dest) -and $link.TargetPath -ne $exe) {throw 'Shortcut already in use.'}
$link.TargetPath = $exe
$link.WorkingDirectory = $base
$link.Arguments = '"' + $base + '"'
if (![string]::IsNullOrWhiteSpace($DataDir)) {
    $link.Arguments += ' --data-dir "' + $DataDir + '"'
}
$link.Description = 'PaperDesk'
$link.Save()
$shell.CreateShortcut($dest) | Select-Object FullName,TargetPath,Arguments,IconLocation,WorkingDirectory | Format-List
