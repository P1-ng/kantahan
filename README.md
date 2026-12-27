# 🎤 Kantahan: free home karaoke

**Turn any TV and a few phones into a videoke.** The TV is the stage, and every phone on your Wi-Fi is a songbook and remote. Scan the QR code, pick a song, sing.

Kantahan runs on your own Windows PC, Linux server or Android phone. No account, no ads of its own, no subscription. It was made for Filipino family gatherings, so it knows its OPM: 50,083 songs from classics and banda to bagong OPM, plus English hits across every genre.

## ⬇️ Download

| Your device | Download | How to install |
|---|---|---|
| **Windows** 10 / 11 (64-bit) | [**Kantahan-Setup.exe**](https://github.com/P1-ng/kantahan/releases/latest/download/Kantahan-Setup.exe) | Run it and click Install. No admin rights needed |
| **Windows**, no install | [Kantahan-Portable.zip](https://github.com/P1-ng/kantahan/releases/latest/download/Kantahan-Portable.zip) | Unzip anywhere (a USB stick works) and open `Kantahan.exe` |
| **Android** 7+ phone, tablet or TV box | [**Kantahan.apk**](https://github.com/P1-ng/kantahan/releases/latest/download/Kantahan.apk) | Open the file and allow the install |
| **Linux** server, NAS, Raspberry Pi | [**kantahan-linux.tar.gz**](https://github.com/P1-ng/kantahan/releases/latest/download/kantahan-linux.tar.gz) | [Docker or Node.js, below](#linux) |

You need it on **one** device only. Everyone else just opens a web page. [What's new](CHANGELOG.md) · [All releases](https://github.com/P1-ng/kantahan/releases)

> **Only download Kantahan from this page.** Copies from other sites or chat groups may have been changed. See [Is my copy genuine?](SECURITY.md)

## What it does

- **Songbook of 50,083 numbered songs.** Search by title, singer or number, or browse by category and genre. You can also search all of YouTube and save what you find.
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
