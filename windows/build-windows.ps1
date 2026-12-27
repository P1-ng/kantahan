# Builds the Windows downloads into dist\: Kantahan-Setup.exe (installer) and Kantahan-Portable.zip.
#   .\windows\build-windows.ps1 -Version 1.27
# Needs nothing extra: uses the C# compiler that ships with Windows, and copies this PC's node.exe (Node 18+, x64).
param([Parameter(Mandatory)][ValidatePattern('^\d+\.\d+$')][string]$Version, [string]$Node = "$env:ProgramFiles\nodejs\node.exe", [switch]$TestBuild) # -TestBuild: installs as "Kantahan Test", next to the real one
$ErrorActionPreference = 'Stop'
$proj = $PSScriptRoot
$web = Split-Path $proj -Parent
$dist = Join-Path $web $(if ($TestBuild) { 'dist-test' } else { 'dist' })
$work = Join-Path $env:TEMP 'kantahan-win-build'
$csc = "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (Test-Path $work) { Remove-Item $work -Recurse -Force }
$pkg = Join-Path $work 'Kantahan'
New-Item -ItemType Directory -Force $dist, "$pkg\app", "$pkg\node" | Out-Null

# --- icon: the app's 192px PNG inside an .ico wrapper
$png = [IO.File]::ReadAllBytes("$web\android\res\mipmap-xxxhdpi\ic_launcher.png")
Add-Type -AssemblyName System.Drawing
$src = [Drawing.Image]::FromFile("$web\android\res\mipmap-xxxhdpi\ic_launcher.png")
$images = foreach ($size in 16, 32, 48, 192) {
  $b = New-Object Drawing.Bitmap $size, $size
  $g = [Drawing.Graphics]::FromImage($b); $g.InterpolationMode = 'HighQualityBicubic'; $g.DrawImage($src, 0, 0, $size, $size); $g.Dispose()
  $ms = New-Object IO.MemoryStream; $b.Save($ms, [Drawing.Imaging.ImageFormat]::Png); $b.Dispose()
  @{ size = $size; data = $ms.ToArray() }
}
$src.Dispose()
$ico = New-Object IO.MemoryStream; $w = New-Object IO.BinaryWriter $ico
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]$images.Count); $at = 6 + 16 * $images.Count
foreach ($i in $images) { $w.Write([byte]$i.size); $w.Write([byte]$i.size); $w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]$i.data.Length); $w.Write([uint32]$at); $at += $i.data.Length }
foreach ($i in $images) { $w.Write([byte[]]$i.data) }
[IO.File]::WriteAllBytes("$work\kantahan.ico", $ico.ToArray())

# --- version info and manifest (sharp text on high-DPI screens, no admin prompt)
foreach ($n in 'Launcher', 'Setup') {
  $title = if ($n -eq 'Setup') { 'Kantahan Setup' } else { 'Kantahan' }
  Set-Content "$work\$n.Info.cs" -Encoding UTF8 "using System.Reflection;[assembly:AssemblyTitle(`"$title`")][assembly:AssemblyProduct(`"Kantahan`")][assembly:AssemblyCompany(`"Ping`")][assembly:AssemblyCopyright(`"Copyright 2026 Ping`")][assembly:AssemblyVersion(`"$Version.0.0`")][assembly:AssemblyFileVersion(`"$Version.0.0`")]"
}
Set-Content "$work\app.manifest" -Encoding UTF8 '<?xml version="1.0" encoding="utf-8"?><assembly manifestVersion="1.0" xmlns="urn:schemas-microsoft-com:asm.v1"><trustInfo xmlns="urn:schemas-microsoft-com:asm.v3"><security><requestedPrivileges><requestedExecutionLevel level="asInvoker" uiAccess="false"/></requestedPrivileges></security></trustInfo><application xmlns="urn:schemas-microsoft-com:asm.v3"><windowsSettings><dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true</dpiAware></windowsSettings></application></assembly>'
$common = '/nologo', '/optimize+', '/target:winexe', '/platform:x64', '/codepage:65001', "/win32icon:$work\kantahan.ico", "/win32manifest:$work\app.manifest", '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.IO.Compression.dll', '/r:System.IO.Compression.FileSystem.dll'
if ($TestBuild) { $common += '/define:TESTBUILD' }
& $csc @common "/out:$pkg\Kantahan.exe" "$proj\Launcher.cs" "$work\Launcher.Info.cs"; if ($LASTEXITCODE) { throw 'launcher failed to compile' }

# --- the app
foreach ($f in 'server.js', 'package.json', 'channels.txt', 'Kantahan.apk', 'Kantahan.apk.json') { Copy-Item "$web\$f" "$pkg\app\" }
foreach ($d in 'public', 'catalog') { Copy-Item "$web\$d" "$pkg\app\$d" -Recurse }
Copy-Item $Node "$pkg\node\node.exe"
foreach ($f in 'LICENSE.md', 'THIRD-PARTY-NOTICES.md') { Copy-Item "$web\$f" $pkg }
Copy-Item "$proj\node-LICENSE.txt" "$pkg\node\LICENSE.txt"
Copy-Item "$proj\README.txt" $pkg

Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
function New-Zip($dir, $out, [string]$prefix) { # forward slashes, so every unzip tool is happy
  if (Test-Path $out) { Remove-Item $out }
  $z = [IO.Compression.ZipFile]::Open($out, 'Create')
  try { Get-ChildItem $dir -Recurse -File | ForEach-Object { [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($z, $_.FullName, $prefix + $_.FullName.Substring($dir.Length + 1).Replace('\', '/'), 'Optimal') } } finally { $z.Dispose() }
}
New-Zip $pkg "$work\payload.zip" ''
& $csc @common "/out:$dist\Kantahan-Setup.exe" "/resource:$work\payload.zip,payload.zip" "$proj\Setup.cs" "$work\Setup.Info.cs"; if ($LASTEXITCODE) { throw 'installer failed to compile' }
Set-Content "$pkg\portable.txt" -Encoding ASCII 'This file makes Kantahan portable: songs, settings and media stay in this folder. Delete it to use %LOCALAPPDATA%\Kantahan instead.'
New-Zip $pkg "$dist\Kantahan-Portable.zip" 'Kantahan/'
Remove-Item $work -Recurse -Force
Get-ChildItem $dist -Filter 'Kantahan-*' | ForEach-Object { '{0}  {1:N1} MB' -f $_.Name, ($_.Length / 1MB) }
