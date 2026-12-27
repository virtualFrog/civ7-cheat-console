# Builds dist\cheat-console-<version>.zip, ready to upload or to unzip into the Mods folder.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$source = Join-Path $PSScriptRoot 'cheat-console'
[xml]$modinfo = Get-Content -LiteralPath (Join-Path $source 'cheat-console.modinfo')
$dist = Join-Path $PSScriptRoot 'dist'
$zip = Join-Path $dist "cheat-console-$($modinfo.Mod.version).zip"
New-Item -ItemType Directory -Force $dist | Out-Null
if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip }

# Entries are added by hand: Windows PowerShell would write "\" separators.
$archive = [IO.Compression.ZipFile]::Open($zip, 'Create')
try {
    $files = @(Get-ChildItem -LiteralPath $source -Recurse -File) + (Get-Item -LiteralPath (Join-Path $PSScriptRoot 'LICENSE'))
    foreach ($file in $files) {
        $name = $file.Name
        if ($file.FullName.StartsWith($source)) { $name = $file.FullName.Substring($source.Length + 1).Replace('\', '/') }
        [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, "nevi0-cheat-console/$name")
    }
} finally {
    $archive.Dispose()
}
"Created $zip"

# The Steam Workshop Uploader takes a folder and rejects archives.
$workshop = Join-Path $dist 'workshop'
if (Test-Path -LiteralPath $workshop) { Remove-Item -LiteralPath $workshop -Recurse -Force }
[IO.Compression.ZipFile]::ExtractToDirectory($zip, $workshop)
"Created $workshop\nevi0-cheat-console"
