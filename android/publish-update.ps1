# Publishes an official release on GitHub, so phones can update online (away from home, or when the PC is
# off) and anyone can download Kantahan. Run it from the live folder, after committing and pushing, and after:
#   .\android\build-apk.ps1, .\windows\build-windows.ps1 -Version x.y, .\linux\build-linux.ps1
#
#   .\android\publish-update.ps1              publish the built downloads with their patch notes
#   .\android\publish-update.ps1 -NotesOnly   only refresh patch notes: every release's notes + CHANGELOG.md
#
# Main repo: the one in update-online.txt (the address built into the app).
# Mirror:    update-mirror.txt, "owner/repo" lines that get the same release. Kept for phones on 1.23-1.26,
#            which only look at kantahan-updates. Delete that file to stop mirroring.
# Patch notes come from CHANGELOG.md ("## <version>" sections); a version without notes is refused.
# Needs the GitHub CLI (gh) signed in to the account that owns the repos.
param([switch]$NotesOnly)
$ErrorActionPreference = 'Stop'
$proj = $PSScriptRoot
$web = Split-Path $proj -Parent
$online = (Get-Content "$proj\update-online.txt" -Raw).Trim()
if ($online -notmatch '^https://github\.com/([^/]+)/([^/]+)/releases/latest/download/?$') {
  throw "update-online.txt should look like https://github.com/<user>/<repo>/releases/latest/download/"
}
$owner = $Matches[1]; $mainRepo = "$($Matches[1])/$($Matches[2])"
$mirrorFile = Join-Path $proj 'update-mirror.txt'
$mirrors = @(if (Test-Path $mirrorFile) { Get-Content $mirrorFile | ForEach-Object { $_.Trim() } | Where-Object { $_ -and $_ -notmatch '^#' } })
foreach ($m in $mirrors) { if ($m -notmatch "^$([regex]::Escape($owner))/[\w.-]+$") { throw "update-mirror.txt: '$m' isn't one of $owner's repos" } }

# the right GitHub account must be active (this PC may also be signed in to a work account)
$login = (gh api user --jq .login).Trim()
if ($login -ne $owner) { throw "gh is signed in as '$login', but the release repo belongs to '$owner'. Run: gh auth switch --user $owner" }

# ---- patch notes (CHANGELOG.md, "## 1.26 - date" sections, newest first)
$changelog = Join-Path $web 'CHANGELOG.md'
function Get-Notes([string]$version) {
  $text = [IO.File]::ReadAllText($changelog, [Text.Encoding]::UTF8) -replace "`r`n", "`n"
  $m = [regex]::Match($text, "(?ms)^## $([regex]::Escape($version))(?:\s.*?)?\n(.*?)(?=^## |\z)")
  if (-not $m.Success -or -not $m.Groups[1].Value.Trim()) { return $null }
  return $m.Groups[1].Value.Trim()
}
function Write-NotesFile([string]$version, [string]$notes) {
  $f = Join-Path $env:TEMP "kantahan-notes-$version.md"
  $body = "$notes`n`n---`n**Downloads:** Android ``Kantahan.apk`` | Windows ``Kantahan-Setup.exe`` (installer) or ``Kantahan-Portable.zip`` | Linux ``kantahan-linux.tar.gz``. Checksums are in ``SHA256SUMS.txt``.`n`nPhones update to this automatically (online, or from the PC on home Wi-Fi). All patch notes: [CHANGELOG.md](https://github.com/$mainRepo/blob/main/CHANGELOG.md)"
  [IO.File]::WriteAllText($f, $body, (New-Object Text.UTF8Encoding $false))
  return $f
}
# keep CHANGELOG.md in a mirror repo the same as ours (the main repo gets it from git)
function Sync-Changelog([string]$repo) {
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
  foreach ($repo in @($mainRepo) + $mirrors) {
    foreach ($r in (gh release list --repo $repo --limit 100 --json tagName --jq '.[].tagName')) {
      $v = $r.Trim() -replace '^v', ''
      $n = Get-Notes $v
      if (-not $n) { Write-Warning "no '## $v' section in CHANGELOG.md - left $r as it is"; continue }
      gh release edit $r --repo $repo --notes-file (Write-NotesFile $v $n) | Out-Null
      if ($LASTEXITCODE -ne 0) { throw "could not update notes of $r in $repo" }
      Write-Host "notes updated: $repo $r"
    }
    if ($repo -ne $mainRepo) { Sync-Changelog $repo }
  }
  return
}

$apk = Join-Path $web 'Kantahan.apk'
$info = Get-Content "$apk.json" -Raw | ConvertFrom-Json
$notes = Get-Notes $info.versionName
if (-not $notes) { throw "CHANGELOG.md has no notes for $($info.versionName). Rename '## Unreleased' to '## $($info.versionName) - $(Get-Date -Format yyyy-MM-dd)', add a fresh empty '## Unreleased' above it, run node tools\versions-table.js, then run this again." }
$hash = (Get-FileHash $apk -Algorithm SHA256).Hash.ToLower()
if ($info.sha256 -ne $hash) { throw "Kantahan.apk.json doesn't match Kantahan.apk - rebuild with build-apk.ps1" }
if ($info.app -ne 'kantahan') { throw "Kantahan.apk.json has no app name - rebuild with build-apk.ps1" }
node "$web\tools\versions-table.js" --check
if ($LASTEXITCODE -ne 0) { throw 'update the Versions table in README.md, then commit and push' }
if ($info.versionName -match 'test') { throw "This is a test build ($($info.versionName)); only official builds go online" }


# the other downloads must exist and be built from this same version
$dist = Join-Path $web 'dist'
$win = @('Kantahan-Setup.exe', 'Kantahan-Portable.zip') | ForEach-Object { Join-Path $dist $_ }
$linux = Join-Path $dist 'kantahan-linux.tar.gz'
foreach ($f in $win + $linux) {
  if (-not (Test-Path $f)) { throw "$f is missing - run windows\build-windows.ps1 and linux\build-linux.ps1" }
  if ((Get-Item $f).LastWriteTime -lt (Get-Item $apk).LastWriteTime) { throw "$f is older than Kantahan.apk - rebuild it" }
}
$sv = (Get-Item $win[0]).VersionInfo.FileVersion
if ($sv -notlike "$($info.versionName).*") { throw "Kantahan-Setup.exe is version $sv, not $($info.versionName) - rebuild it" }
$files = @($apk, "$apk.json") + $win + $linux
$sums = Join-Path $dist 'SHA256SUMS.txt'
[IO.File]::WriteAllText($sums, (($files | ForEach-Object { "$((Get-FileHash $_ -Algorithm SHA256).Hash.ToLower())  $(Split-Path $_ -Leaf)" }) -join "`n") + "`n")
$files += $sums

# the release must match the public source
$dirty = git -C $web status --porcelain; if ($dirty) { throw "uncommitted changes in $web - commit and push first" }
git -C $web fetch -q origin; if ($LASTEXITCODE -ne 0) { throw 'git fetch failed' }
$head = (git -C $web rev-parse HEAD).Trim()
if ($head -ne (git -C $web rev-parse origin/main).Trim()) { throw 'the source is not pushed to origin/main yet' }

$tag = "v$($info.versionName)"
foreach ($repo in @($mainRepo) + $mirrors) {
  Write-Host "publishing $tag ($($info.versionCode)) to $repo"
  $target = if ($repo -eq $mainRepo) { $head } else { 'main' }
  if ($repo -ne $mainRepo) { Sync-Changelog $repo }
  gh release create $tag @files --repo $repo --target $target --title "Kantahan $($info.versionName)" --notes-file (Write-NotesFile $info.versionName $notes) --latest
  if ($LASTEXITCODE -ne 0) { throw "gh release create failed for $repo" }
}
# check what phones will see. GitHub's "latest" download can keep serving the previous APK for a few
# minutes after the version file already says the new one (phones then refuse the mismatched download
# and retry later), so wait until the latest APK itself matches this build.
$tmp = Join-Path $env:TEMP 'kantahan-latest-check.apk'
foreach ($repo in @($mainRepo) + $mirrors) {
  $base = "https://github.com/$repo/releases/latest/download"
  $seen = Invoke-RestMethod "$base/Kantahan.apk.json"
  Write-Host "$repo version file: $($seen.versionName) ($($seen.versionCode))"
  for ($i = 0; $i -lt 30; $i++) {
    Invoke-WebRequest "$base/Kantahan.apk" -OutFile $tmp -UseBasicParsing
    if ((Get-FileHash $tmp -Algorithm SHA256).Hash.ToLower() -eq $hash) { Write-Host "$repo APK matches this build - phones can update now"; break }
    if ($i -eq 0) { Write-Host 'waiting for GitHub to serve the new APK at the latest address...' }
    Start-Sleep 20
  }
  if ($i -ge 30) { Write-Warning "$repo still serves an older APK at the latest address after 10 minutes; phones will retry later" }
}
Remove-Item $tmp -ErrorAction SilentlyContinue
