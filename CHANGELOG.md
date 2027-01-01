# Kantahan patch notes

Newest first. Each official release (phone app + PC / home server) gets a section here;
`android/publish-update.ps1` copies that section into the GitHub releases.
Staged changes collect under **Unreleased** and become the next version's notes when it is released.

## Unreleased

## 1.29 — 2027-01-02

- **TV corner QR** shows for 10 seconds when a song starts and again with the score. No more popping up mid-song.
- **YouTube picks that won't play** switch to another version of the same song by the same singer. The
  picked video's title decides, helped by what it has in common with the words searched.
- **New songs:** Always by Atlantic Starr (#70084).

## 1.28 — 2026-12-28

- **Many more songs play.** YouTube was refusing music videos because Kantahan opened its TV screen by number
  (127.0.0.1). It now opens as "localhost", and those same videos play. The old "blocked" lists start fresh.
- **Songs start by themselves.** No more red YouTube play button. If a browser still blocks it, one tap starts the
  night, with steps to allow it for good.
- **Windows: the TV screen opens in Kantahan's own full-screen window**, where songs always start.
- **🔁 Ibang version:** don't like the video? Switch to the next best one without losing your turn.
- **Remembers what works:** the version you sang plays first next time, and the next song's video is checked early.
- **Song memory** can be cleared in the options (tap the logo). Favorites, queue and saved songs stay.
- **Patient on slow internet:** Kantahan waits longer, and carries on with the same song after a dropped connection.
- **No duet versions** with half the song already sung. Real duets stay.
- **Subtitles off**, and never more than 1080p on any screen.
- **Tidier player buttons:** centered, evenly spaced, and they fit small phones.
- **Windows installer:** roomier window, and you choose the folder.
- **Safer on your network:** only devices at home can connect, other websites can't send commands to Kantahan,
  and floods or broken requests can no longer stop it.
- **Updates are easier to get.** Windows checks once a day and can update itself with one click, after the song
  ends. Linux shows a notice in the options when there's a new version.
- More preferred and skipped channels.

## 1.27 — 2026-12-23

- **A much bigger songbook: 50,083 songs.** Every artist already in the list now has their full
  songbook, not just the big hits. Existing song numbers stay the same. Many deep album tracks have no
  karaoke video on YouTube; Kantahan then says so and moves on. Try those in 🎶 Jam.
- **Kantahan for Windows:** a normal installer (`Kantahan-Setup.exe`) and a portable version
  (`Kantahan-Portable.zip`). Nothing else to install. It sits in the system tray, with shortcuts to the
  TV screen, the phone address and your karaoke files.
- **Kantahan is now public** at [github.com/P1-ng/kantahan](https://github.com/P1-ng/kantahan), free for
  noncommercial use, with every download in one place. The phone app now gets its updates from there.
- **Safer downloads:** only the owner can publish a version, and each release lists checksums.
- **Fewer wrong matches:** a video that doesn't name the singer must match the title closely.
- The song list opens fast on phones and older TVs, even at this size.

## 1.26 — 2026-12-17

- **117 new songs in Kanta** (#10975–#11091), now 1,091 songs. Picked from 2026's most-sung karaoke
  lists (Singa US and Canada, KaraFun, Time Out) and Filipino videoke favorites (PEP.ph, Singa Tagalog,
  Timezone PH, Newport, Kubo). Examples: Sweet Caroline, Bohemian Rhapsody, Mr. Brightside, Golden,
  APT., Luha, Basang-Basa sa Ulan, Dadalhin, Kilometro, Bulong, Lifetime.
- **TV corner QR peeks instead of staying up:** it slides in from the right for 10 seconds when each
  song starts, hides for 1 minute, then shows for 10 seconds again, and so on. ＋ Kanta stays visible.
- **Fewer "can't play here" hiccups:** videos whose owners don't allow playback inside other apps are
  now spotted reliably, even when YouTube is slowing down requests, so they aren't picked first.

## 1.25 — 2026-12-08

- **Checks for updates the moment the app opens,** and every time you come back to it. No more
  10-minute wait between checks. (It still never installs in the middle of a song.)
- New priority channel: **Zoom Karaoke Official**.

## 1.24 — 2026-12-08

- **Smaller TV corner QR** (90% of the previous size), still under ＋ Kanta.
- **No jazz versions:** "Smooth Jazz Karaoke" and other jazz re-arrangements are skipped for Kanta and
  Jam, unless the song or singer itself is jazz.
- Blacklisted channel: Tolets Duets.

## 1.23 — 2026-12-07

- **Online updates:** the phone app now also updates from GitHub, so it works away from home and when
  the PC is off. Every download is checked against its fingerprint before installing.
- **Removing a song from the Pila shows on the TV,** e.g. "🗑 Ken tinanggal: Anak (idinagdag ni Maria)".
- Channel list: new priority channels (Soon Best Karaoke, All This Audiokey, KaraoKeysPH) and newly
  blacklisted ones (JBC Karaoke, Kopa Kopi Karaoke, CoversPH).

## 1.22 — 2026-12-03

- **Songs YouTube blocks on phones:** the app remembers videos refused on phones, searches wider for
  another karaoke upload, and shows a clear message if none plays ("i-play sa TV o PC").
- **Karaoke-only picks:** no tutorials, piano or guitar covers, or plain instrumentals; the title must
  say karaoke, videoke or sing-along. Also fixes the phone app picking videos "blind" when YouTube
  sent an unreadable page.
- **TV ＋ Kanta menu:** tapping outside it closes it, like ✕ Isara.

## Before 1.22 (December 1–3, 2026)

The first versions built the app itself:

- Song list (Kanta) with OPM classics to new OPM and English hits, by number, category and genre;
  YouTube search; your own song files; the Pila with who added each song and when.
- TV screen with banner, "susunod" ticker, score after each song, 🏁 finish with score, and a QR for
  phones; lyrics view on phones that follows the TV; ＋ Kanta while a song plays.
- 🎶 Jam (original recordings), ⭐ Favorites per singer, 🔥 Most Played, frozen search bar.
- About popup (developer Ping, version, video quality 480p–1080p, check for updates).
- Android app that runs its own server and updates itself from the PC.
- channels.txt: favorite karaoke channels searched first, blacklisted channels never used.
