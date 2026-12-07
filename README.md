# 🎤 Kantahan — Home Karaoke

A videoke you host at home. The **TV is the stage**, and every **phone or PC on your Wi-Fi is a remote** for picking songs. It includes a built-in list of 974 OPM and English songs, from classics to new hits, across all genres. You can also search YouTube for any other song, or play your own karaoke files.

- No install step besides Node.js. There are no npm packages.
- Runs on any home server: a Windows PC, a Linux box, a Raspberry Pi, a NAS with Docker.
- Works in any modern browser: Android phones, Windows PCs, and smart-TV browsers (Samsung, LG, Android TV / Google TV).

## Start it

### Windows (PC as the server)
1. Install Node.js LTS from https://nodejs.org.
2. Double-click `start-windows.bat`.
3. The first time, Windows asks whether to allow Node.js on networks. Allow it on **Private networks**.

If phones can't connect, run this once in an **admin** PowerShell:

```powershell
New-NetFirewallRule -DisplayName "Kantahan Karaoke" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow -Profile Private
```

If you clicked "Cancel" on that first Windows prompt, Windows saved **Block** rules for Node.js, and block rules win over allow rules. Switch them to Allow (admin PowerShell):

```powershell
Get-NetFirewallRule -DisplayName "Node.js JavaScript Runtime" | Where-Object Action -eq Block | Set-NetFirewallRule -Action Allow
```

### Linux home server
Copy `kantahan-linux.tar.gz` to the server, then:

```bash
tar -xzf kantahan-linux.tar.gz
cd kantahan
```

Then pick one:

- **Docker** (easiest, works with any Node version on the host): `docker compose up -d --build`. It restarts on boot by itself.
- **Node.js 18+ installed:** `sudo sh install-service.sh` sets it up as a service that starts on every boot. It also opens the port in `ufw` if that firewall is on. To try it once without installing, run `sh start.sh`.

Check your Node version with `node -v`. Ubuntu 22.04's built-in Node is too old; use Docker there or install Node 20 from nodejs.org.

### Any machine with Node.js 18+
```bash
node server.js
```

The console prints the address, for example `http://192.168.1.50:8080`.

### Android phone or Android TV box as the server (no PC needed)
Install `Kantahan.apk` (see below). Open **Kantahan**. The phone runs the whole karaoke itself and shows the song picker, and a notification shows the address the others should open (e.g. `http://192.168.1.23:8080`).

- Other phones, laptops and the TV join that address on the **same Wi-Fi**, or connect to the phone's **hotspot**. The TV page is `/tv`.
- To use the phone itself as the stage, tap **📺 TV** in the app (it goes landscape, fullscreen). On an Android TV / Google TV box, the app opens the stage directly.
- It keeps running in the background while the notification shows. Tap **Stop** in the notification to turn it off.
- YouTube still needs internet (Wi-Fi or mobile data). Your own karaoke files go in `Android/data/app.kantahan/files/media` on the phone (copy them over USB from a PC).
- Songs saved with 💾 and the queue are stored on that phone, separate from the PC server.

**Installing the APK:** copy `Kantahan.apk` to the phone and tap it. Android asks once to allow installing from that app (Files / Chrome / Messenger); allow it, then **Install**. Play Protect may warn that the app is unknown; choose **Install anyway**. To update later, install the new APK over the old one. It must be signed with the same key (`android/kantahan.keystore`), so keep that file and `android/keystore-password.txt` safe and private.

**Rebuilding the APK** after changing the pages or song list: `powershell -File android\build-apk.ps1` (needs the JDK + Android SDK in `E:\AndroidTools`).

**Automatic updates (v1.2+):** every build raises the version number and puts `Kantahan.apk` + `Kantahan.apk.json` next to `server.js`. Any Kantahan server (PC or Linux) that has those two files offers the update at `/api/app/version`. When the app opens on a phone, it checks the server's address from build time; if that changed, it searches the Wi-Fi. If there's a newer version, it downloads it and Android asks **Update?** (one tap; Android doesn't allow silent updates). The first time, Android asks you to allow Kantahan to install apps. If someone is singing, it waits until the next time the app is opened. To point the apps at a different server, build with `-UpdateUrl http://<server-ip>:8080`.

## Use it

| Device | Open | What it does |
|---|---|---|
| Smart TV / TV box / PC on the TV | `http://<server-ip>:8080/tv` | The stage: plays the songs and shows a QR code, the singer's name, who's next, and the score |
| Phones, tablets, laptops | `http://<server-ip>:8080` (or scan the QR on the TV) | Pick songs, reorder the queue, pause, skip, change the volume |

- On the TV, press **OK** (or click) once to start. Browsers block sound until you do. Tap the screen (or press **F**) for the **⛶ Fullscreen** button.
- **🎬 Lyrics** (bottom bar of the remote) opens the karaoke video full-screen on that phone or PC. It's muted and stays in sync with the TV, so the singer can read the lyrics up close. If no TV screen is open, the Lyrics screen plays the song with sound, so one laptop or phone can do everything.
- **Song numbers:** every song in the list has a number, like a videoke machine (10001…). Type it with the TV remote's number keys and press OK to queue it.
- **＋** adds the song to the end of the queue. **⏭** makes it play next.
- **Score:** after each song a videoke-style score appears. It's for fun and random; it doesn't listen to your singing. You can turn it off in the queue panel.
- **Phones:** in Chrome, use ⋮ → *Add to Home screen* to get an app icon.
- **Android TV / Google TV:** use a browser app such as TV Bro or Chrome. On Samsung or LG, use the built-in Internet / Web Browser app and bookmark the `/tv` page.

## Where songs come from

1. **Built-in list** (`catalog/songs.json`): 974 numbered songs, OPM (classics, banda, 2000s–2010s, bagong OPM, Pasko) and English (classics, 2000s–2010s, new hits, Christmas), each tagged with a genre (ballad, pop, rock, R&B, dance, rap, country, reggae, folk, standards, novelty). Filter by OPM/English, category, and genre in the remote. When a song is queued, the server searches YouTube for a karaoke version and plays it on the TV. If a video can't be embedded, it tries the next result.
2. **YouTube tab:** search for any song. "Karaoke versions lang" adds the word *karaoke* to your search.
3. **Files tab:** put your own `.mp4` / `.webm` / `.mp3` karaoke files in the `media` folder, named `Artist - Title.mp4`. These play even without internet.

### Save YouTube finds to the numbered list
In the **YouTube** tab, tap **💾 I-save** on a result. Check the title and artist (filled in from the YouTube title; ⇄ swaps them), pick OPM/English, genre and category, and save. The song gets the next number from 20001, is pinned to that exact video, and appears in every phone's **Kanta** list right away (and works with TV-remote number entry). Saving the same video twice just shows its existing number.

### Add your own songs to the numbered list by hand
Copy `data/custom-songs.example.json` to `data/custom-songs.json` and add entries. They get numbers 20001+ under the **Custom** category, and the server reloads the file on save. To pin a song to a specific YouTube video, add `"yt": "<11-char video id>"`.

### More reliable YouTube search (optional)
By default the server reads YouTube's normal search page. If YouTube changes that page and search stops working, get a free **YouTube Data API key** from Google Cloud and start the server with it:

```powershell
$env:YOUTUBE_API_KEY = "your-key"; node server.js
```

## Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8080` | Web port |
| `MEDIA_DIR` | `./media` | Folder for your own karaoke files |
| `DATA_DIR` | `./data` | Saved queue, history, YouTube match cache, custom songs |
| `PUBLIC_URL` | auto | Address shown on the TV QR code, if auto-detect picks the wrong network card |
| `YOUTUBE_API_KEY` | none | Use the official YouTube API for search |

## Notes
- No lyrics or music are bundled. Videos stream from YouTube, which needs internet, or come from your own files.
- There's no login. Anyone on your Wi-Fi can queue songs. Don't expose this port to the internet.
- The queue survives restarts (`data/state.json`).
