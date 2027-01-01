'use strict';
/*
 * Kantahan — self-hosted home karaoke (videoke) server.
 * Zero dependencies: needs only Node.js 18+.
 *
 *   node server.js
 *
 * Env vars (all optional):
 *   PORT              default 8080
 *   HOST              address to listen on, default 0.0.0.0 (127.0.0.1 = this computer only)
 *   MEDIA_DIR         folder of your own karaoke files (mp4/webm/mp3), default ./media
 *   DATA_DIR          where the queue and caches are saved, default ./data
 *   YOUTUBE_API_KEY   use the official YouTube Data API for search instead of page scraping
 *   PUBLIC_URL        the address phones should use (e.g. http://192.168.1.50:8080) if auto-detect is wrong
 */
const http = require('http');
const fs = require('fs');
const zlib = require('zlib');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT || '8080', 10);
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const CATALOG_FILE = path.join(ROOT, 'catalog', 'songs.json');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const MEDIA_DIR = path.resolve(process.env.MEDIA_DIR || path.join(ROOT, 'media'));
const CUSTOM_CATALOG_FILE = path.join(DATA_DIR, 'custom-songs.json');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const YT_CACHE_FILE = path.join(DATA_DIR, 'yt-cache.json');
const APK_FILE = path.join(ROOT, 'Kantahan.apk');            // latest Android app build (android/build-apk.ps1)
const APK_INFO_FILE = path.join(ROOT, 'Kantahan.apk.json');  // its versionCode / versionName
const YT_KEY = process.env.YOUTUBE_API_KEY || '';
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(MEDIA_DIR, { recursive: true });

// ---------------------------------------------------------------- helpers
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}
function writeJsonSoon(file, getData, ms) {
  let t = null;
  return function () {
    clearTimeout(t);
    t = setTimeout(() => {
      try { fs.writeFileSync(file, JSON.stringify(getData(), null, 1)); } catch (e) { console.error('save failed', file, e.message); }
    }, ms || 400);
  };
}
function clean(s, max) {
  return String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max || 120);
}
function newId() { return crypto.randomBytes(6).toString('hex'); }
function normalize(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

// ---------------------------------------------------------------- catalog
let catalog = { categories: [], songs: [] };
let catalogByNo = new Map();
let catalogBody = null; // /api/catalog, ready to send: { plain, gzip } (thousands of songs, so built once)

// Song numbers: the built-in list is 10001-20000, then carries on at 30001, because 20001-30000 belongs to
// the songs people save themselves (custom-songs.json). Numbers never change once released.
function songNo(i) { return i < 10000 ? 10001 + i : 20001 + i; }

function loadCatalog() {
  const base = readJson(CATALOG_FILE, { categories: [], songs: [] });
  const custom = readJson(CUSTOM_CATALOG_FILE, { songs: [] });
  const cats = (base.categories || []).slice();
  const songs = [];
  (base.songs || []).forEach((s, i) => songs.push(Object.assign({}, s, { no: songNo(i) })));
  const customSongs = Array.isArray(custom) ? custom : (custom.songs || []);
  if (customSongs.length) {
    if (!cats.find(c => c.id === 'custom')) cats.push({ id: 'custom', name: '💾 Mga Idinagdag', lang: 'mix' });
    customSongs.slice(0, 10000).forEach((s, i) => songs.push(Object.assign({ cat: 'custom' }, s, { no: 20001 + i })));
  }
  catalog = { categories: cats, genres: base.genres || [], songs };
  catalogByNo = new Map(songs.map(s => [s.no, s]));
  catalogBody = null;
  console.log(`Catalog: ${songs.length} songs (${customSongs.length} custom)`);
}
loadCatalog();
let reloadTimer = null;
try {
  fs.watch(DATA_DIR, (ev, name) => {
    if (name && name.toString() === 'custom-songs.json') { clearTimeout(reloadTimer); reloadTimer = setTimeout(loadCatalog, 400); }
  });
} catch (e) { /* watching is optional */ }

// ---------------------------------------------------------------- local media
const MEDIA_EXT = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.wav': 'audio/wav' };
let localFiles = [];
let localById = new Map();
let localScannedAt = 0;

function scanLocal(force) {
  if (!force && Date.now() - localScannedAt < 60000) return;
  const out = [];
  (function walk(dir, depth) {
    if (depth > 6) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) { walk(full, depth + 1); continue; }
      const ext = path.extname(ent.name).toLowerCase();
      if (!MEDIA_EXT[ext]) continue;
      const rel = path.relative(MEDIA_DIR, full).split(path.sep).join('/');
      const id = Buffer.from(rel).toString('base64url');
      const base = path.basename(ent.name, ext).replace(/_/g, ' ');
      const dash = base.indexOf(' - ');
      const artist = dash > 0 ? base.slice(0, dash).trim() : '';
      const title = dash > 0 ? base.slice(dash + 3).trim() : base.trim();
      out.push({ id, rel, title, artist, kind: MEDIA_EXT[ext].split('/')[0], mime: MEDIA_EXT[ext] });
    }
  })(MEDIA_DIR, 0);
  out.sort((a, b) => (a.artist + a.title).localeCompare(b.artist + b.title));
  localFiles = out;
  localById = new Map(out.map(f => [f.id, f]));
  localScannedAt = Date.now();
}

// ---------------------------------------------------------------- YouTube search
const searchCache = new Map(); // q -> { at, results }
const ytCache = readJson(YT_CACHE_FILE, {}); // resolve query -> [videoIds]
const saveYtCache = writeJsonSoon(YT_CACHE_FILE, () => ytCache, 1500);
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

function decodeEntities(s) {
  return String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

async function ytSearchApi(q) {
  const url = 'https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoEmbeddable=true&maxResults=15&q=' +
    encodeURIComponent(q) + '&key=' + encodeURIComponent(YT_KEY);
  const res = await fetch(url);
  if (!res.ok) throw new Error('YouTube API ' + res.status);
  const data = await res.json();
  return (data.items || []).filter(it => it.id && it.id.videoId).map(it => ({
    videoId: it.id.videoId,
    title: decodeEntities(it.snippet.title),
    channel: decodeEntities(it.snippet.channelTitle),
    channelId: it.snippet.channelId || '',
    duration: '',
    thumb: `https://i.ytimg.com/vi/${it.id.videoId}/mqdefault.jpg`
  }));
}

async function ytPage(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30000), headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9', Cookie: 'CONSENT=YES+cb; SOCS=CAI' } }); // slow internet: up to 30 s
  if (!res.ok) throw new Error('YouTube ' + res.status);
  return res.text();
}
async function ytSearchScrape(q) {
  const html = await ytPage('https://www.youtube.com/results?search_query=' + encodeURIComponent(q) + '&sp=EgIQAQ%253D%253D');
  const out = parseVideos(html);
  if (!out.length) { // crude fallback if YouTube changed its page layout
    const seen = new Set();
    const re = /"videoId":"([\w-]{11})"/g;
    let mm;
    while ((mm = re.exec(html)) && out.length < 10) {
      if (seen.has(mm[1])) continue;
      seen.add(mm[1]);
      // rough: the real title is unknown (the search words stand in), so karaoke picks never trust these
      out.push({ videoId: mm[1], title: q, channel: '', duration: '', rough: true, thumb: `https://i.ytimg.com/vi/${mm[1]}/mqdefault.jpg` });
    }
  }
  return out;
}
// search inside one channel (its own search box); no crude fallback here, the titles must be real to be trusted
async function ytChannelSearch(ch, q) { // ch = "@handle" or "UC…" channel ID (from channels.txt)
  const key = 'ch:' + ch + ':' + normalize(q);
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.at < 6 * 3600 * 1000) return hit.results;
  const base = 'https://www.youtube.com/' + (ch[0] === '@' ? ch : 'channel/' + ch);
  const results = parseVideos(await ytPage(base + '/search?query=' + encodeURIComponent(q)));
  searchCache.set(key, { at: Date.now(), results });
  return results;
}
function parseVideos(html) {
  const m = html.match(/var ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/);
  const out = [];
  const seen = new Set();
  if (m) {
    let data = null;
    try { data = JSON.parse(m[1]); } catch (e) { data = null; }
    (function walk(o) {
      if (!o || typeof o !== 'object' || out.length >= 20) return;
      if (Array.isArray(o)) { for (const x of o) walk(x); return; }
      const vr = o.videoRenderer;
      if (vr && vr.videoId) {
        if (!seen.has(vr.videoId) && vr.lengthText) { // no lengthText = live stream
          seen.add(vr.videoId);
          const owner = (vr.ownerText && vr.ownerText.runs && vr.ownerText.runs[0]) || {};
          const browse = (owner.navigationEndpoint && owner.navigationEndpoint.browseEndpoint) || {};
          out.push({
            videoId: vr.videoId,
            title: ((vr.title && vr.title.runs) || []).map(r => r.text).join('') || (vr.title && vr.title.simpleText) || '',
            channel: owner.text || '',
            channelId: browse.browseId || '',
            channelHandle: channelKey(browse.canonicalBaseUrl || ''), // "@acousticlounge"
            duration: vr.lengthText.simpleText || '',
            thumb: `https://i.ytimg.com/vi/${vr.videoId}/mqdefault.jpg`
          });
        }
        return;
      }
      for (const k in o) walk(o[k]);
    })(data);
  }
  return out;
}

// ---------------------------------------------------------------- channels.txt
// [priority]  karaoke: search these channels first, top to bottom, before the rest of YouTube
// [blacklist] never used anywhere: YouTube tab results, karaoke picks, 🎶 Jam picks
// One channel per line: a link, @handle or UC… channel ID. Read once at startup.
const CHANNELS_FILE = path.join(ROOT, 'channels.txt');
function channelKey(s) { // any channel link / @handle / channel ID -> "@handle" (lowercase) or "UC…" ID; '' if none
  s = String(s || '').trim().replace(/[?#].*$/, '');
  let m = s.match(/(@[\w.\-]+)/);
  if (m) return m[1].toLowerCase();
  m = s.match(/\b(UC[\w-]{22})\b/);
  return m ? m[1] : '';
}
function loadChannels() {
  const out = { priority: [], blacklist: [] };
  let text;
  try { text = fs.readFileSync(CHANNELS_FILE, 'utf8'); }
  catch (e) { console.warn('channels.txt not found: no priority or blacklisted channels'); return out; }
  let section = null;
  for (let line of text.split(/\r?\n/)) {
    line = line.trim();
    if (!line || line[0] === '#') continue;
    const sec = line.match(/^\[\s*(\w+)\s*\]$/);
    if (sec) { section = sec[1].toLowerCase(); continue; }
    const k = channelKey(line);
    if (!k || !out[section]) { console.warn(`channels.txt: skipped "${line}"`); continue; }
    if (!out[section].includes(k)) out[section].push(k);
  }
  return out;
}
const CHANNELS = loadChannels();
console.log(`Channels: ${CHANNELS.priority.length} priority, ${CHANNELS.blacklist.length} blacklisted (channels.txt)`);
// a short fingerprint of the lists: earlier song picks are looked up again whenever the file changes
function shortHash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }
const PICK_TAG = { karaoke: shortHash(CHANNELS.priority.join(',') + '|' + CHANNELS.blacklist.join(',')), original: shortHash(CHANNELS.blacklist.join(',')) };
function blockedChannel(r) {
  return CHANNELS.blacklist.includes(r.channelHandle) || CHANNELS.blacklist.includes(r.channelId);
}
async function ytSearch(q) {
  const key = normalize(q);
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.at < 6 * 3600 * 1000) return hit.results;
  let results;
  if (YT_KEY) {
    try { results = await ytSearchApi(q); } catch (e) { console.warn(e.message, '- falling back to scrape'); }
  }
  if (!results) results = await ytSearchScrape(q);
  // YouTube sometimes answers a burst of searches with a page we can't read (guessed results only): try once more
  if (!results.length || results.every(r => r.rough)) {
    await new Promise(r => setTimeout(r, 1500));
    const again = await ytSearchScrape(q);
    if (again.some(r => !r.rough) || !results.length) results = again;
  }
  results = results.filter(r => !blockedChannel(r));
  if (results.every(r => r.rough)) return results; // don't remember guesses: the next search should ask YouTube again
  searchCache.set(key, { at: Date.now(), results });
  if (searchCache.size > 500) searchCache.delete(searchCache.keys().next().value);
  return results;
}

// Look at a video's YouTube page (not the video itself) to learn its best quality
// and whether the uploader allows it to play inside other sites ("embeds").
if (!ytCache.__probe) ytCache.__probe = {};
// Embed permission comes from YouTube's oEmbed service first: it answers 401 when the owner turned off
// playback on other sites and 404 when the video is gone, and it keeps answering when YouTube throttles
// full watch pages (HTTP 429). A throttled or failed check is never remembered, so it is asked again later.
async function probeVideo(id) {
  const known = ytCache.__probe[id];
  if (known && known.v === 2 && Date.now() - known.at < 30 * 24 * 3600 * 1000) return known;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  let embed = true, sure = false, q = 0;
  try {
    try {
      const o = await fetch('https://www.youtube.com/oembed?format=json&url=https://www.youtube.com/watch?v=' + id, { signal: ctrl.signal });
      if (o.status === 401 || o.status === 403 || o.status === 404) { embed = false; sure = true; }
      else if (o.ok) sure = true;
    } catch (e) { /* fall back to the watch page */ }
    if (embed) { // quality (and a second embed check) from the watch page, when YouTube serves it
      const res = await fetch('https://www.youtube.com/watch?v=' + id, { signal: ctrl.signal, headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9', Cookie: 'CONSENT=YES+cb; SOCS=CAI' } });
      if (res.ok) {
        const html = await res.text();
        const labels = [...html.matchAll(/"qualityLabel":"(\d+)p/g)].map(m => +m[1]);
        q = labels.length ? Math.max(...labels) : 0;          // 0 = unknown
        if (/"playableInEmbed":false/.test(html)) embed = false;
        if (labels.length || /"playableInEmbed":true/.test(html)) sure = true;
      }
    }
  } catch (e) { /* unknown: allowed for now, not remembered */ } finally { clearTimeout(timer); }
  const info = { q, embed, at: sure ? Date.now() : 0, v: 2 };
  if (sure) ytCache.__probe[id] = info;
  return info;
}

const KARAOKE_WORDS = /karaoke|videoke|minus ?one|instrumental|lyrics|sing ?along/i;
const NOT_ORIGINAL = /karaoke|videoke|minus ?one|instrumental|backing track|cover|remix|8d|slowed|sped up|reverb|nightcore|tutorial|chords|reaction|live at|full album|playlist|nonstop|medley/i;
const MIN_HD = 1080;
function minutes(duration) { // "4:12" -> 4.2, "1:02:03" -> 62.05
  const p = String(duration || '').split(':').map(Number);
  if (!p.length || p.some(isNaN)) return 0;
  return p.length === 3 ? p[0] * 60 + p[1] + p[2] / 60 : p.length === 2 ? p[0] + p[1] / 60 : 0;
}
// karaoke: prefer titles that say karaoke. original (🎶 Jam): prefer "official", avoid karaoke/covers/remixes/long videos
const TITLE_NOISE = new Set('official music video lyric lyrics audio hd hq 4k mv visualizer remastered remaster version with by ft feat the and of a'.split(' '));
// does the video title name this song? missing -> big penalty; extra words (e.g. "Epilog", another song name) -> small penalty each
function titleFit(videoTitle, want) {
  if (!want || !want.title) return 0;
  const vt = ' ' + normalize(videoTitle) + ' ';
  const song = normalize(want.title.replace(/\([^)]*\)/g, ''));
  if (!song || !vt.includes(' ' + song + ' ')) return 50;
  const known = new Set((song + ' ' + normalize(want.artist)).split(' '));
  const extra = vt.trim().split(' ').filter(w => w && !known.has(w) && !TITLE_NOISE.has(w) && !/^\d+$/.test(w)).length;
  return Math.min(extra, 6) * 3;
}
// Karaoke picks must be real karaoke videos (lyrics on screen): the title has to say so, and
// tutorials, lessons, chords, piano/guitar covers and plain instrumentals are never used.
const KARAOKE_TITLE = /karaoke|videoke|sing ?-?along/i;
const NOT_KARAOKE = /tutorial|lesson|how to play|\bchords?\b|synthesia|sheet ?music|piano cover|guitar cover|drum cover|bass cover|easy piano|fingerstyle|reaction/i;
function isKaraokeTitle(t) { return KARAOKE_TITLE.test(t || '') && !NOT_KARAOKE.test(t || ''); }
// jazz re-arrangements ("Smooth Jazz Karaoke", "Jazz Version") are never picked, unless the song or singer itself is jazz
const JAZZ = /jazz/i;
function jazzVersion(title, want) { return JAZZ.test(title || '') && !(want && JAZZ.test((want.title || '') + ' ' + (want.artist || ''))); }
// karaoke with one half already sung or left out ("Duet version", "Sing with me", "Male part only") is never picked.
// A song that is a duet to begin with (two singers named) keeps its "duet version".
const DUET_PART = /duet with (?:me|us)|sing (?:it |this )?with me|(?:fe)?male(?:'?s)? part\b|(?:girl|boy)(?:'?s)? part\b|\bpart only\b/i;
const DUET_VERSION = /\bduet (?:ver(?:sion)?\b|karaoke)|\(duet\)/i;
const TWO_SINGERS = /&|,|\/|\b(?:and|with|feat|ft|featuring|duet|x)\b/i;
function duetVersion(title, want) {
  const t = title || '', own = want ? (want.title || '') + ' ' + (want.artist || '') : '';
  if (DUET_PART.test(t)) return !DUET_PART.test(own);
  return DUET_VERSION.test(t) && !TWO_SINGERS.test(own);
}
function unwanted(title, want) { return jazzVersion(title, want) || duetVersion(title, want); }
function isKaraokeResult(r) { return !r.rough && isKaraokeTitle(r.title); } // a guessed title proves nothing
const GUIDE_VOCAL = /lead vocal|guide vocal|guide on|with vocals?\b/i; // singer's voice left in: only if nothing better

function rankResult(r, i, mode, want) {
  if (mode === 'original') {
    const long = minutes(r.duration) > 9 ? 30 : 0;
    const live = /\blive\b|concert|perform/i.test(r.title) ? 15 : 0; // studio version first when there is one
    return (NOT_ORIGINAL.test(r.title) ? 40 : 0) + (/official/i.test(r.title) ? 0 : 8) + long + live + titleFit(r.title, want) + i;
  }
  return (/karaoke|videoke/i.test(r.title) ? 0 : KARAOKE_WORDS.test(r.title) ? 5 : 20) + (titleFit(r.title, want) >= 50 ? 50 : 0) +
    (GUIDE_VOCAL.test(r.title) ? 15 : 0) + i;
}
// Karaoke: look in the [priority] channels of channels.txt first, one by one in order, before searching all of YouTube
const KEY_VARIANT = /female key|male key|lower key|higher key|medley|guide on/i; // the plain version first
// the video title must name the singer/band too (channel search also returns their other songs)
function artistFits(videoTitle, want) {
  const words = normalize(want.artist).split(' ').filter(w => w.length >= 3 && !TITLE_NOISE.has(w));
  if (!words.length) return true;
  const vt = ' ' + normalize(videoTitle) + ' ';
  return words.some(w => vt.includes(' ' + w + ' '));
}
async function favoriteChannelMatch(want) {
  const q = (want.title + ' ' + (want.artist || '')).trim();
  const ask = handle => ytChannelSearch(handle, q).catch(() => null);
  const list = CHANNELS.priority, asked = [];
  for (let n = 0; n < list.length; n++) {
    // three channels are asked at once (the list is long); the first one in the file that has the song still wins
    if (n % 3 === 0) for (let k = n; k < Math.min(n + 3, list.length); k++) asked[k] = ask(list[k]);
    const handle = list[n], results = await asked[n];
    if (!results) continue;
    const fits = results
      .map((r, i) => ({ r, fit: titleFit(r.title, want), i }))
      .filter(x => x.fit < 50 && artistFits(x.r.title, want) && isKaraokeTitle(x.r.title) && !unwanted(x.r.title, want))
      .map(x => ({ r: x.r, rank: x.fit + (KEY_VARIANT.test(x.r.title) ? 20 : 0) + (GUIDE_VOCAL.test(x.r.title) ? 15 : 0) + x.i }))
      .sort((a, b) => a.rank - b.rank)
      .slice(0, 3);
    const ids = [];
    for (const x of fits) if ((await probeVideo(x.r.videoId)).embed) ids.push(x.r.videoId);
    if (ids.length) return { handle, ids };
  }
  return null;
}
const resolving = new Map(); // same song asked twice at once -> share one lookup
// v5 = karaoke, priority channels first then ranked by quality; o3 = original versions.
// The tag changes whenever channels.txt does, so earlier picks get looked up again.
// (v6: karaoke-only filter; v7/o4: no jazz versions; v8/o5: no duet versions. Songs picked before a bump are looked up again)
function pickKey(q, mode) { return (mode === 'original' ? 'o5.' + PICK_TAG.original : 'v8.' + PICK_TAG.karaoke) + ':' + normalize(q); }

// ---- videos YouTube refused to play, per kind of device. Song owners (often music labels) can allow a video
// on computers but block it on phones, so a screen reports each refusal and phones skip those videos next time.
// YouTube also refuses most music on pages opened by a bare number (http://192.168.1.5, http://127.0.0.1) while the same
// video plays on a page with a name (http://localhost). Such pages report as "ip", so they don't spoil the other lists;
// the refusals collected before that was known (__blocked) are dropped.
delete ytCache.__blocked;
if (!ytCache.__refused) ytCache.__refused = {}; // videoId -> { mobile: when, desktop: when, ip: when, code }
if (!ytCache.__worked) ytCache.__worked = {};   // pick key -> the video that was really sung; it plays first next time
if (!ytCache.__dropped) ytCache.__dropped = {}; // song -> videos someone replaced with 🔁 Ibang version; not picked again
const BLOCK_DAYS = 30;
const DEVICES = ['mobile', 'desktop', 'ip'];
function deviceOf(d) { return DEVICES.includes(d) ? d : 'desktop'; }
function songKey(item) { return (item.mode === 'original' ? 'o:' : 'k:') + normalize(item.query); }
// this song's videos, best first: the one that worked before leads, dropped ones are gone
function arrange(item, ids) {
  if (!item.query) return ids; // a YouTube-tab pick is one exact video
  const dropped = ytCache.__dropped[songKey(item)] || [], worked = ytCache.__worked[pickKey(item.query, item.mode)];
  const left = ids.filter(v => !dropped.includes(v));
  return worked && !dropped.includes(worked) ? [worked].concat(left.filter(v => v !== worked)) : left;
}
function rememberWorked(item, vid) {
  if (!item.query || !vid) return;
  const key = pickKey(item.query, item.mode);
  if (ytCache.__worked[key] === vid) return;
  ytCache.__worked[key] = vid;
  saveYtCache();
}
function memoryCount() {
  return Object.keys(ytCache).filter(k => !k.startsWith('__')).length;
}
function clearMemory() {
  const n = memoryCount();
  for (const k of Object.keys(ytCache)) if (!k.startsWith('__')) delete ytCache[k];
  for (const k of ['__probe', '__refused', '__worked', '__dropped']) ytCache[k] = {};
  searchCache.clear();
  memoryEpoch++; // lookups already running must not bring the old answers back
  state.queue.forEach(it => { if (it.type === 'yt' && it.query) it.videoIds = fixedVideo(it); });
  saveYtCache();
  if (state.queue[0]) prefetch(state.queue[0]);
  return n;
}
let memoryEpoch = 0;
function fixedVideo(it) { // the exact video a song was saved with, if any
  const s = it.no ? catalogByNo.get(Number(it.no)) : null, v = s && (it.mode === 'original' ? s.yto : s.yt);
  return v ? [v] : [];
}
function isBlocked(vid, device) {
  const b = ytCache.__refused[vid];
  return !!(b && b[device] && Date.now() - b[device] < BLOCK_DAYS * 24 * 3600 * 1000);
}
function blockedLists() { // only for the songs on screen and coming up, to keep the live state small
  const out = { mobile: [], desktop: [], ip: [] };
  [state.nowPlaying].concat(state.queue.slice(0, 5)).forEach(it => {
    (it && it.videoIds || []).forEach(v => DEVICES.forEach(d => { if (isBlocked(v, d) && !out[d].includes(v)) out[d].push(v); }));
  });
  return out;
}
// ---- a pick from the YouTube tab is one exact video. When it won't play, its title tells which song it is, so another
// upload of that same song by the same singer can take over ("Always - Atlantic Starr (Karaoke Version)").
const EXTRA_WORDS = /karaoke|videoke|minus ?one|instrumental|sing ?-?along|(?:lower|higher|female|male|original) key|\bofficial\b|\b(?:music|lyrics?) video\b|\bvideo\b|\baudio\b|\bwith lyrics\b|\blyrics?\b|\bvisualizer\b|\bremaster(?:ed)?\b(?: \d{4})?|\bhigh quality\b|\b(?:hq|hd|4k|mv)\b|\bversion\b|\bno vocals?\b|\bbacking track\b/gi;
function songWords(s) { // the words that name the song and singer
  return normalize(String(s || '').replace(/\b(?:ft|feat|featuring)\b.*$/i, '').replace(EXTRA_WORDS, ' ')).split(' ').filter(w => w && !/^(?:the|a|an|and|of|by|from|in|style)$/.test(w));
}
// -> [{ karaoke, words, exact }], best first; empty when the title doesn't say.
// The picked video's own title is the base. The words searched for are compared with it: what they share shows which parts
// of the title are the song and singer. Searched words that share nothing with the title are ignored.
function songsOfVideo(title, channel, search) {
  const karaoke = /karaoke|videoke|minus ?one|sing ?-?along/i.test(title || '');
  const own = new Set(normalize(channel).split(' '));
  const parts = String(title || '').replace(/\b(?:in the style of|made famous by|popularized by|originally by|by)\b/gi, '|')
    .split(/[|()\[\]{}•:~–—"“”]|\s[-/]\s/).map(songWords)
    .filter(p => p.length && !(karaoke && p.every(w => own.has(w)))); // not the karaoke channel's own name
  if (!parts.length) return [];
  const asked = [...new Set(songWords(search))], shares = p => p.some(w => asked.includes(w));
  if (parts.length > 1) {
    const two = parts.filter(shares).concat(parts.filter(p => !shares(p)));
    return [{ karaoke, words: [...new Set(two[0].concat(two[1]))], exact: false }];
  }
  const artist = karaoke ? [] : normalize(String(channel || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/VEVO|- Topic|\b(?:official|music|channel|tv)\b/gi, ' ')).split(' ').filter(Boolean);
  const own1 = { karaoke, words: [...new Set(parts[0].concat(artist))], exact: !artist.length }; // no singer named: only the very same words will do
  // "Always karaoke", found by searching "always atlantic starr": the whole title was searched for, so the rest is the singer
  const more = parts[0].every(w => asked.includes(w)) ? asked.filter(w => !parts[0].includes(w)) : [];
  if (!more.length) return [own1];
  const both = { karaoke, words: [...new Set(parts[0].concat(more))], exact: false };
  return karaoke ? [both, own1] : [own1, both]; // originals: the channel is usually the singer
}
function sameSong(song, r) {
  const words = new Set(songWords(String(r.title || '').replace(/[()\[\]{}]/g, ' '))), ch = normalize(r.channel).replace(/ /g, '');
  if (!song.words.every(w => words.has(w) || (!song.karaoke && w.length > 2 && ch.includes(w)))) return false;
  const own = new Set(normalize(r.channel).split(' ')), extra = [...words].filter(w => !song.words.includes(w) && !own.has(w)).length;
  return extra <= (song.exact ? 0 : 4);
}
// The title and channel of the very video that was picked, asked from YouTube itself. The words someone searched for never
// decide the song: an unreadable results page shows those as a stand-in title, with no channel, and then the answer is null.
async function pickedVideo(item, id) {
  try {
    const o = await fetch('https://www.youtube.com/oembed?format=json&url=https://www.youtube.com/watch?v=' + id, { signal: AbortSignal.timeout(15000) });
    if (o.ok) { const j = await o.json(); if (j.title) return { title: j.title, channel: j.author_name || '' }; }
  } catch (e) { /* try its page */ }
  try { // playback on other sites turned off: only its own page tells
    const m = /"videoDetails":\{"videoId":"([\w-]{11})","title":("(?:[^"\\]|\\.)*")[\s\S]*?"author":("(?:[^"\\]|\\.)*")/.exec(await ytPage('https://www.youtube.com/watch?v=' + id));
    if (m && m[1] === id) return { title: JSON.parse(m[2]), channel: JSON.parse(m[3]) };
  } catch (e) { /* removed, or YouTube is busy */ }
  return item.artist ? { title: item.title, channel: item.artist } : null; // as YouTube listed it when it was picked
}
async function otherUploads(item, device, tried) {
  const first = (item.videoIds || [])[0], picked = first && await pickedVideo(item, first);
  if (!picked) return [];
  if (!item.artist) { item.title = clean(picked.title, 150); item.artist = clean(picked.channel, 80); } // show the real title too
  const seen = new Set(tried.concat(item.videoIds || [])), found = [], asks = [];
  for (const song of songsOfVideo(picked.title, picked.channel, item.search)) {
    const q = song.words.join(' ');
    (song.karaoke ? [q + ' karaoke', q + ' videoke'] : [q + ' official', q + ' lyrics']).forEach((query, n) => asks.push({ song, query, first: !n }));
  }
  let song = null;
  for (const a of asks) {
    if (a.first && found.length) break; // the better reading of the title already found some
    song = a.song;
    const query = a.query;
    let results;
    try { results = await ytSearch(query); } catch (e) { continue; }
    results.forEach((r, i) => {
      if (seen.has(r.videoId) || r.rough || isBlocked(r.videoId, device) || !sameSong(song, r)) return;
      if (song.karaoke ? !isKaraokeTitle(r.title) || unwanted(r.title, { title: picked.title }) : NOT_ORIGINAL.test(r.title) && !NOT_ORIGINAL.test(picked.title)) return;
      seen.add(r.videoId);
      found.push({ id: r.videoId, rank: rankResult(r, i, song.karaoke ? 'karaoke' : 'original', null) - (CHANNELS.priority.includes(r.channelHandle) ? 20 : 0) });
    });
    if (found.length >= 4) break;
  }
  const top = found.sort((a, b) => a.rank - b.rank).slice(0, 6);
  const ok = await Promise.all(top.map(x => probeVideo(x.id)));
  const ids = top.filter((x, i) => ok[i].embed).map(x => x.id);
  console.log(`[${new Date().toLocaleTimeString()}] YouTube pick "${picked.title}" (${first}) won't play; same song: ${ids.join(' ') || 'none'}`);
  return ids;
}

// every candidate was refused on this kind of device: search wider for other uploads of the same song
async function moreVideos(item, device, tried) {
  if (!item.title) return [];
  if (!item.query) return otherUploads(item, device, tried); // picked in the YouTube tab
  const orig = item.mode === 'original', want = { title: item.title, artist: item.artist };
  const base = (item.title + ' ' + (item.artist || '')).trim();
  const queries = orig ? [base + ' lyrics', base + ' audio', base] : [base + ' karaoke', base + ' karaoke lyrics', base + ' videoke'];
  const seen = new Set(tried.concat(item.videoIds || [], ytCache.__dropped[songKey(item)] || []));
  const found = [];
  for (let qi = 0; qi < queries.length && found.length < 12; qi++) {
    let results;
    try { results = await ytSearch(queries[qi]); } catch (e) { continue; }
    results.forEach((r, i) => {
      if (seen.has(r.videoId) || isBlocked(r.videoId, device)) return;
      if (titleFit(r.title, want) >= 50 || !artistFits(r.title, want)) return; // must be this song by this singer
      if (r.rough || (!orig && !isKaraokeTitle(r.title)) || unwanted(r.title, want)) return; // and a real karaoke video (with a known title)
      seen.add(r.videoId);
      found.push({ r, rank: rankResult(r, i, orig ? 'original' : 'karaoke', want) + qi * 3 });
    });
  }
  const top = found.sort((a, b) => a.rank - b.rank).slice(0, 8);
  const probed = await Promise.all(top.map(async x => Object.assign(x, { p: await probeVideo(x.r.videoId) })));
  const ids = probed.filter(x => x.p.embed).map(x => x.r.videoId).slice(0, 6);
  if (ids.length) { // keep them as spares for next time too
    const key = pickKey(item.query, item.mode);
    if (Array.isArray(ytCache[key])) ytCache[key] = [...new Set(ytCache[key].concat(ids))].slice(0, 14);
    saveYtCache();
  }
  console.log(`[${new Date().toLocaleTimeString()}] more videos for "${item.title}" (${device}, ${tried.length} refused): ${ids.join(' ') || 'none'}`);
  return ids;
}

function resolveQuery(q, mode, want) {
  const key = pickKey(q, mode);
  if (ytCache[key] && ytCache[key].length) return Promise.resolve(ytCache[key]);
  if (!resolving.has(key)) resolving.set(key, matchVideos(q, key, mode, want).finally(() => resolving.delete(key)));
  return resolving.get(key);
}
async function matchVideos(q, key, mode, want) {
  const epoch = memoryEpoch;
  const fav = mode !== 'original' && want && want.title ? await favoriteChannelMatch(want) : null;
  let results = [];
  try {
    try { results = await ytSearch(q); }
    catch (e) { await new Promise(r => setTimeout(r, 2000)); results = await ytSearch(q); } // YouTube sometimes refuses one request
  } catch (e) { if (!fav) throw e; } // the favorite channel's video is enough; the others are only spares
  if (!fav && mode !== 'original' && results.length && results.every(r => r.rough)) throw new Error('YouTube is busy'); // no real answer: ask again later, don't say "no karaoke version"
  results = results.filter(r => !unwanted(r.title, want));
  if (mode !== 'original') results = results.filter(r => isKaraokeResult(r) && titleFit(r.title, want) < (artistFits(r.title, want) ? 50 : 13)); // singer not named: only a close title match, or "Landlord" plays "Let's Lynch the Landlord"
  // karaoke videos of this song only
  else if (results.some(r => !r.rough)) results = results.filter(r => !r.rough); // Jam: real titles beat guessed ones
  const top = results
    .map((r, i) => ({ r, rank: rankResult(r, i, mode, want) }))
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 8);
  // check the best 8 matches at once, drop ones that can't play embedded, put 1080p+ first
  const probed = await Promise.all(top.map(async x => Object.assign(x, { p: await probeVideo(x.r.videoId) })));
  const tier = p => (p.q >= MIN_HD ? 0 : p.q >= 720 ? 1 : p.q === 0 ? 2 : 3);
  const general = probed
    .filter(x => x.p.embed)
    .sort((a, b) => tier(a.p) - tier(b.p) || a.rank - b.rank)
    .map(x => x.r.videoId);
  // favorite channel's video plays first; the general results stay as spares in case it won't play
  const ids = [...new Set((fav ? fav.ids : []).concat(general))].slice(0, 6);
  if (ids.length && epoch === memoryEpoch) {
    ytCache[key] = ids;
    console.log(`matched "${q}"${fav ? ' [' + fav.handle + ']' : ''}: ` + ids.map(id => `${id}(${(ytCache.__probe[id] || {}).q || '?'}p)`).join(' '));
    saveYtCache();
  }
  return ids;
}

// ---------------------------------------------------------------- state
const saved = readJson(STATE_FILE, {});
const state = {
  nowPlaying: saved.nowPlaying || null,
  queue: Array.isArray(saved.queue) ? saved.queue : [],
  history: Array.isArray(saved.history) ? saved.history : [],
  paused: false,
  volume: typeof saved.volume === 'number' ? saved.volume : 80,
  settings: Object.assign({ score: true, quality: '1080' }, saved.settings || {}), // quality: TV screen video quality 480 / 720 / 1080
  rev: 0
};
[state.nowPlaying].concat(state.queue).forEach(it => { if (it) { delete it._resolving; delete it._switching; } });
const saveState = writeJsonSoon(STATE_FILE, () => ({
  nowPlaying: state.nowPlaying, queue: state.queue, history: state.history, volume: state.volume, settings: state.settings
}));

// ---------------------------------------------------------------- ⭐ favorites (per singer name) + 🔥 most played
// A song "ref" is what's needed to queue it again: { key, type: catalog|yt|local, no, version, videoId, fileId, title, artist }
// key: "c:10001" (karaoke) · "c:10001:o" (🎶 Jam original) · "y:<videoId>" (YouTube tab) · "f:<fileId>" (local file)
const STATS_FILE = path.join(DATA_DIR, 'stats.json');
const FAV_FILE = path.join(DATA_DIR, 'favorites.json');
const stats = readJson(STATS_FILE, {});
if (!stats.plays || typeof stats.plays !== 'object') stats.plays = {};
const favs = readJson(FAV_FILE, {});
if (!favs.people || typeof favs.people !== 'object') favs.people = {}; // normalized name -> { name, items: [ref + at] }
const saveStats = writeJsonSoon(STATS_FILE, () => stats, 1000);
const saveFavs = writeJsonSoon(FAV_FILE, () => favs, 500);
const WORKED_SECONDS = 40;   // a version sung this far is the one to use next time
const MIN_PLAY_SECONDS = 45; // a song counts as played once a screen has played this much of it

function refFromItem(it) { // queue item -> ref
  if (!it) return null;
  if (it.type === 'local') return it.fileId ? { key: 'f:' + it.fileId, type: 'local', fileId: it.fileId, title: it.title, artist: it.artist } : null;
  if (it.no) {
    const orig = it.mode === 'original';
    return { key: 'c:' + it.no + (orig ? ':o' : ''), type: 'catalog', no: it.no, version: orig ? 'original' : undefined, title: it.title, artist: it.artist };
  }
  const vid = (it.videoIds || [])[0];
  return vid ? { key: 'y:' + vid, type: 'yt', videoId: vid, title: it.title, artist: it.artist } : null;
}
function refFromBody(b) { // what a phone sent -> ref (checked against the catalog / files)
  if (b.type === 'catalog') {
    const s = catalogByNo.get(Number(b.no));
    if (!s) return null;
    const orig = b.version === 'original';
    return { key: 'c:' + s.no + (orig ? ':o' : ''), type: 'catalog', no: s.no, version: orig ? 'original' : undefined, title: s.title, artist: s.artist };
  }
  if (b.type === 'yt' && /^[\w-]{11}$/.test(b.videoId || '')) {
    return { key: 'y:' + b.videoId, type: 'yt', videoId: b.videoId, title: clean(b.title, 150) || 'YouTube video', artist: clean(b.channel || b.artist, 80) };
  }
  if (b.type === 'local') {
    scanLocal();
    const f = localById.get(b.fileId);
    return f ? { key: 'f:' + f.id, type: 'local', fileId: f.id, title: f.title, artist: f.artist } : null;
  }
  return null;
}
function freshRef(r) { // catalog songs: show the current title/artist (in case the song list changed)
  const s = r.type === 'catalog' ? catalogByNo.get(Number(r.no)) : null;
  return s ? Object.assign({}, r, { title: s.title, artist: s.artist }) : Object.assign({}, r);
}
function countPlay(np) {
  const pos = currentPosition();
  if (!pos || pos.id !== np.id || pos.t < MIN_PLAY_SECONDS) return; // skipped early, or no screen ever played it
  const ref = refFromItem(np);
  if (!ref) return;
  const p = stats.plays[ref.key] || (stats.plays[ref.key] = { n: 0, singers: {} });
  Object.assign(p, ref, { n: p.n + 1, last: Date.now() });
  if (!p.singers) p.singers = {};
  const who = normalize(np.singer);
  if (who) p.singers[who] = (p.singers[who] || 0) + 1;
  saveStats();
}
function mostPlayed(singerName) {
  const who = normalize(singerName);
  return Object.values(stats.plays)
    .map(p => Object.assign(freshRef(p), { n: who ? ((p.singers || {})[who] || 0) : p.n, last: p.last, singers: undefined }))
    .filter(p => p.n > 0)
    .sort((a, b) => b.n - a.n || b.last - a.last)
    .slice(0, 50);
}

const clients = new Set();
function send(res, event, data) { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); }
function broadcast(event, data) { for (const c of clients) { try { send(c.res, event, data); } catch (e) { /* ignore */ } } }
// screens = TV pages + lyrics pages. Exactly ONE leads (plays with sound, reports position, decides the score);
// the rest follow it muted. A TV page leads if one is open, otherwise the first lyrics page that connected.
function toScreens(event, data) {
  for (const c of clients) if (c.role === 'tv' || c.role === 'mirror') { try { send(c.res, event, data); } catch (e) { /* ignore */ } }
}
function leaderId() {
  let best = null;
  for (const c of clients) if (c.role === 'tv' && (!best || c.at < best.at)) best = c;
  if (!best) for (const c of clients) if (c.role === 'mirror' && (!best || c.at < best.at)) best = c;
  return best ? best.id : null;
}
let lastProgress = null; // { id, t, at } from the leader, so a screen joining mid-song starts at the right spot
function currentPosition() {
  if (!lastProgress || !state.nowPlaying || lastProgress.id !== state.nowPlaying.id) return null;
  return { id: lastProgress.id, t: lastProgress.t + (state.paused ? 0 : (Date.now() - lastProgress.at) / 1000) };
}
function changed() { state.rev++; saveState(); broadcast('state', publicState()); }
function publicState() {
  let tvs = 0; for (const c of clients) if (c.role === 'tv') tvs++;
  return {
    nowPlaying: state.nowPlaying, queue: state.queue, history: state.history.slice(0, 30),
    paused: state.paused, volume: state.volume, settings: state.settings, rev: state.rev, tvs, leader: leaderId(),
    blocked: blockedLists() // { mobile: [videoIds], desktop: [...] } that YouTube refused on that kind of device
  };
}

function advance() {
  if (state.nowPlaying) {
    countPlay(state.nowPlaying);
    state.history.unshift(Object.assign({}, state.nowPlaying, { finishedAt: Date.now() }));
    if (state.history.length > 60) state.history.length = 60;
  }
  state.nowPlaying = state.queue.shift() || null;
  if (state.nowPlaying) state.nowPlaying.startedAt = Date.now();
  state.paused = false;
  if (state.nowPlaying) prefetch(state.nowPlaying);
  if (state.queue[0]) prefetch(state.queue[0]);
  changed();
}

// this song's videos, looked up and in the right order; wider search when every known one was dropped
async function videosFor(item) {
  const ids = await resolveQuery(item.query, item.mode, item), out = arrange(item, ids);
  return out.length || !ids.length ? out : moreVideos(item, 'desktop', ids);
}
function prefetch(item) {
  if (!item || item.type !== 'yt' || !item.query || item._resolving) return;
  if (item.videoIds && item.videoIds.length) return;
  item._resolving = true;
  videosFor(item).then(ids => {
    item.videoIds = ids;
    delete item._resolving;
    changed();
  }).catch(e => { delete item._resolving; console.warn('resolve failed:', item.query, e.message); });
}

function makeItem(body) {
  const singer = clean(body.singer, 40);
  if (!singer) throw new Error('Ilagay muna ang pangalan mo bago pumili ng kanta.');
  const base = { id: newId(), singer, addedAt: Date.now() };
  if (body.type === 'catalog') {
    const s = catalogByNo.get(Number(body.no));
    if (!s) throw new Error('Walang kantang #' + body.no);
    if (body.version === 'original') { // 🎶 Jam: the original recording, not the karaoke version
      return Object.assign(base, {
        type: 'yt', mode: 'original', no: s.no, title: s.title, artist: s.artist,
        query: s.qo || `${s.title} ${s.artist} official`, videoIds: s.yto ? [s.yto] : []
      });
    }
    return Object.assign(base, {
      type: 'yt', no: s.no, title: s.title, artist: s.artist,
      query: s.q || `${s.title} ${s.artist} karaoke`,
      videoIds: []
    }, { videoIds: arrange({ query: s.q || `${s.title} ${s.artist} karaoke` }, s.yt ? [s.yt] : []) });
  }
  if (body.type === 'yt') {
    if (!/^[\w-]{11}$/.test(body.videoId || '')) throw new Error('Bad video id');
    return Object.assign(base, { type: 'yt', title: clean(body.title, 150) || 'YouTube video', artist: clean(body.channel, 80), query: '', search: clean(body.search, 120), videoIds: [body.videoId] });
  }
  if (body.type === 'local') {
    scanLocal();
    const f = localById.get(body.fileId);
    if (!f) throw new Error('File not found');
    return Object.assign(base, { type: 'local', title: f.title, artist: f.artist, fileId: f.id, url: '/media/' + f.id, kind: f.kind });
  }
  throw new Error('Unknown song type');
}

// ---------------------------------------------------------------- network info
function lanUrls() {
  if (PUBLIC_URL) return [PUBLIC_URL];
  const urls = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    if (/vethernet|docker|veth|br-|virbr|vmware|virtualbox|wsl|loopback|tailscale|zerotier|hyper-v/i.test(name)) continue;
    for (const a of ifaces[name] || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal || a.address.startsWith('169.254.')) continue;
      urls.push(`http://${a.address}:${PORT}`);
    }
  }
  urls.sort((a, b) => (/\/\/192\.168\./.test(b) ? 1 : 0) - (/\/\/192\.168\./.test(a) ? 1 : 0));
  return urls.length ? urls : [`http://localhost:${PORT}`];
}

function hostNames() {
  const h = os.hostname().toLowerCase();
  return /^[a-z][a-z0-9-]*$/.test(h) ? [h + '.local', h] : [];
}

// ---------------------------------------------------------------- http
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

function json(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 64 * 1024) { reject(new Error('Body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(new Error('Bad JSON')); } });
    req.on('error', reject);
  });
}

function serveFile(req, res, file, mime, cache) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('Not found'); }
    const range = req.headers.range;
    const headers = { 'Content-Type': mime, 'Accept-Ranges': 'bytes', 'Cache-Control': cache || 'no-cache' };
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      let start = m && m[1] ? parseInt(m[1], 10) : 0;
      let end = m && m[2] ? parseInt(m[2], 10) : st.size - 1;
      if (m && !m[1] && m[2]) { start = Math.max(0, st.size - parseInt(m[2], 10)); end = st.size - 1; }
      if (start >= st.size || end >= st.size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, Object.assign(headers, { 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 }));
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, Object.assign(headers, { 'Content-Length': st.size }));
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

function serveStatic(req, res, pathname) {
  if (pathname === '/') pathname = '/remote.html';
  else if (pathname === '/tv' || pathname === '/tv/') pathname = '/tv.html';
  const file = path.normalize(path.join(PUBLIC_DIR, decodeURIComponent(pathname)));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
  serveFile(req, res, file, MIME[path.extname(file).toLowerCase()] || 'application/octet-stream');
}

// ---------------------------------------------------------------- is there a newer Kantahan?
// Once a day (and when someone asks in the options popup) this reads the version number of the latest official release.
// It only tells; the Windows app can also install it (windows/Launcher.cs). KANTAHAN_UPDATES=off turns the check off.
const VERSION = (process.env.KANTAHAN_VERSION || readJson(path.join(ROOT, 'package.json'), {}).version || '0.0').split('.').slice(0, 2).join('.');
const RELEASES = 'https://github.com/P1-ng/kantahan/releases/';
const UPDATE_FROM = process.env.KANTAHAN_UPDATES || RELEASES;
const update = { latest: null, at: 0, ok: false };
function newer(a, b) { const x = a.split('.').map(Number), y = b.split('.').map(Number); return x[0] !== y[0] ? x[0] > y[0] : x[1] > y[1]; }
async function checkUpdate() {
  if (UPDATE_FROM === 'off' || Date.now() - update.at < 30000) return; // just asked
  update.at = Date.now();
  try {
    const r = await fetch(UPDATE_FROM + 'latest/download/Kantahan.apk.json', { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'Kantahan' } });
    const v = r.ok ? String((await r.json()).versionName) : '';
    update.ok = /^\d{1,4}\.\d{1,4}$/.test(v);
    if (!update.ok) return;
    if (newer(v, VERSION) && v !== update.latest) console.log(`New version: Kantahan ${v} (this is ${VERSION}). Download: ${RELEASES}latest`);
    update.latest = v;
  } catch (e) { update.ok = false; }
}
if (UPDATE_FROM !== 'off') { setTimeout(checkUpdate, 10000).unref(); setInterval(checkUpdate, 24 * 3600 * 1000).unref(); }
function onThisPc(req) { return /^(::1|127\.|::ffff:127\.)/.test(req.socket.remoteAddress || ''); }

async function handleApi(req, res, url) {
  const p = url.pathname;
  const method = req.method;

  if (p === '/api/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 2000\n\n');
    // tv = main screen (plays sound), mirror = muted lyrics screen on a phone, remote = song picker
    const role = url.searchParams.get('role');
    const client = { res, role: role === 'tv' || role === 'mirror' ? role : 'remote', id: newId(), at: Date.now() };
    const screen = client.role !== 'remote';
    clients.add(client);
    if (screen) send(res, 'hello', { id: client.id, position: currentPosition() }); // its id + where the song is now
    send(res, 'state', publicState());
    if (screen) broadcast('state', publicState()); // the leader may have changed
    const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) { /* ignore */ } }, 20000);
    req.on('close', () => { clearInterval(ping); clients.delete(client); if (screen) broadcast('state', publicState()); });
    return;
  }
  if (p === '/api/state' && method === 'GET') return json(res, 200, publicState());
  if (p === '/api/app/version' && method === 'GET') {
    // the Android app asks this on startup; it installs Kantahan.apk when versionCode is newer
    const info = readJson(APK_INFO_FILE, null);
    if (!info || !fs.existsSync(APK_FILE)) return json(res, 404, { error: 'No app build here' });
    return json(res, 200, Object.assign({ app: 'kantahan', url: '/app/Kantahan.apk' }, info));
  }
  if (p === '/api/info' && method === 'GET') {
    const apk = readJson(APK_INFO_FILE, null);
    return json(res, 200, {
      urls: lanUrls(), port: PORT, youtubeApi: !!YT_KEY,
      names: hostNames(), window: !!process.env.KANTAHAN_WINDOW, // names: this computer's name on the Wi-Fi (see tv.js)
      server: 'pc', songs: catalog.songs.length, developer: 'Ping',
      appLatest: apk ? { versionName: apk.versionName, versionCode: apk.versionCode, builtAt: apk.builtAt } : null
    });
  }
  if (p === '/api/catalog' && method === 'GET') {
    if (!catalogBody) { const plain = Buffer.from(JSON.stringify(catalog)); catalogBody = { plain, gzip: zlib.gzipSync(plain) }; }
    const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || ''), out = gz ? catalogBody.gzip : catalogBody.plain;
    const h = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': out.length };
    if (gz) h['Content-Encoding'] = 'gzip';
    res.writeHead(200, h);
    return res.end(out);
  }
  if (p === '/api/update' && method === 'GET') {
    if (url.searchParams.get('check') === '1') await checkUpdate();
    return json(res, 200, {
      version: VERSION, latest: update.latest, ok: update.ok, off: UPDATE_FROM === 'off', newer: !!update.latest && newer(update.latest, VERSION),
      kind: process.env.KANTAHAN_WINDOW ? 'windows' : 'server', page: RELEASES + 'latest',
      canInstall: process.env.KANTAHAN_CAN_UPDATE === '1' && onThisPc(req) // the installed Windows app, asked from that same PC
    });
  }
  if (p === '/api/memory' && method === 'GET') return json(res, 200, { songs: memoryCount() });
  if (p === '/api/ping' && method === 'GET') { // a TV screen opened by number checks if this computer's name works too
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
    return res.end('{"app":"kantahan"}');
  }
  if (p === '/api/song' && method === 'GET') return json(res, 200, { song: catalogByNo.get(Number(url.searchParams.get('no'))) || null });
  if (p === '/api/local' && method === 'GET') {
    scanLocal(url.searchParams.get('refresh') === '1');
    return json(res, 200, { files: localFiles.map(f => ({ id: f.id, title: f.title, artist: f.artist, kind: f.kind })) });
  }
  if (p === '/api/search' && method === 'GET') {
    const q = clean(url.searchParams.get('q'), 120);
    if (!q) return json(res, 200, { results: [] });
    const full = url.searchParams.get('karaoke') === '0' || /karaoke|videoke/i.test(q) ? q : q + ' karaoke';
    try {
      let results = await ytSearch(full);
      if (url.searchParams.get('karaoke') !== '0') results = results.filter(isKaraokeResult); // "Karaoke versions lang"
      return json(res, 200, { results });
    } catch (e) { return json(res, 502, { error: 'YouTube search failed: ' + e.message }); }
  }
  if (p === '/api/favorites' && method === 'GET') {
    const person = favs.people[normalize(url.searchParams.get('singer'))];
    return json(res, 200, { items: person ? person.items.map(freshRef) : [] });
  }
  if (p === '/api/mostplayed' && method === 'GET') {
    return json(res, 200, { items: mostPlayed(url.searchParams.get('singer')), minSeconds: MIN_PLAY_SECONDS });
  }
  if (p === '/api/resolve' && method === 'GET') {
    const id = url.searchParams.get('item');
    const item = (state.nowPlaying && state.nowPlaying.id === id) ? state.nowPlaying : state.queue.find(x => x.id === id);
    if (!item) return json(res, 404, { error: 'Item not in queue' });
    if (item.type !== 'yt') return json(res, 200, { videoIds: [] });
    if (url.searchParams.get('more') === '1') { // a screen tried every video and YouTube refused them all
      const device = deviceOf(url.searchParams.get('device'));
      const tried = String(url.searchParams.get('tried') || '').split(',').filter(v => /^[\w-]{11}$/.test(v));
      try {
        const more = await moreVideos(item, device, tried);
        if (more.length) { item.videoIds = [...new Set((item.videoIds || []).concat(more))]; changed(); }
        return json(res, 200, { videoIds: more });
      } catch (e) { return json(res, 502, { error: e.message }); }
    }
    if (item.videoIds && item.videoIds.length) return json(res, 200, { videoIds: item.videoIds });
    try {
      const ids = await videosFor(item);
      if (ids.length || !(item.videoIds && item.videoIds.length)) item.videoIds = ids; // never replace found videos with nothing
      changed();
      return json(res, 200, { videoIds: item.videoIds });
    } catch (e) { return json(res, 502, { error: e.message }); }
  }

  if (method !== 'POST') return json(res, 404, { error: 'Not found' });
  let body;
  try { body = await readBody(req); } catch (e) { return json(res, 400, { error: e.message }); }

  switch (p) {
    case '/api/queue': {
      let item;
      try { item = makeItem(body); } catch (e) { return json(res, 400, { error: e.message }); }
      if (body.next) state.queue.unshift(item); else state.queue.push(item);
      if (!state.nowPlaying) advance(); else { if (state.queue[0] === item) prefetch(item); changed(); }
      const position = state.nowPlaying && state.nowPlaying.id === item.id ? 0 : state.queue.indexOf(item) + 1;
      broadcast('added', { singer: item.singer, title: item.title, position });
      return json(res, 200, { ok: true, item, position });
    }
    case '/api/queue/remove': {
      const gone = state.queue.find(x => x.id === body.id);
      state.queue = state.queue.filter(x => x.id !== body.id); changed();
      if (!gone) return json(res, 200, { ok: true }); // already gone (someone else was quicker)
      const removed = { title: gone.title, singer: gone.singer, mode: gone.mode || null, by: clean(body.by, 40) };
      broadcast('removed', removed); // the TV shows a small notice
      return json(res, 200, { ok: true, removed });
    }
    case '/api/queue/move': {
      const i = state.queue.findIndex(x => x.id === body.id);
      if (i < 0) return json(res, 404, { error: 'Not in queue' });
      const [it] = state.queue.splice(i, 1);
      const to = body.to === 'top' ? 0 : body.to === 'up' ? Math.max(0, i - 1) : body.to === 'down' ? Math.min(state.queue.length, i + 1) : i;
      state.queue.splice(to, 0, it);
      if (to === 0) prefetch(it);
      changed(); return json(res, 200, { ok: true });
    }
    case '/api/queue/clear': { state.queue = []; changed(); return json(res, 200, { ok: true }); }
    case '/api/next': {
      // `from` guards against double-skips when several screens report "ended" at once
      if (state.nowPlaying && (!body.from || body.from === state.nowPlaying.id)) {
        console.log(`[${new Date().toLocaleTimeString()}] next: "${state.nowPlaying.title}" (${body.reason || 'skip'}) from ${req.socket.remoteAddress}`);
        advance();
      }
      else if (!state.nowPlaying && state.queue.length) advance();
      return json(res, 200, { ok: true });
    }
    case '/api/control': {
      const a = body.action;
      if (a === 'pause') state.paused = true;
      else if (a === 'play') state.paused = false;
      else if (a === 'toggle') state.paused = !state.paused;
      else if (a === 'volume') state.volume = Math.max(0, Math.min(100, Math.round(state.volume + (Number(body.delta) || 0))));
      else if (a === 'restart') { broadcast('cmd', { action: 'restart' }); state.paused = false; }
      else if (a === 'finish') {
        // end the song now but still show the score: the TV screen does the scoring, then asks for the next song
        if (!state.nowPlaying) return json(res, 200, { ok: true });
        if (!leaderId()) { advance(); return json(res, 200, { ok: true }); } // no screen open: nothing to show a score on
        broadcast('cmd', { action: 'finish', id: state.nowPlaying.id });
        state.paused = false;
      }
      else return json(res, 400, { error: 'Unknown action' });
      changed(); return json(res, 200, { ok: true });
    }
    case '/api/progress': {
      // the leading screen reports its playback position so every other screen can follow it
      if (body.from && body.from !== leaderId()) return json(res, 200, { ok: true, ignored: 'not the leader' });
      if (state.nowPlaying && body.id === state.nowPlaying.id && typeof body.t === 'number') {
        const vid = /^[\w-]{11}$/.test(body.vid || '') ? body.vid : null;
        lastProgress = { id: body.id, t: body.t, at: Date.now(), vid, device: deviceOf(body.device) };
        if (vid && body.t >= WORKED_SECONDS && (state.nowPlaying.videoIds || []).includes(vid)) rememberWorked(state.nowPlaying, vid);
        toScreens('progress', { id: body.id, t: body.t, vid, playing: body.playing !== false });
      }
      return json(res, 200, { ok: true });
    }
    case '/api/version': {
      // 🔁 Ibang version: drop the video playing now and restart the song with the next best one
      const np = state.nowPlaying;
      if (!np || (body.id && body.id !== np.id)) return json(res, 409, { error: 'Lumipat na ang kanta.' });
      if (np.type !== 'yt' || !np.query) return json(res, 400, { error: 'Isang video lang ang kantang ito.' });
      if (np._switching) return json(res, 409, { error: 'Naghahanap na ng ibang version…' });
      np._switching = true;
      try {
        const lp = lastProgress && lastProgress.id === np.id ? lastProgress : null;
        const cur = (lp && lp.vid) || (np.videoIds || [])[0], device = lp ? lp.device : 'desktop';
        if (!cur) return json(res, 409, { error: 'Hinahanap pa ang video. Subukan ulit mamaya.' });
        const ok = v => v !== cur && !isBlocked(v, device);
        let rest = (np.videoIds || []).filter(ok);
        if (!rest.length) rest = (await moreVideos(np, device, [cur])).filter(ok);
        if (state.nowPlaying !== np) return json(res, 409, { error: 'Lumipat na ang kanta.' });
        if (!rest.length) return json(res, 404, { error: 'Walang ibang version ang kantang ito. Tuloy lang ang kasalukuyan.' });
        const key = songKey(np), gone = ytCache.__dropped[key] || (ytCache.__dropped[key] = []);
        if (!gone.includes(cur)) gone.push(cur);
        const wk = pickKey(np.query, np.mode);
        if (ytCache.__worked[wk] === cur) delete ytCache.__worked[wk];
        saveYtCache();
        np.videoIds = rest;
        lastProgress = null;
        state.paused = false;
        broadcast('cmd', { action: 'version', id: np.id, videoIds: rest });
        console.log(`[${new Date().toLocaleTimeString()}] other version of "${np.title}": ${cur} -> ${rest[0]}`);
      } finally { delete np._switching; }
      changed();
      return json(res, 200, { ok: true, left: np.videoIds.length });
    }
    case '/api/memory/clear': {
      const songs = clearMemory();
      changed();
      return json(res, 200, { ok: true, songs });
    }
    case '/api/update/install': {
      if (process.env.KANTAHAN_CAN_UPDATE !== '1') return json(res, 404, { error: 'Not found' });
      if (!onThisPc(req)) return json(res, 403, { error: 'Sa PC lang na ito.' });
      console.log('::update'); // the launcher downloads, verifies and installs
      return json(res, 200, { ok: true });
    }
    case '/api/open-window': {
      // Windows app only: ask the launcher to open the TV screen in Kantahan's own window. Only from this very PC.
      if (!process.env.KANTAHAN_WINDOW) return json(res, 404, { error: 'Not found' });
      if (!onThisPc(req)) return json(res, 403, { error: 'Sa PC lang na ito.' });
      console.log('::open-tv');
      return json(res, 200, { ok: true });
    }
    case '/api/score': {
      // the leading screen picked a score; the others show the same number
      if (typeof body.score === 'number') toScreens('score', { id: String(body.id || ''), score: Math.round(body.score) });
      return json(res, 200, { ok: true });
    }
    case '/api/catalog/add': {
      // Save a YouTube video as a numbered song in the Kanta list (data/custom-songs.json, numbers 20001+)
      const vid = String(body.videoId || '');
      if (!/^[\w-]{11}$/.test(vid)) return json(res, 400, { error: 'Bad video id' });
      const title = clean(body.title, 120);
      if (!title) return json(res, 400, { error: 'Kailangan ng title.' });
      const existing = catalog.songs.find(s => s.yt === vid);
      if (existing) return json(res, 200, { ok: true, no: existing.no, existed: true });
      const raw = readJson(CUSTOM_CATALOG_FILE, null);
      const file = raw && !Array.isArray(raw) ? raw : {
        _note: 'Your own songs. Added from the YouTube tab, or by hand. Numbers start at 20001 in this order, so add new ones at the end. Fields: title, artist, cat (category id), g (genre id), lang (opm/en), yt (fixed YouTube video id) or q (custom search text).',
        songs: Array.isArray(raw) ? raw : []
      };
      if (!Array.isArray(file.songs)) file.songs = [];
      const catIds = new Set(catalog.categories.map(c => c.id).concat('custom'));
      const genreIds = new Set((catalog.genres || []).map(g => g.id));
      const song = { title, artist: clean(body.artist, 80), cat: catIds.has(body.cat) ? body.cat : 'custom', yt: vid };
      if (genreIds.has(body.g)) song.g = body.g;
      if (body.lang === 'opm' || body.lang === 'en') song.lang = body.lang;
      const by = clean(body.by, 40);
      if (by) song.addedBy = by;
      file.songs.push(song);
      try { fs.writeFileSync(CUSTOM_CATALOG_FILE, JSON.stringify(file, null, 1)); } catch (e) { return json(res, 500, { error: 'Hindi ma-save: ' + e.message }); }
      loadCatalog();
      broadcast('catalog', { changed: Date.now() });
      const added = catalog.songs.find(s => s.yt === vid);
      console.log(`[${new Date().toLocaleTimeString()}] saved to Kanta: #${added && added.no} "${title}" (${vid})${by ? ' by ' + by : ''}`);
      return json(res, 200, { ok: true, no: added && added.no });
    }
    case '/api/settings': {
      if (typeof body.score === 'boolean') state.settings.score = body.score;
      if (['480', '720', '1080'].includes(String(body.quality))) state.settings.quality = String(body.quality);
      changed(); return json(res, 200, { ok: true });
    }
    case '/api/history/clear': { state.history = []; changed(); return json(res, 200, { ok: true }); }
    case '/api/blocked': {
      // a screen says YouTube refused this video on its kind of device (phone or computer)
      const vid = String(body.videoId || ''), device = deviceOf(body.device);
      if (!/^[\w-]{11}$/.test(vid)) return json(res, 400, { error: 'Bad video id' });
      const b = ytCache.__refused[vid] || (ytCache.__refused[vid] = {});
      b[device] = Date.now();
      b.code = Number(body.code) || 0;
      saveYtCache();
      console.log(`[${new Date().toLocaleTimeString()}] YouTube refused ${vid} on ${device} (error ${b.code})`);
      changed();
      return json(res, 200, { ok: true });
    }
    case '/api/favorites': {
      // ⭐ add (on: true) or remove (on: false) one song in this singer's favorites
      const name = clean(body.singer, 40), who = normalize(name);
      if (!who) return json(res, 400, { error: 'Ilagay muna ang pangalan mo.' });
      const person = favs.people[who] || (favs.people[who] = { name, items: [] });
      person.name = name;
      if (body.on === false) {
        const key = String(body.key || ''), ref = key ? null : refFromBody(body);
        person.items = person.items.filter(x => x.key !== (key || (ref && ref.key)));
      } else {
        const ref = refFromBody(body);
        if (!ref) return json(res, 400, { error: 'Hindi mahanap ang kantang iyan.' });
        if (!person.items.some(x => x.key === ref.key)) person.items.unshift(Object.assign(ref, { at: Date.now() }));
        if (person.items.length > 500) person.items.length = 500;
      }
      saveFavs();
      return json(res, 200, { ok: true, items: person.items.map(freshRef) });
    }
  }
  return json(res, 404, { error: 'Not found' });
}

// ---------------------------------------------------------------- who may talk to this server
// There is no login: people at home just join. So everything that isn't "someone at home, on Kantahan's own page" is turned away.
const ALLOW_PUBLIC = process.env.ALLOW_PUBLIC === '1'; // only behind your own login / VPN gateway
const PUBLIC_HOST = (() => { try { return new URL(PUBLIC_URL).hostname.toLowerCase(); } catch (e) { return ''; } })();
function homeAddress(a) { // this device or a home network, never an internet address
  a = String(a || '').toLowerCase().replace(/^::ffff:/, '').replace(/%.*$/, '');
  if (a === '::1' || /^f[cd][0-9a-f]{2}:/.test(a) || /^fe[89ab][0-9a-f]:/.test(a)) return true;
  const p = a.split('.').map(Number);
  if (p.length !== 4 || p.some(n => !(n >= 0 && n <= 255))) return false;
  return p[0] === 10 || p[0] === 127 || (p[0] === 192 && p[1] === 168) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
    (p[0] === 169 && p[1] === 254) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127);
}
// A hostile website can point its own name at this address ("DNS rebinding"). Home names never look like that:
// a number, a plain computer name, or a name ending in .local / .lan / .home and the like.
function homeName(host) {
  let h;
  try { h = new URL('http://' + host).hostname.toLowerCase(); } catch (e) { return false; }
  return /^[\d.]+$/.test(h) || h[0] === '[' || !h.includes('.') || /\.(local|localhost|lan|home|internal|home\.arpa)$/.test(h) || (!!PUBLIC_HOST && h === PUBLIC_HOST);
}
const buckets = new Map(); // address -> { at, n, look }
setInterval(() => buckets.clear(), 60000).unref();
function tooMany(req, pathname) { // per device and minute: plenty for a party, not for a flood
  if (PUBLIC_HOST) return false; // behind a proxy everyone shares one address
  const ip = req.socket.remoteAddress, b = buckets.get(ip) || { n: 0, look: 0 };
  buckets.set(ip, b);
  if (pathname === '/api/search' || pathname === '/api/resolve' || pathname === '/api/version') return ++b.look > 90; // these ask YouTube
  return ++b.n > 1500;
}
function refuse(req, pathname) { // -> status code, or 0 when welcome
  if (!ALLOW_PUBLIC && !homeAddress(req.socket.remoteAddress)) return 403;
  if (!homeName(req.headers.host || '')) return 403;
  if (req.method !== 'GET' && req.method !== 'HEAD') { // commands only from Kantahan's own pages, not from other websites
    const o = req.headers.origin, site = req.headers['sec-fetch-site'];
    let from = null;
    if (o) { try { from = new URL(o).host; } catch (e) { from = ''; } }
    if (from !== null && from !== String(req.headers.host).toLowerCase() && !(PUBLIC_HOST && from.split(':')[0] === PUBLIC_HOST)) return 403;
    if (site && site !== 'same-origin' && site !== 'none') return 403;
  }
  return tooMany(req, pathname) ? 429 : 0;
}

const server = http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, 'http://x'); decodeURIComponent(url.pathname); } catch (e) { res.writeHead(400); return res.end(); }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'self'"); // other sites can't put Kantahan inside their page
  const no = refuse(req, url.pathname);
  if (no) return json(res, no, { error: no === 429 ? 'Sandali lang, masyadong mabilis.' : 'Para sa home network lang.' });
  if (url.pathname.startsWith('/api/')) {
    return handleApi(req, res, url).catch(e => { console.error(e); try { json(res, 500, { error: e.message }); } catch (_) { /* ignore */ } });
  }
  if (url.pathname === '/app/Kantahan.apk') {
    return serveFile(req, res, APK_FILE, 'application/vnd.android.package-archive', 'no-cache');
  }
  if (url.pathname.startsWith('/media/')) {
    scanLocal();
    const f = localById.get(url.pathname.slice(7));
    if (!f) { res.writeHead(404); return res.end(); }
    return serveFile(req, res, path.join(MEDIA_DIR, f.rel), f.mime, 'max-age=3600');
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  serveStatic(req, res, url.pathname);
});

server.headersTimeout = 15000;   // slow or half-open requests are dropped
server.requestTimeout = 30000;
server.maxConnections = 400;
const open = new Map(); // address -> open connections
server.on('connection', s => {
  const ip = s.remoteAddress, n = (open.get(ip) || 0) + 1;
  open.set(ip, n);
  s.on('close', () => { const k = open.get(ip) - 1; if (k > 0) open.set(ip, k); else open.delete(ip); });
  if (n > 60 && !PUBLIC_HOST) s.destroy(); // one device never needs this many
});

server.listen(PORT, process.env.HOST || '0.0.0.0', () => {
  const urls = lanUrls();
  console.log('\n  🎤  Kantahan is running!\n');
  console.log('  Phones / PCs (remote):  ' + urls.join('  |  '));
  console.log('  TV screen:              ' + urls[0] + '/tv');
  console.log('  Your own song files:    ' + MEDIA_DIR + '\n');
});
