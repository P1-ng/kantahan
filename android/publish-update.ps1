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
# check what phones will see
$seen = Invoke-RestMethod "$($online.TrimEnd('/'))/Kantahan.apk.json"
Write-Host "online now offers: $($seen.versionName) ($($seen.versionCode))"
