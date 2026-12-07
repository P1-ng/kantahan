# Builds Kantahan.apk without Gradle: aapt2 (resources) -> javac -> d8 (dex) -> zipalign -> apksigner.
# Needs the JDK and Android SDK under E:\AndroidTools (or pass -Tools).  Usage:  powershell -File build-apk.ps1
param(
  [string]$Tools = 'E:\AndroidTools',
  [string]$VersionName = '',          # default: 1.<build number>
  [string[]]$UpdateUrl = @()          # where installed apps look for updates; default: this PC's Wi-Fi/LAN address
)
$ErrorActionPreference = 'Stop'
$proj = $PSScriptRoot
$web = Split-Path $proj -Parent                       # the kantahan folder (public/ + catalog/)
$jdk = (Get-ChildItem "$Tools\jdk-unpack" -Directory | Select-Object -First 1).FullName
$bt = "$Tools\sdk\build-tools\34.0.0"
$androidJar = "$Tools\sdk\platforms\android-34\android.jar"
$build = "$Tools\build\kantahan"                       # build output kept outside OneDrive
$env:JAVA_HOME = $jdk
$env:Path = "$jdk\bin;$env:Path"

function Invoke-Step($name, [scriptblock]$cmd) {
  Write-Host "== $name"
  & $cmd
  if ($LASTEXITCODE -ne 0) { throw "$name failed (exit $LASTEXITCODE)" }
}

if (Test-Path $build) { Remove-Item -Recurse -Force $build }
New-Item -ItemType Directory -Force "$build\assets\catalog", "$build\gen", "$build\classes", "$build\dex" | Out-Null

# 1. web app + song list go in as assets (same files the PC server uses)
Copy-Item -Recurse "$web\public" "$build\assets\public"
Copy-Item "$web\catalog\songs.json" "$build\assets\catalog\songs.json"
# priority / blacklisted YouTube channels (the user edits this file; it goes in with every build)
if (Test-Path "$web\channels.txt") { Copy-Item "$web\channels.txt" "$build\assets\channels.txt" } else { Write-Warning 'channels.txt not found: the app will have no priority or blacklisted channels' }

# 2. version: a counter that only goes up (installed apps update when the server offers a higher number)
$counterFile = "$proj\version-code.txt"
$versionCode = if (Test-Path $counterFile) { [int](Get-Content $counterFile -Raw) + 1 } else { 26120300 }
Set-Content -Path $counterFile -Value $versionCode -NoNewline -Encoding ascii
if (-not $VersionName) { $VersionName = '1.' + ($versionCode - 26120300 + 2) }

# where the app checks for updates: this PC's LAN address(es) on the Kantahan port (it also scans the Wi-Fi if they change)
if (-not $UpdateUrl.Count) {
  $UpdateUrl = @(Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' } |
    ForEach-Object { $_.IPv4Address.IPAddress } | Where-Object { $_ -notlike '169.254.*' } | ForEach-Object { "http://$($_):8080" })
}
# online updates: the public GitHub releases address in update-online.txt (one line), e.g.
#   https://github.com/<user>/kantahan-updates/releases/latest/download/
$onlineFile = "$proj\update-online.txt"
$online = if (Test-Path $onlineFile) { (Get-Content $onlineFile -Raw).Trim() } else { '' }
if ($online -and $online -notmatch '^https://') { throw "update-online.txt must hold an https:// address" }
$cfg = @{ sources = @($UpdateUrl) }
if ($online) { $cfg.online = $online.TrimEnd('/') + '/' }
$cfg | ConvertTo-Json -Compress | Set-Content -Path "$build\assets\update.json" -Encoding ascii
Write-Host "version $VersionName ($versionCode); update source: $($UpdateUrl -join ', ')$(if ($online) { "; online: $online" })"

# 3. resources + manifest
Invoke-Step 'aapt2 compile' { & "$bt\aapt2.exe" compile --dir "$proj\res" -o "$build\res.zip" }
Invoke-Step 'aapt2 link' {
  & "$bt\aapt2.exe" link -o "$build\unaligned.apk" -I $androidJar --manifest "$proj\AndroidManifest.xml" `
    -R "$build\res.zip" -A "$build\assets" --java "$build\gen" --auto-add-overlay `
    --min-sdk-version 24 --target-sdk-version 34 --version-code $versionCode --version-name $VersionName
}

# 3. Java -> classes -> dex (Java 8 language level, checked against the Android API)
$sources = @(Get-ChildItem "$proj\src" -Recurse -Filter *.java | ForEach-Object FullName) + @(Get-ChildItem "$build\gen" -Recurse -Filter *.java | ForEach-Object FullName)
$bootCp = "$androidJar;$bt\core-lambda-stubs.jar"   # lambda stubs: android.jar lacks LambdaMetafactory.metafactory
Invoke-Step 'javac' { & "$jdk\bin\javac.exe" -encoding UTF-8 -source 8 -target 8 -Xlint:-options -bootclasspath $bootCp -d "$build\classes" @sources }
Invoke-Step 'jar classes' { & "$jdk\bin\jar.exe" cf "$build\classes.jar" -C "$build\classes" . }
Invoke-Step 'd8' { & "$bt\d8.bat" --release --min-api 24 --lib $androidJar --output "$build\dex" "$build\classes.jar" }

# 4. add classes.dex, align, sign
Push-Location "$build\dex"
try { Invoke-Step 'add dex' { & "$bt\aapt.exe" add "$build\unaligned.apk" classes.dex | Out-Null } } finally { Pop-Location }
# aapt2 on Windows writes asset paths with "\" - Android needs "/"
New-Item -ItemType Directory -Force "$build\tools" | Out-Null
Invoke-Step 'compile path fixer' { & "$jdk\bin\javac.exe" -d "$build\tools" "$proj\dev\FixApkPaths.java" }
Invoke-Step 'fix asset paths' { & "$jdk\bin\java.exe" -cp "$build\tools" FixApkPaths "$build\unaligned.apk" "$build\fixed.apk" }
Invoke-Step 'zipalign' { & "$bt\zipalign.exe" -p -f 4 "$build\fixed.apk" "$build\aligned.apk" }

$ks = "$proj\kantahan.keystore"
$pwFile = "$proj\keystore-password.txt"
if (-not (Test-Path $ks)) {
  # one signing key for all future versions (Android only installs updates signed with the same key)
  $pw = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
  Set-Content -Path $pwFile -Value $pw -NoNewline -Encoding ascii
  Invoke-Step 'keytool' { & "$jdk\bin\keytool.exe" -genkeypair -keystore $ks -alias kantahan -keyalg RSA -keysize 2048 -validity 10000 -dname 'CN=Kantahan Home Karaoke' -storepass $pw -keypass $pw | Out-Null }
}
$pw = Get-Content $pwFile -Raw
$out = Join-Path $web 'Kantahan.apk'
Invoke-Step 'apksigner sign' { & "$bt\apksigner.bat" sign --ks $ks --ks-key-alias kantahan --ks-pass "pass:$pw" --key-pass "pass:$pw" --out $out "$build\aligned.apk" }
Invoke-Step 'apksigner verify' { $v = & "$bt\apksigner.bat" verify --verbose $out; $v | Select-Object -First 4 | Write-Host }
# version file the Kantahan server announces at /api/app/version (installed apps compare versionCode)
$hash = (Get-FileHash $out -Algorithm SHA256).Hash.ToLower()
@{ app = 'kantahan'; versionCode = $versionCode; versionName = $VersionName; size = (Get-Item $out).Length; sha256 = $hash; builtAt = (Get-Date).ToString('s') } |
  ConvertTo-Json | Set-Content -Path "$out.json" -Encoding ascii
"{0}  ({1:N1} MB, version {2} / {3})" -f $out, ((Get-Item $out).Length / 1MB), $VersionName, $versionCode
