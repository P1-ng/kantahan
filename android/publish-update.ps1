# Puts the current Kantahan.apk on GitHub as the newest release, so phones can update online
# (away from home, or when the PC is off). Run it after build-apk.ps1, only for an official release.
#   powershell -File publish-update.ps1
# Needs the GitHub CLI (gh) signed in to the account that owns the updates repo named in update-online.txt.
$ErrorActionPreference = 'Stop'
$proj = $PSScriptRoot
$web = Split-Path $proj -Parent
$online = (Get-Content "$proj\update-online.txt" -Raw).Trim()
if ($online -notmatch '^https://github\.com/([^/]+)/([^/]+)/releases/latest/download/?$') {
  throw "update-online.txt should look like https://github.com/<user>/<repo>/releases/latest/download/"
}
$owner = $Matches[1]; $repo = "$($Matches[1])/$($Matches[2])"

# the right GitHub account must be active (this PC may also be signed in to a work account)
$login = (gh api user --jq .login).Trim()
if ($login -ne $owner) { throw "gh is signed in as '$login', but the updates repo belongs to '$owner'. Run: gh auth switch --user $owner" }

$apk = Join-Path $web 'Kantahan.apk'
$info = Get-Content "$apk.json" -Raw | ConvertFrom-Json
$hash = (Get-FileHash $apk -Algorithm SHA256).Hash.ToLower()
if ($info.sha256 -ne $hash) { throw "Kantahan.apk.json doesn't match Kantahan.apk - rebuild with build-apk.ps1" }
if ($info.app -ne 'kantahan') { throw "Kantahan.apk.json has no app name - rebuild with build-apk.ps1" }
if ($info.versionName -match 'test') { throw "This is a test build ($($info.versionName)); only official builds go online" }

$tag = "v$($info.versionName)"
Write-Host "publishing $tag ($($info.versionCode)) to $repo"
gh release create $tag $apk "$apk.json" --repo $repo --title "Kantahan $($info.versionName)" --notes "Kantahan app $($info.versionName) (versionCode $($info.versionCode)). Phones update to this automatically." --latest
if ($LASTEXITCODE -ne 0) { throw "gh release create failed" }
# check what phones will see. GitHub's "latest" download can keep serving the previous APK for a few
# minutes after the version file already says the new one (phones then refuse the mismatched download
# and retry later), so wait until the latest APK itself matches this build.
$seen = Invoke-RestMethod "$($online.TrimEnd('/'))/Kantahan.apk.json"
Write-Host "online version file: $($seen.versionName) ($($seen.versionCode))"
$tmp = Join-Path $env:TEMP 'kantahan-latest-check.apk'
for ($i = 0; $i -lt 30; $i++) {
  Invoke-WebRequest "$($online.TrimEnd('/'))/Kantahan.apk" -OutFile $tmp -UseBasicParsing
  if ((Get-FileHash $tmp -Algorithm SHA256).Hash.ToLower() -eq $hash) { Write-Host "online APK matches this build - phones can update now"; break }
  if ($i -eq 0) { Write-Host "waiting for GitHub to serve the new APK at the latest address..." }
  Start-Sleep 20
}
if ($i -ge 30) { Write-Warning "GitHub still serves an older APK at the latest address after 10 minutes; phones will retry later" }
Remove-Item $tmp -ErrorAction SilentlyContinue
