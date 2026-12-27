# Builds dist\kantahan-linux.tar.gz: the server, web pages, song list and the Android app it offers to phones.
$ErrorActionPreference = 'Stop'
$web = Split-Path $PSScriptRoot -Parent
$out = Join-Path $web 'dist\kantahan-linux.tar.gz'
$work = Join-Path $env:TEMP 'kantahan-linux-build'
if (Test-Path $work) { Remove-Item $work -Recurse -Force }
New-Item -ItemType Directory -Force "$work\kantahan\media", "$work\kantahan\data", (Split-Path $out) | Out-Null
foreach ($f in 'server.js', 'package.json', 'channels.txt', 'Dockerfile', 'docker-compose.yml', 'start.sh', 'install-service.sh', 'README.md', 'CHANGELOG.md', 'LICENSE.md', 'THIRD-PARTY-NOTICES.md', 'Kantahan.apk', 'Kantahan.apk.json') { Copy-Item "$web\$f" "$work\kantahan\" }
foreach ($d in 'public', 'catalog') { Copy-Item "$web\$d" "$work\kantahan\$d" -Recurse }
Copy-Item "$web\media\README.txt" "$work\kantahan\media\"
Copy-Item "$web\data\custom-songs.example.json" "$work\kantahan\data\"
foreach ($f in 'start.sh', 'install-service.sh', 'Dockerfile', 'docker-compose.yml') { if ([IO.File]::ReadAllText("$work\kantahan\$f").Contains("`r")) { throw "$f has Windows line endings; Linux needs LF" } }
# the server tells people about updates by comparing this number, so it must be the version being built
$v = (Get-Content "$web\package.json" -Raw | ConvertFrom-Json).version; $apkV = (Get-Content "$web\Kantahan.apk.json" -Raw | ConvertFrom-Json).versionName
if ("$v" -notlike "$($apkV -replace '-test$','').*") { throw "package.json says $v but the app is $apkV; set the version in package.json" }
tar -czf $out -C $work kantahan
if ($LASTEXITCODE -ne 0) { throw 'tar failed' }
Remove-Item $work -Recurse -Force
'{0}  {1:N0} KB' -f (Split-Path $out -Leaf), ((Get-Item $out).Length / 1KB)
