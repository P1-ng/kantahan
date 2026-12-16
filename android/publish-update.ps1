# Puts the current Kantahan.apk on GitHub as the newest release, so phones can update online
# (away from home, or when the PC is off). Run it after build-apk.ps1, only for an official release.
#   powershell -File publish-update.ps1              publish the built APK with its patch notes
#   powershell -File publish-update.ps1 -NotesOnly   only refresh patch notes: every release's notes + CHANGELOG.md
# Patch notes come from CHANGELOG.md ("## <version>" sections); a version without notes is refused.
# Needs the GitHub CLI (gh) signed in to the account that owns the updates repo named in update-online.txt.
param([switch]$NotesOnly)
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

# ---- patch notes (CHANGELOG.md, "## 1.26 — date" sections, newest first)
$changelog = Join-Path $web 'CHANGELOG.md'
function Get-Notes([string]$version) {
  $text = [IO.File]::ReadAllText($changelog, [Text.Encoding]::UTF8) -replace "`r`n", "`n"
  $m = [regex]::Match($text, "(?ms)^## $([regex]::Escape($version))(?:\s.*?)?\n(.*?)(?=^## |\z)")
  if (-not $m.Success -or -not $m.Groups[1].Value.Trim()) { return $null }
  return $m.Groups[1].Value.Trim()
}
function Write-NotesFile([string]$version, [string]$notes) {
  $f = Join-Path $env:TEMP "kantahan-notes-$version.md"
  $body = "$notes`n`n---`nPhones update to this automatically (online, or from the PC on home Wi-Fi). All patch notes: [CHANGELOG.md](https://github.com/$repo/blob/main/CHANGELOG.md)"
  [IO.File]::WriteAllText($f, $body, (New-Object Text.UTF8Encoding $false))
  return $f
}
# keep CHANGELOG.md in the public updates repo the same as ours
function Sync-Changelog {
  $b64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($changelog))
  # the current file's id, if it exists yet ("Not Found" on the very first sync is expected)
  $sha = $null
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { $sha = gh api "repos/$repo/contents/CHANGELOG.md" --jq .sha 2>$null; if ($LASTEXITCODE -ne 0) { $sha = $null } } catch { $sha = $null }
  $ErrorActionPreference = $prev
  $ghArgs = @('api', '-X', 'PUT', "repos/$repo/contents/CHANGELOG.md", '-f', 'message=Update patch notes', '-f', "content=$b64", '--jq', '.commit.sha')
  if ($sha) { $ghArgs += @('-f', "sha=$("$sha".Trim())") }
  $c = gh @ghArgs
  if ($LASTEXITCODE -ne 0) { throw "could not update CHANGELOG.md in $repo" }
  Write-Host "CHANGELOG.md updated in $repo ($c)"
}

if ($NotesOnly) {
  foreach ($r in (gh release list --repo $repo --limit 100 --json tagName --jq '.[].tagName')) {
    $v = $r.Trim() -replace '^v', ''
    $n = Get-Notes $v
    if (-not $n) { Write-Warning "no '## $v' section in CHANGELOG.md - left $r as it is"; continue }
    gh release edit $r --repo $repo --notes-file (Write-NotesFile $v $n) | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "could not update notes of $r" }
    Write-Host "notes updated: $r"
  }
  Sync-Changelog
  return
}

$apk = Join-Path $web 'Kantahan.apk'
$info = Get-Content "$apk.json" -Raw | ConvertFrom-Json
$notes = Get-Notes $info.versionName
if (-not $notes) { throw "CHANGELOG.md has no notes for $($info.versionName). Rename '## Unreleased' to '## $($info.versionName) - $(Get-Date -Format yyyy-MM-dd)', add a fresh empty '## Unreleased' above it, then run this again." }
$hash = (Get-FileHash $apk -Algorithm SHA256).Hash.ToLower()
if ($info.sha256 -ne $hash) { throw "Kantahan.apk.json doesn't match Kantahan.apk - rebuild with build-apk.ps1" }
if ($info.app -ne 'kantahan') { throw "Kantahan.apk.json has no app name - rebuild with build-apk.ps1" }
if ($info.versionName -match 'test') { throw "This is a test build ($($info.versionName)); only official builds go online" }

$tag = "v$($info.versionName)"
Write-Host "publishing $tag ($($info.versionCode)) to $repo"
gh release create $tag $apk "$apk.json" --repo $repo --title "Kantahan $($info.versionName)" --notes-file (Write-NotesFile $info.versionName $notes) --latest
if ($LASTEXITCODE -ne 0) { throw "gh release create failed" }
Sync-Changelog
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
