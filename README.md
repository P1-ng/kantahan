# 🎤 Kantahan: free home karaoke

**Turn any TV and a few phones into a videoke.** The TV is the stage, and every phone on your Wi-Fi is a songbook and remote. Scan the QR code, pick a song, sing.

Kantahan runs on your own Windows PC, Linux server or Android phone. No account, no ads of its own, no subscription. It was made for Filipino family gatherings, so it knows its OPM: 50,084 songs from classics and banda to bagong OPM, plus English hits across every genre.

## ⬇️ Download

| Your device | Download | How to install |
|---|---|---|
| **Windows** 10 / 11 (64-bit) | [**Kantahan-Setup.exe**](https://github.com/P1-ng/kantahan/releases/latest/download/Kantahan-Setup.exe) | Run it and click Install. No admin rights needed |
| **Windows**, no install | [Kantahan-Portable.zip](https://github.com/P1-ng/kantahan/releases/latest/download/Kantahan-Portable.zip) | Unzip anywhere (a USB stick works) and open `Kantahan.exe` |
| **Android** 7+ phone, tablet or TV box | [**Kantahan.apk**](https://github.com/P1-ng/kantahan/releases/latest/download/Kantahan.apk) | Open the file and allow the install |
| **Linux** server, NAS, Raspberry Pi | [**kantahan-linux.tar.gz**](https://github.com/P1-ng/kantahan/releases/latest/download/kantahan-linux.tar.gz) | [Docker or Node.js, below](#linux) |

You need it on **one** device only. Everyone else just opens a web page. [Versions and what's new](#versions) · [All releases](https://github.com/P1-ng/kantahan/releases)

> **Only download Kantahan from this page.** Copies from other sites or chat groups may have been changed. See [Is my copy genuine?](SECURITY.md)

## Versions

Each version, with what changed since the one before it. Click a version's changes to open them.

<!-- versions:start (made by tools/versions-table.js from CHANGELOG.md; don't edit by hand) -->

<table>
<tr><th align="left" width="150">Version</th><th align="left">What changed</th></tr>
<tr>
<td valign="top">

[**1.29**](https://github.com/P1-ng/kantahan/releases/tag/v1.29) · latest<br>2027-01-02<br><br>[Windows](https://github.com/P1-ng/kantahan/releases/download/v1.29/Kantahan-Setup.exe)<br>[Portable](https://github.com/P1-ng/kantahan/releases/download/v1.29/Kantahan-Portable.zip)<br>[Android](https://github.com/P1-ng/kantahan/releases/download/v1.29/Kantahan.apk)<br>[Linux](https://github.com/P1-ng/kantahan/releases/download/v1.29/kantahan-linux.tar.gz)

</td>
<td valign="top">

<details open>
<summary><b>3 changes since 1.28</b></summary>

- **TV corner QR** shows for 10 seconds when a song starts and again with the score. No more popping up mid-song.
- **YouTube picks that won't play** switch to another version of the same song by the same singer. The
  picked video's title decides, helped by what it has in common with the words searched.
- **New songs:** Always by Atlantic Starr (#70084).

</details>

</td>
</tr>
<tr>
<td valign="top">

[**1.28**](https://github.com/P1-ng/kantahan/releases/tag/v1.28)<br>2026-12-28<br><br>[Windows](https://github.com/P1-ng/kantahan/releases/download/v1.28/Kantahan-Setup.exe)<br>[Portable](https://github.com/P1-ng/kantahan/releases/download/v1.28/Kantahan-Portable.zip)<br>[Android](https://github.com/P1-ng/kantahan/releases/download/v1.28/Kantahan.apk)<br>[Linux](https://github.com/P1-ng/kantahan/releases/download/v1.28/kantahan-linux.tar.gz)

</td>
<td valign="top">

<details>
<summary><b>14 changes since 1.27</b></summary>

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

</details>

</td>
</tr>
<tr>
<td valign="top">

[**1.27**](https://github.com/P1-ng/kantahan/releases/tag/v1.27)<br>2026-12-23<br><br>[Windows](https://github.com/P1-ng/kantahan/releases/download/v1.27/Kantahan-Setup.exe)<br>[Portable](https://github.com/P1-ng/kantahan/releases/download/v1.27/Kantahan-Portable.zip)<br>[Android](https://github.com/P1-ng/kantahan/releases/download/v1.27/Kantahan.apk)<br>[Linux](https://github.com/P1-ng/kantahan/releases/download/v1.27/kantahan-linux.tar.gz)

</td>
<td valign="top">

<details>
<summary><b>6 changes since 1.26</b></summary>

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

</details>

</td>
</tr>
<tr>
<td valign="top">

**1.26**<br>2026-12-17<br><br>[Android](https://github.com/P1-ng/kantahan-updates/releases/download/v1.26/Kantahan.apk)

</td>
<td valign="top">

<details>
<summary><b>3 changes since 1.25</b></summary>

- **117 new songs in Kanta** (#10975–#11091), now 1,091 songs. Picked from 2026's most-sung karaoke
  lists (Singa US and Canada, KaraFun, Time Out) and Filipino videoke favorites (PEP.ph, Singa Tagalog,
  Timezone PH, Newport, Kubo). Examples: Sweet Caroline, Bohemian Rhapsody, Mr. Brightside, Golden,
  APT., Luha, Basang-Basa sa Ulan, Dadalhin, Kilometro, Bulong, Lifetime.
- **TV corner QR peeks instead of staying up:** it slides in from the right for 10 seconds when each
  song starts, hides for 1 minute, then shows for 10 seconds again, and so on. ＋ Kanta stays visible.
- **Fewer "can't play here" hiccups:** videos whose owners don't allow playback inside other apps are
  now spotted reliably, even when YouTube is slowing down requests, so they aren't picked first.

</details>

</td>
</tr>
<tr>
<td valign="top">

**1.25**<br>2026-12-08<br><br>[Android](https://github.com/P1-ng/kantahan-updates/releases/download/v1.25/Kantahan.apk)

</td>
<td valign="top">

<details>
<summary><b>2 changes since 1.24</b></summary>

- **Checks for updates the moment the app opens,** and every time you come back to it. No more
  10-minute wait between checks. (It still never installs in the middle of a song.)
- New priority channel: **Zoom Karaoke Official**.

</details>

</td>
</tr>
<tr>
<td valign="top">

**1.24**<br>2026-12-08<br><br>[Android](https://github.com/P1-ng/kantahan-updates/releases/download/v1.24/Kantahan.apk)

</td>
<td valign="top">

<details>
<summary><b>3 changes since 1.23</b></summary>

- **Smaller TV corner QR** (90% of the previous size), still under ＋ Kanta.
- **No jazz versions:** "Smooth Jazz Karaoke" and other jazz re-arrangements are skipped for Kanta and
  Jam, unless the song or singer itself is jazz.
- Blacklisted channel: Tolets Duets.

</details>

</td>
</tr>
<tr>
<td valign="top">

**1.23**<br>2026-12-07<br><br>[Android](https://github.com/P1-ng/kantahan-updates/releases/download/v1.23/Kantahan.apk)

</td>
<td valign="top">

<details>
<summary><b>3 changes since 1.22</b></summary>

- **Online updates:** the phone app now also updates from GitHub, so it works away from home and when
  the PC is off. Every download is checked against its fingerprint before installing.
- **Removing a song from the Pila shows on the TV,** e.g. "🗑 Ken tinanggal: Anak (idinagdag ni Maria)".
- Channel list: new priority channels (Soon Best Karaoke, All This Audiokey, KaraoKeysPH) and newly
  blacklisted ones (JBC Karaoke, Kopa Kopi Karaoke, CoversPH).

</details>

</td>
</tr>
<tr>
<td valign="top">

**1.22**<br>2026-12-03

</td>
<td valign="top">

<details>
<summary><b>3 changes</b></summary>

- **Songs YouTube blocks on phones:** the app remembers videos refused on phones, searches wider for
  another karaoke upload, and shows a clear message if none plays ("i-play sa TV o PC").
- **Karaoke-only picks:** no tutorials, piano or guitar covers, or plain instrumentals; the title must
  say karaoke, videoke or sing-along. Also fixes the phone app picking videos "blind" when YouTube
  sent an unreadable page.
- **TV ＋ Kanta menu:** tapping outside it closes it, like ✕ Isara.

</details>

</td>
</tr>
</table>

<!-- versions:end -->

Older versions are kept for reference; the latest is the safest choice. Android won't install an older version over a newer one, and uninstalling first erases the app's saved data. [Notes from before 1.22](CHANGELOG.md#before-122-december-13-2026)

## What it does

- **Songbook of 50,084 numbered songs.** Search by title, singer or number, or browse by category and genre. You can also search all of YouTube and save what you find.
- **Finds the karaoke version for you.** It looks in good karaoke channels first and skips tutorials, covers and videos that can't be played.
- **TV stage** with the singer's name, who's next, a videoke-style score, and a QR code for joining.
- **Lyrics on your phone**, in sync with the TV.
- **🎶 Jam** plays the original recording instead of the karaoke version.
- **⭐ Favorites** for each singer, **🔥 Most Played**, and a shared queue (Pila) that anyone can add to.
- **Your own karaoke files** (mp4, webm, mp3) play too, even without internet.

## How to use it

1. Open Kantahan on the PC, phone or server.
2. On the TV, open the address it shows, ending in `/tv`. A PC connected by HDMI works, and so does a smart TV's web browser. Press OK once to start.
3. On the phones, connect to the **same Wi-Fi** and scan the QR code on the TV.
4. Type your name, tap **＋** on a song, and sing.

No TV? Tap **🎬 Lyrics** on a phone or laptop, and that screen plays the song with sound.

<details>
<summary><b>More tips</b></summary>

- **＋** adds a song to the end of the queue. **⏭** plays it next.
- Every song has a number, like a videoke machine. Type it on the TV remote and press OK.
- **🏁** ends the song now and still shows the score. The score is random and just for fun.
- On phones, use Chrome's ⋮ → *Add to Home screen* for an app icon.
- **💾 I-save** on a YouTube result adds it to your own numbered list (20001 and up).
- To change which karaoke channels are preferred or never used, edit `channels.txt`.
</details>

## Windows

The first time, Windows asks whether **Node.js** may use the network. Allow it on **Private networks**, or phones can't join. Node.js is included; you don't install it yourself.

Kantahan stays in the system tray, near the clock. Right-click it for the TV screen, the phone address, your karaoke files folder, updates, and exit. It checks for a new version once a day and can install it for you after the song ends. On Linux, the options popup (tap the logo) tells you when there is one; `KANTAHAN_UPDATES=off` turns the check off.

Windows may show "Windows protected your PC", because the app isn't signed with a paid certificate. Choose **More info → Run anyway** if you downloaded it from this page.

<details>
<summary><b>Phones can't connect?</b></summary>

Check that the PC and phones are on the same Wi-Fi and that the network is set to **Private** in Windows. If you clicked Cancel on the network question, Windows saved a block. Undo it in an **administrator** PowerShell:

```powershell
Get-NetFirewallRule -DisplayName "Node.js JavaScript Runtime" | Where-Object Action -eq Block | Set-NetFirewallRule -Action Allow
```
</details>

## Android

The phone runs the whole karaoke by itself, with no PC. Others join the address shown in the notification, on the same Wi-Fi or on the phone's hotspot. Tap **📺 TV** to use the phone as the stage. On an Android TV box it opens the stage directly.

The app checks this page for new versions each time it opens, and Android asks before installing one.

Some songs don't play on phones because their owners only allow them on computers. Kantahan looks for another version, and tells you if there is none.

## Linux

```bash
curl -LO https://github.com/P1-ng/kantahan/releases/latest/download/kantahan-linux.tar.gz
tar -xzf kantahan-linux.tar.gz && cd kantahan
```

- **Docker:** `docker compose up -d --build`
- **Node.js 18 or newer:** `sudo sh install-service.sh` starts it on every boot, or `sh start.sh` to just try it.

Then open `http://<server-ip>:8080`, and `http://<server-ip>:8080/tv` on the TV.

<details>
<summary><b>Settings (environment variables)</b></summary>

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8080` | Web port |
| `HOST` | `0.0.0.0` | Address to listen on (`127.0.0.1` = this computer only) |
| `MEDIA_DIR` | `./media` | Your own karaoke files, named `Artist - Title.mp4` |
| `DATA_DIR` | `./data` | Queue, favorites, play counts and saved songs |
| `PUBLIC_URL` | automatic | Address shown in the QR code, if the automatic one is wrong |
| `YOUTUBE_API_KEY` | none | Use the official YouTube API for searches |
</details>

## Good to know

- **Songs come from YouTube**, so you need internet, and YouTube may show its own ads. Kantahan includes no music, lyrics or videos.
- **Not every song has a karaoke version.** The popular ones nearly always do. The songbook also lists whole albums, and many of those deeper tracks have none on YouTube. Kantahan then says so and moves to the next song; try it in 🎶 Jam instead.
- **Home networks only.** There is no login, so don't open its port to the internet.

## Building from source

The server and web pages are plain JavaScript with no packages to install: `node server.js`.

| | |
|---|---|
| Android | `android\build-apk.ps1` (JDK 17 and the Android SDK) |
| Windows | `windows\build-windows.ps1 -Version 1.0` (only needs Windows and Node.js) |
| Linux | `linux\build-linux.ps1` |

Bug reports and ideas are welcome in [Issues](https://github.com/P1-ng/kantahan/issues). Only the owner can publish releases.

## License

Copyright © 2026 Ping. Kantahan is a nonprofit project, free for any **noncommercial** use under the [PolyForm Noncommercial License 1.0.0](LICENSE.md). You may use, change and share it, but not sell it or use it to make money. Bundled software is listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

Kantahan isn't affiliated with YouTube, Google or any artist. Songs, videos and names belong to their owners.
