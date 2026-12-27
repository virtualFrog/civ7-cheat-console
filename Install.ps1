# Copies the mod into the Civ VII Mods folder. Re-run after every change.
$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot 'cheat-console'
$mods   = Join-Path $env:LOCALAPPDATA "Firaxis Games\Sid Meier's Civilization VII\Mods"
$target = Join-Path $mods 'nevi0-cheat-console'
$legacy = Join-Path $mods 'cheat-console' # folder name before 1.0

if (-not (Test-Path -LiteralPath $mods)) { throw "Mods folder not found: $mods" }
foreach ($old in $target, $legacy) {
    if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force }
}
Copy-Item -LiteralPath $source -Destination $target -Recurse
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'LICENSE') -Destination $target
"Installed to $target"
