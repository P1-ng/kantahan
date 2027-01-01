/* Kantahan TV screen. Plain ES5 on purpose so older smart-TV browsers can run it. */
(function () {
  'use strict';
  // YouTube refuses most music on pages opened by a bare number (127.0.0.1, 192.168.1.5) but plays the same video on a
  // page with a name. On this device itself "localhost" is that name, so always use it.
  if (location.hostname === '127.0.0.1') {
    location.replace('http://localhost' + (location.port ? ':' + location.port : '') + location.pathname + location.search);
    return;
  }
  var BY_NUMBER = /^[\d.]+$|^\[/.test(location.hostname);
  var $ = function (id) { return document.getElementById(id); };
  var state = null;
  var songByNo = {}; // number -> song, or null if there's no such number (asked one at a time: the list is too big for old TV browsers)
  var started = false;
  var ytReady = false, ytPlayer = null, ytQueuedLoad = null, ytQueuedAt = 0, ytPlayerReady = false, pendingLoad = null;
  var current = null;          // item currently loaded
  var candidates = [], candIdx = 0;
  // YouTube can refuse a song on phones but allow it on computers (the song's owner decides), so screens say
  // which kind they are when reporting a refusal, and skip videos already refused on their kind of device.
  var DEVICE = /Android|iPhone|iPad|iPod|Mobile|Silk|Kindle/i.test(navigator.userAgent) ? 'mobile' : 'desktop';
  if (BY_NUMBER) DEVICE = 'ip'; // refusals here say nothing about phones or computers in general
  var BLOCK_CODES = [100, 101, 150, 152, 153]; // YouTube player errors meaning "not allowed / not available here"
  var tried = [], askedMore = null, allBlocked = true, refusedHere = {};
  var endedFor = null;         // id we've already reported as finished
  var lastPaused = false;
  var bannerTimer = null, toastTimer = null, scoreTimer = null;
  var video = $('localVideo');
  // Lyrics mode (/tv?mirror=1): a muted copy that follows the main TV, for reading lyrics on a phone.
  // If no main TV is open, this screen takes over and plays with sound.
  var MIRROR = /[?&]mirror=1/.test(location.search);
  // Exactly one screen leads (sound, position, score); the server picks it: a TV page if one is open,
  // otherwise the first lyrics page. Every other screen follows it, muted.
  var myId = null, joinPos = null; // this screen's id; where the song was when it connected
  function leader() {
    if (!state) return !MIRROR;
    if (state.leader === undefined) return !MIRROR || !state.tvs; // older server without leader election
    return !!myId && state.leader === myId;
  }
  // start a song at the spot it's already at (joining mid-song), once
  function joinStart(itemId) {
    if (!joinPos || joinPos.id !== itemId) return 0;
    var t = joinPos.t + (state && state.paused ? 0 : (Date.now() - joinPos.local) / 1000);
    joinPos = null;
    return t > 3 ? t : 0;
  }

  // Video quality on the main TV (setting in the About popup: 480 / 720 / 1080, default 1080).
  // YouTube picks quality from the player's size, so the player is drawn at exactly that size and
  // scaled to fill the screen (see html.hd in tv.html). Lyrics screens on phones keep normal size to save data.
  // [player width, height in real pixels, YouTube quality name]. YouTube rounds up a step, so 480p uses a 360-high player.
  var QUALITY = { '480': [640, 360, 'large'], '720': [1280, 720, 'hd720'], '1080': [1920, 1080, 'hd1080'] };
  function qualitySpec() { return QUALITY[(state && state.settings && state.settings.quality) || '1080'] || QUALITY['1080']; }
  var appliedQuality = null;
  // Never more than 1080p, even on a 4K screen. Lyrics screens keep their own size (less data on phones) and are only
  // held back when they have more pixels than 1080p.
  function fitHd() {
    if (MIRROR) {
      var d = window.devicePixelRatio || 1, rw = window.innerWidth * d, rh = window.innerHeight * d, big = rw > 1920 || rh > 1080;
      document.documentElement.classList[big ? 'add' : 'remove']('hd');
      if (big) sizeHd(rw <= 1280 ? QUALITY['720'] : QUALITY['1080'], d);
      return;
    }
    // sized in real screen pixels: on a scaled display (e.g. 125%, common on TVs) CSS pixels are bigger,
    // and YouTube would otherwise see a larger player and pick a higher quality than chosen
    var q = qualitySpec();
    sizeHd(q, window.devicePixelRatio || 1);
    if (appliedQuality !== q[2]) {
      var changed = appliedQuality !== null;
      appliedQuality = q[2];
      try {
        if (ytPlayer && ytPlayer.setPlaybackQuality) ytPlayer.setPlaybackQuality(q[2]);
        // A running YouTube player keeps its quality; rebuild it at the same spot so the new size takes effect now
        if (changed && current && current.type === 'yt' && ytPlayerReady && candidates[candIdx]) {
          var t = ytPlayer.getCurrentTime ? ytPlayer.getCurrentTime() : 0;
          setTimeout(function () { rebuildPlayer(t + 1); }, 50);
        }
      } catch (e) { /* hint only */ }
    }
  }
  function sizeHd(q, dpr) {
    var w = Math.round(q[0] / dpr), h = Math.round(q[1] / dpr), root = document.documentElement.style;
    root.setProperty('--hd-w', w + 'px');
    root.setProperty('--hd-h', h + 'px');
    root.setProperty('--hd-scale', String(Math.min(window.innerWidth / w, window.innerHeight / h)));
  }
  if (!MIRROR) document.documentElement.className += ' hd';
  fitHd();
  window.addEventListener('resize', fitHd);

  // ------------------------------------------------------------ helpers
  function api(path, body) {
    return fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {})
      .then(function (r) { return r.json(); });
  }
  function show(el, on) { el.classList[on ? 'remove' : 'add']('hidden'); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function toast(msg, ms) {
    var t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.classList.remove('show'); }, ms || 3500);
  }
  var SKIP_MS = 6000; // how long "moving to the next song" messages stay up

  // ------------------------------------------------------------ join info + QR
  var ownWindow = false; // Windows app: it can open this screen in its own window, where songs always start by themselves
  api('/api/info').then(function (info) {
    ownWindow = !!info.window && location.hostname === 'localhost';
    if (BY_NUMBER) tryNames(info.names || []);
    var url = info.urls[0];
    $('joinUrl').textContent = url.replace(/^https?:\/\//, '');
    // big IP under the corner QR: let it wrap only before the ":port" (e.g. 192.168.100.16 / :8080)
    var host = url.replace(/^https?:\/\//, '').replace(/\/$/, '');
    var cq = $('cqUrl'), ci = host.lastIndexOf(':');
    cq.innerHTML = '';
    cq.appendChild(document.createTextNode(ci > 0 ? host.slice(0, ci) : host));
    if (ci > 0) { cq.appendChild(document.createElement('wbr')); cq.appendChild(document.createTextNode(host.slice(ci))); }
    if (window.QRCode) {
      $('qr').innerHTML = '';
      try { new window.QRCode($('qr'), { text: url, width: 512, height: 512, correctLevel: window.QRCode.CorrectLevel.M }); } catch (e) { /* keep mic */ }
      try { new window.QRCode($('qrSmall'), { text: url, width: 256, height: 256, correctLevel: window.QRCode.CorrectLevel.M }); } catch (e) { /* text URL still shows */ }
    }
  });
  // opened by number from another device: move to the host computer's name when this device can reach it
  function tryNames(names) {
    var done = false;
    names.forEach(function (n) {
      var base = 'http://' + n + (location.port ? ':' + location.port : '');
      fetch(base + '/api/ping').then(function (r) { return r.json(); }).then(function (r) {
        if (done || r.app !== 'kantahan' || (started && current)) return; // never interrupt a song
        done = true;
        location.replace(base + location.pathname + location.search);
      }).then(null, function () { /* this device doesn't know that name */ });
    });
  }
  function findSong(no, cb) {
    if (songByNo[no] !== undefined) { cb(songByNo[no]); return; }
    api('/api/song?no=' + no).then(function (r) { songByNo[no] = r.song || null; cb(songByNo[no]); }, function () { cb(undefined); });
  }

  // ------------------------------------------------------------ live state
  var es = null;
  function connect() {
    es = new EventSource('/api/events?role=' + (MIRROR ? 'mirror' : 'tv'));
    es.addEventListener('hello', function (e) {
      var h = JSON.parse(e.data);
      myId = h.id;
      joinPos = h.position ? { id: h.position.id, t: h.position.t, local: Date.now() } : null;
    });
    es.addEventListener('state', function (e) { onState(JSON.parse(e.data)); });
    es.addEventListener('progress', function (e) { followProgress(JSON.parse(e.data)); });
    es.addEventListener('added', function (e) { announceAdded(JSON.parse(e.data)); });
    es.addEventListener('removed', function (e) { announceRemoved(JSON.parse(e.data)); });
    es.addEventListener('catalog', function () { songByNo = {}; }); // new songs saved from a phone
    es.addEventListener('score', function (e) {
      var p = JSON.parse(e.data);
      if (started && !leader() && current && current.id === p.id) showScore(current, null, p.score);
    });
    es.addEventListener('cmd', function (e) {
      var c = JSON.parse(e.data);
      if (c.action === 'restart') restart();
      if (c.action === 'version') switchVersion(c);
      if (c.action === 'finish' && current && c.id === current.id) finishNow();
    });
    es.onerror = function () { /* EventSource reconnects on its own */ };
  }
  connect();

  function onState(s) {
    state = s;
    if (!MIRROR) fitHd(); // video quality setting may have changed
    renderNext();
    // A following screen is muted, and muted video may autoplay, so it skips the start button.
    if (!started && s.leader && myId && s.leader !== myId) start();
    else if (!started && soundAllowed) start(); // this screen may play sound without a click
    else if (!started && s.leader === undefined && MIRROR && s.tvs > 0) start(); // older server
    if (!started) return;
    var np = s.nowPlaying;
    if (!np) { stopAll(); current = null; show($('idle'), true); hideBanner(); stopQrCycle(); show($('cornerQr'), false); placeKantaBtn(); return; }
    show($('cornerQr'), true); // the waiting screen has the big QR; during songs keep a small one in the corner
    qrCycleFor(np.id);         // ...that slides in for 10 s at the start of each song, and again with the score
    placeKantaBtn();
    if (!current || current.id !== np.id) { hideScore(); playItem(np); }
    else if (np.type === 'yt' && (!candidates.length) && np.videoIds && np.videoIds.length && askedMore !== np.id) {
      candidates = usable(np.videoIds); candIdx = 0;
      if (candidates.length) loadYt(); else allRefused();
    }
    if (s.paused !== lastPaused) { lastPaused = s.paused; applyPause(); }
    applyVolume();
  }

  // "Juan added Multo": shown in the corner ticker while a song plays (away from the lyrics), or as a toast when idle
  var flashTimer = null, flashing = false;
  function announceAdded(a) {
    if (a.position === 0) return; // it starts right away; the banner shows who's singing
    flashNotice('➕ <b>' + esc(a.singer) + '</b> nagdagdag: ' + esc(a.title) + ' <span style="color:var(--accent)">(#' + a.position + ' sa pila)</span>');
  }
  // "Juan removed Multo (added by Maria)": same small corner notice
  function announceRemoved(r) {
    var who = r.by ? '<b>' + esc(r.by) + '</b> tinanggal: ' : 'Tinanggal sa pila: ';
    var added = r.singer && r.singer !== r.by ? ' <span style="color:var(--muted)">(idinagdag ni ' + esc(r.singer) + ')</span>' : '';
    flashNotice('🗑 ' + who + (r.mode === 'original' ? '🎶 ' : '') + esc(r.title) + added);
  }
  // corner ticker while a song plays (away from the lyrics), or a toast on the waiting screen
  function flashNotice(html) {
    if (!current) { $('toast').innerHTML = html; $('toast').classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(function () { $('toast').classList.remove('show'); }, 5000); return; }
    var t = $('ticker');
    flashing = true; t.innerHTML = html; t.classList.add('flash'); show(t, true);
    clearTimeout(flashTimer);
    flashTimer = setTimeout(function () { flashing = false; t.classList.remove('flash'); renderNext(); }, 6000);
  }

  function renderNext() {
    var q = (state && state.queue) || [];
    show($('idleNext'), q.length > 0);
    var html = '';
    for (var i = 0; i < Math.min(q.length, 6); i++) html += '<li>' + esc(q[i].title) + ' <span>— ' + esc(q[i].singer) + '</span></li>';
    $('idleNextList').innerHTML = html;
    var t = $('ticker');
    if (flashing) return;
    if (state && state.nowPlaying && q.length) {
      t.innerHTML = 'Susunod: <b>' + esc(q[0].singer) + '</b> · ' + (q[0].mode === 'original' ? '🎶 ' : '') + esc(q[0].title) + (q.length > 1 ? ' (+' + (q.length - 1) + ' pa)' : '');
      show(t, true);
    } else show(t, false);
  }

  // ------------------------------------------------------------ playback
  // corner QR during a song: slides in from the right for 10 s when the song starts, slides out for 1 min,
  // then in again for 10 s, and so on, so it doesn't cover the lyrics the whole song
  var QR_SHOW_MS = 10000;
  var qrSong = null, qrTimer = null;
  function qrPeek() {
    var q = $('cornerQr');
    q.classList.remove('tucked');                 // slide in
    qrTimer = setTimeout(function () {
      q.classList.add('tucked');                  // slide out; it's back while the score shows
    }, QR_SHOW_MS);
  }
  function qrCycleFor(songId) {
    if (qrSong === songId) return;                // same song: it had its 10 seconds
    stopQrCycle();
    qrSong = songId;
    var q = $('cornerQr');
    q.classList.add('tucked');                    // start just off-screen so it slides in
    void q.offsetWidth;                           // (let the browser place it there first)
    qrPeek();
  }
  function stopQrCycle() { clearTimeout(qrTimer); qrTimer = null; qrSong = null; }
  function qrWithScore(on) {
    var q = $('cornerQr');
    if (on) clearTimeout(qrTimer);
    q.classList.toggle('onscore', on);            // in front of the score screen
    q.classList.toggle('tucked', !on);
  }

  function playItem(item) {
    current = item;
    clearTimeout(giveUpTimer); hideNotice();
    endedFor = null;
    lastPaused = !!state.paused;
    show($('idle'), false);
    showBanner(item);
    stopAll();
    if (item.type === 'local') {
      show($('yt'), false);
      video.style.display = 'block';
      show($('audioViz'), item.kind === 'audio');
      $('audioTitle').textContent = item.title + (item.artist ? ' — ' + item.artist : '');
      video.src = item.url;
      var at = joinStart(item.id);
      if (at) video.addEventListener('loadedmetadata', function seek() { video.removeEventListener('loadedmetadata', seek); video.currentTime = at; });
      video.volume = state.volume / 100;
      var p = video.play(); if (p && p.catch) p.catch(function () { toast('Pindutin ang OK para mag-play'); });
      return;
    }
    show($('yt'), true);
    tried = []; askedMore = null; allBlocked = true;
    candidates = usable(item.videoIds);
    candIdx = 0;
    var startAt = joinStart(item.id);
    if (candidates.length) loadYt(startAt);
    else if (item.videoIds && item.videoIds.length) allRefused(); // every known video was refused on this kind of device
    else {
      askVideos(item, startAt, 0);
    }
  }
  // the server looks the song up. A failed lookup (slow or dropped internet) is asked again; it doesn't mean "no video"
  var ASK_AGAIN = [3000, 6000, 10000, 15000];
  function askVideos(item, startAt, n) {
      // (two-argument then: a bug in the success path must not be mistaken for "YouTube search failed")
      api('/api/resolve?item=' + encodeURIComponent(item.id)).then(function (r) {
        if (!current || current.id !== item.id) return;
        if (r.error) { failed(); return; }
        if (candidates.length || askedMore === item.id) return; // the live state update already delivered the videos
        candidates = usable(r.videoIds);
        if (!candidates.length && r.videoIds && r.videoIds.length) { allRefused(); return; }
        if (!candidates.length) { toast(item.mode === 'original' ? 'Walang nahanap na video. Lilipat sa susunod…' : 'Walang karaoke version ang kantang ito. Subukan sa 🎶 Jam. Lilipat sa susunod…', SKIP_MS); giveUpTimer = setTimeout(function () { reportEnd(item.id, false); }, SKIP_MS); return; }
        loadYt(startAt);
      }, failed);
      function failed() {
        if (!current || current.id !== item.id || candidates.length) return;
        if (n < ASK_AGAIN.length) {
          toast('⏳ Mabagal ang internet, hinahanap pa ang kanta…', ASK_AGAIN[n] + 2000);
          setTimeout(function () { if (current && current.id === item.id && !candidates.length) askVideos(item, startAt, n + 1); }, ASK_AGAIN[n]);
          return;
        }
        checkNet(function (ok) {
          if (!current || current.id !== item.id || candidates.length) return;
          if (!ok) { waitForNet(function () { askVideos(item, startAt, 0); }); return; } // no internet: wait, don't burn through the queue
          toast('Hindi ma-search ang YouTube. Lilipat sa susunod…', SKIP_MS);
          giveUpTimer = setTimeout(function () { reportEnd(item.id, false); }, SKIP_MS);
        });
      }
  }

  // ------------------------------------------------------------ is the internet up?
  function checkNet(cb) {
    var done = false;
    function end(ok) { if (!done) { done = true; clearTimeout(t); cb(ok); } }
    var t = setTimeout(function () { end(false); }, 12000);
    if (navigator.onLine === false) { end(false); return; }
    fetch('https://www.youtube.com/generate_204', { mode: 'no-cors', cache: 'no-store' }).then(function () { end(true); }, function () { end(false); });
  }
  var waitingNet = false;
  function waitForNet(then) { // same song only: a new song starts its own wait
    var id = current && current.id;
    if (waitingNet) return;
    waitingNet = true;
    (function again() {
      if (!current || current.id !== id) { waitingNet = false; return; }
      toast('📡 Nawala ang internet. Itutuloy pagbalik…', 9000);
      setTimeout(function () {
        checkNet(function (ok) {
          if (!ok) { again(); return; }
          waitingNet = false;
          if (current && current.id === id) then();
        });
      }, 4000);
    })();
  }

  // ------------------------------------------------------------ how the current video is starting
  // play: it has really started · muted: started without sound to get past the browser's autoplay block
  var load = { since: 0 }, everPlayed = false, giveUpTimer = null;
  function freshLoad(startAt) {
    load = { since: Date.now(), at: startAt || 0, play: false, muted: false, autoBlocked: false, rebuilt: false, tapped: 0, frac: 0, moved: Date.now(), t: -1, checking: false, reloads: 0, waited: false };
  }
  // 🔁 Ibang version: the server dropped the video that was playing; restart the song with the next best one
  function switchVersion(c) {
    if (!current || current.id !== c.id || !started) return;
    clearTimeout(giveUpTimer); hideNotice(); hideScore();
    tried = []; askedMore = null; allBlocked = true; endedFor = null;
    candidates = usable(c.videoIds); candIdx = 0;
    show($('yt'), true);
    toast('🔁 Ibang version…');
    if (candidates.length) loadYt(); else allRefused();
  }
  // subtitles off: YouTube turns them on by itself on muted players, and when someone's account prefers them
  function captionsOff() {
    try { if (ytPlayer.setOption) ytPlayer.setOption('captions', 'track', {}); } catch (e) { /* not loaded */ }
    try { if (ytPlayer.unloadModule) { ytPlayer.unloadModule('captions'); ytPlayer.unloadModule('cc'); } } catch (e) { /* not loaded */ }
  }
  function onPlaying() {
    var first = !load.play;
    load.play = true; load.moved = Date.now(); everPlayed = true;
    if (tapShown) { tapShown = false; show($('gate'), false); }
    captionsOff();
    if (first && load.muted) setTimeout(applyVolume, 300); // running: now the sound (if the browser stops it, askToResume steps in)
  }
  // runs every second. Starts songs that YouTube only loaded (the red play logo), and is patient with slow internet
  function tendPlayer() {
    if (!started || !current || current.type !== 'yt' || !candidates[candIdx] || endedFor === current.id || waitingNet) return;
    var now = Date.now(), age = now - load.since;
    if (state && state.paused) { load.since += 1000; load.moved = now; return; }
    if (!ytReady) { // YouTube's own script hasn't arrived
      if (age > 8000) toast('⏳ Naglo-load ang YouTube… mabagal ang internet', 3000);
      if (now - apiAskedAt > 20000) loadYtApi();
      return;
    }
    if (!ytPlayerReady) {
      if (age > 8000) toast('⏳ Naglo-load… mabagal ang internet', 3000);
      if (age > 40000 && !load.rebuilt) rebuildKeep();
      return;
    }
    var st = ytPlayer.getPlayerState(), t = ytPlayer.getCurrentTime() || 0;
    var frac = ytPlayer.getVideoLoadedFraction ? ytPlayer.getVideoLoadedFraction() || 0 : 0;
    if (Math.abs(t - load.t) > 0.05 || frac > load.frac + 0.0005) load.moved = now; // playing, or at least still downloading
    if (st === 1 && Math.abs(t - load.t) > 0.05) load.good = t;
    load.t = t; load.frac = Math.max(frac, load.frac);
    var still = now - load.moved;
    if (load.play) { // it was playing: a stall is waited out and resumed at the same spot
      if (st !== 3 && st !== -1) return;
      if (still > 6000) toast('⏳ Naglo-load… mabagal ang internet', 3000);
      if (still > 25000) whenNet(function () {
        load.moved = Date.now();
        if (++load.reloads > 3) { allBlocked = false; tryNextCandidate(); }
        else { var r = load.reloads, at = load.good || load.at; rebuildPlayer(at); load.reloads = r; }
      });
      return;
    }
    if (st === 3) { // loading
      if (age > 8000) toast('⏳ Naglo-load… mabagal ang internet', 3000);
      if (still > 30000) whenNet(function () { allBlocked = false; tryNextCandidate(); });
      return;
    }
    // loaded but not started: press play for the user
    if (tapShown) { if (load.tapped && now - load.tapped > 20000) { load.tapped = 0; allBlocked = false; tapShown = false; show($('gate'), false); tryNextCandidate(); } return; }
    if (age > 1000) {
      if (age > 4000 || load.autoBlocked) { load.muted = true; try { ytPlayer.mute(); } catch (e) { /* ignore */ } } // browsers block sound, not video
      try { ytPlayer.playVideo(); } catch (e) { /* ignore */ }
    }
    if (age > 10000 && !load.rebuilt) { rebuildKeep(); return; }
    if (age > 18000 && leader()) {
      if (load.autoBlocked || !everPlayed) askToTap();
      else if (age > 30000) whenNet(function () { allBlocked = false; tryNextCandidate(); });
    }
  }
  // the internet is back: a stalled song reloads after a few seconds instead of the full wait
  window.addEventListener('online', function () { if (load.play && Date.now() - load.moved > 5000) load.moved = Math.min(load.moved, Date.now() - 20000); });
  function whenNet(fn) { // do it only if the internet is up; otherwise wait and reload this same video where it was
    if (load.checking) return;
    load.checking = true;
    var mine = load;
    checkNet(function (ok) {
      mine.checking = false;
      if (load !== mine || !current) return;
      if (ok) fn(); else waitForNet(function () { rebuildPlayer(mine.good || mine.at); });
    });
  }
  function rebuildKeep() { // a fresh player for the same video, once
    var old = load;
    rebuildPlayer(old.at);
    load.since = old.since; load.rebuilt = true; load.muted = old.muted; load.autoBlocked = old.autoBlocked;
  }
  // last resort: one tap (or OK on the remote) starts it, and the rest of the night's songs start by themselves
  var tapShown = false;
  function askToTap() {
    if (tapShown) return;
    tapShown = true;
    $('startBtn').textContent = '▶ Pindutin para tumugtog';
    $('gateHelp').textContent = 'Isang pindot lang (o OK sa remote). Ang mga susunod na kanta ay kusa nang tutugtog.';
    autoplayHelp();
    show($('gate'), true);
    try { $('startBtn').focus(); } catch (e) { /* ignore */ }
  }
  // how to let this site play on its own, for the browser in use
  function autoplayHelp() {
    var ua = navigator.userAgent, off = false;
    try { off = localStorage.getItem('kantahan.noAutoplayTip') === '1'; } catch (e) { /* ignore */ }
    if (off || /KantahanApp/.test(ua)) return;
    var how = /Edg\//.test(ua) ? 'Edge: i-click ang icon sa kaliwa ng address → Permissions for this site → Media autoplay → Allow.'
      : /OPR\//.test(ua) ? 'Opera: i-click ang icon sa kaliwa ng address → Site settings → Sound → Allow.'
      : /Firefox\//.test(ua) ? 'Firefox: i-click ang icon sa kaliwa ng address → Autoplay → Allow Audio and Video.'
      : /Chrome\//.test(ua) ? 'Chrome: i-click ang icon sa kaliwa ng address → Site settings → Sound → Allow.'
      : 'Payagan ang Autoplay o Sound para sa site na ito sa settings ng browser.';
    $('apHow').textContent = how;
    show($('apWindow'), ownWindow);
    show($('apHelp'), true);
  }
  $('apClose').addEventListener('click', function (e) {
    e.stopPropagation(); show($('apHelp'), false);
    try { localStorage.setItem('kantahan.noAutoplayTip', '1'); } catch (err) { /* ignore */ }
  });
  $('apWindow').addEventListener('click', function (e) {
    e.stopPropagation();
    api('/api/open-window', {}).then(function (r) {
      if (r.error) { toast(r.error); return; }
      try { es.close(); } catch (err) { /* ignore */ } // hand the stage over to the new window
      stopAll(); current = null; started = false;
      $('startBtn').textContent = '🎤 Dito na lang'; $('gateHelp').textContent = 'Bukas na ang TV screen sa Kantahan window. Puwede nang isara ang tab na ito.';
      show($('apHelp'), false);
      handedOver = true;
    });
  });
  var handedOver = false;

  // ------------------------------------------------------------ check the next song's video while this one plays
  // A tiny silent player off-screen: refused videos are weeded out before the singer is waiting on them.
  // (not on smart-TV browsers: many can run only one video at a time, and the song on stage would stop)
  var ONE_VIDEO = /Tizen|Web0S|WebOS|SMART-?TV|BRAVIA|AFT[A-Z]|\bTV\b|HbbTV|CrKey/i.test(navigator.userAgent);
  var pre = { id: null };
  function endPre() {
    clearTimeout(pre.timer);
    try { if (pre.player) pre.player.destroy(); } catch (e) { /* ignore */ }
    pre.player = null;
    $('preWrap').innerHTML = '';
  }
  function checkNextSong() {
    if (MIRROR || ONE_VIDEO || !ytReady || !leader() || !current || !state || state.paused) return;
    var nx = state.queue && state.queue[0], t = currentTime();
    if (pre.id && (!nx || nx.id !== pre.id)) { endPre(); pre = { id: null }; }
    if (!nx || nx.type !== 'yt' || !nx.videoIds || !nx.videoIds.length || pre.id === nx.id || t === null || t < 20) return;
    pre = { id: nx.id, tries: 0, more: false };
    preTry(nx);
  }
  function preTry(nx) {
    var mine = pre, vid = usable(nx.videoIds)[0];
    if (mine.tries++ > 5) return;
    if (!vid) {
      if (mine.more) return;
      mine.more = true;
      api('/api/resolve?item=' + encodeURIComponent(nx.id) + '&more=1&device=' + DEVICE + '&tried=').then(function (r) {
        if (pre === mine && r.videoIds && r.videoIds.length) preTry({ id: nx.id, query: nx.query, videoIds: r.videoIds });
      }, function () { /* the song itself will look again */ });
      return;
    }
    var d = document.createElement('div');
    $('preWrap').innerHTML = ''; $('preWrap').appendChild(d);
    mine.timer = setTimeout(function () { if (pre === mine) endPre(); }, 20000); // slow: proves nothing
    mine.player = new YT.Player(d, { width: 200, height: 113, videoId: vid, playerVars: { autoplay: 1, mute: 1, controls: 0, playsinline: 1, vq: 'small', origin: location.origin }, events: {
      onReady: function (e) { try { e.target.mute(); e.target.playVideo(); } catch (err) { /* ignore */ } },
      onStateChange: function (e) { if (e.data === 1 && pre === mine) { mine.ok = vid; endPre(); } },
      onError: function (e) {
        if (pre !== mine) return;
        endPre();
        if (BLOCK_CODES.indexOf(e.data) < 0) return;
        refusedHere[vid] = true;
        api('/api/blocked', { videoId: vid, device: DEVICE, code: e.data });
        preTry(nx);
      }
    } });
  }
  setInterval(function () { try { tendPlayer(); } catch (e) { /* player not ready */ } try { checkNextSong(); } catch (e) { /* later */ } }, 1000);
  setInterval(function () { if (load.play && ytPlayer && ytPlayerReady) captionsOff(); }, 5000);

  function loadYt(startAt) {
    var vid = candidates[candIdx];
    if (!vid) return;
    freshLoad(startAt);
    if (!ytReady) { ytQueuedLoad = vid; ytQueuedAt = startAt || 0; return; }
    if (!ytPlayer) {
      ytPlayer = new YT.Player('yt', {
        videoId: vid,
        // vq = quality hint; YouTube may ignore it and pick by screen size + internet speed
        playerVars: { autoplay: 1, controls: 0, origin: location.origin, rel: 0, modestbranding: 1, playsinline: 1, iv_load_policy: 3, fs: 0, disablekb: 1, vq: MIRROR ? 'default' : qualitySpec()[2], start: Math.floor(startAt || 0) },
        events: {
          onReady: function () {
            ytPlayerReady = true;
            applyVolume();
            if (pendingLoad) { var p = pendingLoad; pendingLoad = null; cueYt(p.vid, p.at); }
            else ytPlayer.playVideo();
          },
          onAutoplayBlocked: function () { load.autoBlocked = true; },
          onApiChange: function () { captionsOff(); },
          onStateChange: function (e) {
            if (e.data === 1) {
              onPlaying();
              postProgress(); // started / resumed / after a seek: tell mirrors right away
              try { if (!MIRROR && ytPlayer.setPlaybackQuality) ytPlayer.setPlaybackQuality(qualitySpec()[2]); } catch (err) { /* deprecated; may be ignored */ }
            }
            if (e.data !== 0 || !current) return;
            if (dropEndedEvents) return; // test switch: pretend YouTube never said "ended"
            // An "ended" in the first seconds means a broken/blocked video, not a finished song.
            var t = 0; try { t = ytPlayer.getCurrentTime(); } catch (err) { /* ignore */ }
            if (t < 15) { if (window.console) console.warn('Video ended after ' + t + 's, trying another'); allBlocked = false; tryNextCandidate(); }
            else reportEnd(current.id, true);
          },
          onError: function (e) {
            var vid = candidates[candIdx];
            if (window.console) console.warn('YouTube error ' + e.data + ' on video ' + vid + ' (' + DEVICE + ')');
            if (BLOCK_CODES.indexOf(e.data) >= 0 && vid) {
              refusedHere[vid] = true;
              api('/api/blocked', { videoId: vid, device: DEVICE, code: e.data }); // so this kind of device skips it next time
              tryNextCandidate();
              return;
            }
            allBlocked = false; // some other trouble: if it's the internet, wait and carry on with this same video
            whenNet(tryNextCandidate);
          }
        }
      });
    } else if (!ytPlayerReady) {
      pendingLoad = { vid: vid, at: startAt }; // player still loading; play this once it's ready
    } else {
      cueYt(vid, startAt);
    }
  }
  // throw away the YouTube player and make a new one (it then picks quality from the current player size)
  function rebuildPlayer(startAt) {
    try { if (ytPlayer && ytPlayer.destroy) ytPlayer.destroy(); } catch (e) { /* ignore */ }
    ytPlayer = null; ytPlayerReady = false; pendingLoad = null;
    if (!$('yt')) { var d = document.createElement('div'); d.id = 'yt'; $('ytWrap').appendChild(d); }
    loadYt(startAt);
  }

  function cueYt(vid, startAt) {
    if (startAt) ytPlayer.loadVideoById({ videoId: vid, startSeconds: startAt });
    else ytPlayer.loadVideoById(vid);
    applyVolume();
  }

  function tryNextCandidate() {
    if (candidates[candIdx] && tried.indexOf(candidates[candIdx]) < 0) tried.push(candidates[candIdx]);
    candIdx++;
    if (current && candIdx < candidates.length) { toast('Hindi ma-play ang video, susubukan ang iba…'); loadYt(); }
    else if (current) allRefused();
  }
  // videos for this song that this kind of device may still play
  function usable(ids) {
    var b = (state && state.blocked && state.blocked[DEVICE]) || [];
    return (ids || []).filter(function (v) { return b.indexOf(v) < 0 && !refusedHere[v]; });
  }
  var PHONE_REFUSED = '🚫 Hindi pinapayagan ng YouTube i-play ang kantang ito sa phone — i-play sa TV o PC.';
  // nothing left to try: the leading screen asks the server once for other uploads of the song, then gives up
  function allRefused() {
    var item = current;
    if (!item) return;
    if (!leader()) { toast(allBlocked && DEVICE === 'mobile' ? PHONE_REFUSED : 'Hindi ma-play dito ang video.'); return; }
    if (askedMore === item.id) { giveUp(item.id); return; }
    askedMore = item.id;
    toast('Hinahanap ang ibang bersyon na puwede rito…', 8000);
    api('/api/resolve?item=' + encodeURIComponent(item.id) + '&more=1&device=' + DEVICE + '&tried=' + encodeURIComponent(tried.join(','))).then(function (r) {
      if (!current || current.id !== item.id || askedMore !== item.id) return;
      var more = usable(r.videoIds);
      if (!more.length) { giveUp(item.id); return; }
      candidates = more; candIdx = 0;
      toast('May nahanap na ibang bersyon, sinusubukan…');
      loadYt();
    }, function () { if (current && current.id === item.id) giveUp(item.id); });
  }
  function giveUp(id) {
    try { if (ytPlayer && ytPlayer.stopVideo) ytPlayer.stopVideo(); } catch (e) { /* ignore */ }
    show($('yt'), false); // don't leave the previous song's picture up; the next song shows the player again
    toast(allBlocked && BY_NUMBER ? '🚫 Hinaharang ng YouTube ang kantang ito sa address na numero. Buksan ang TV screen sa mismong PC o phone na may Kantahan. Lilipat sa susunod…'
      : allBlocked && DEVICE === 'mobile' ? PHONE_REFUSED + ' Lilipat sa susunod…'
      : allBlocked ? '🚫 Hindi pinapayagan ng YouTube i-play ang kantang ito dito. Lilipat sa susunod…'
      : 'Walang ma-play na video. Lilipat sa susunod…', 9000);
    if (allBlocked && tried[0]) { // the owner allows it on YouTube itself only
      $('ytOpen').href = 'https://www.youtube.com/watch?v=' + tried[0];
      show($('ytOpen'), true);
    }
    giveUpTimer = setTimeout(function () { hideNotice(); reportEnd(id, false); }, 9000);
  }
  function hideNotice() { show($('ytOpen'), false); }
  $('ytOpen').addEventListener('click', function (e) { // opened on YouTube: wait here; ⏭ on the phone moves on
    e.stopPropagation();
    clearTimeout(giveUpTimer);
    toast('Binuksan sa YouTube. Pindutin ang ⏭ sa phone para sa susunod na kanta.', 9000);
  });

  // ------------------------------------------------------------ keep lyrics screens in sync with the TV
  function currentTime() {
    try {
      if (!current) return null;
      if (current.type === 'local') return video.currentTime;
      if (ytPlayer && ytPlayer.getCurrentTime && ytPlayer.getPlayerState() === 1) return ytPlayer.getCurrentTime();
    } catch (e) { /* ignore */ }
    return null;
  }
  // The main TV broadcasts which video it's on and where it is; lyrics screens (mirrors) copy it.
  function postProgress() {
    if (!leader() || !started || !current || (state && state.paused)) return;
    var t = currentTime();
    if (t !== null) api('/api/progress', { id: current.id, t: t, vid: current.type === 'yt' ? candidates[candIdx] : null, from: myId, device: DEVICE }).then(null, function () { /* sent again in 2 s */ });
  }
  setInterval(postProgress, 2000);

  var LAG = 0.15;     // rough network delay between the TV and a phone, in seconds
  var TOLERANCE = 0.8; // re-seek when the mirror drifts more than this
  function followProgress(p) {
    if (leader() || !current || current.id !== p.id) return;
    var target = p.t + LAG;
    // the TV may be on a different video than this screen picked (e.g. one was blocked); switch to the TV's
    // ...unless YouTube refused that video on this kind of device: then this screen can't show it (no loop)
    if (current.type === 'yt' && p.vid && candidates[candIdx] !== p.vid && !refusedHere[p.vid]) {
      var i = candidates.indexOf(p.vid);
      if (i < 0) { candidates.push(p.vid); i = candidates.length - 1; }
      candIdx = i;
      loadYt(target);
      return;
    }
    var t = currentTime();
    if (t === null || Math.abs(t - target) < TOLERANCE) return;
    if (current.type === 'local') video.currentTime = target;
    else if (ytPlayer && ytPlayer.seekTo) ytPlayer.seekTo(target, true);
  }

  // For troubleshooting from the browser console: kantahanDebug()
  // ---- end-of-song watchdog: YouTube's "ended" signal can get lost (seen in the Android app),
  // which used to leave the night stuck with no score and no next song. Check every second instead.
  var dropEndedEvents = false, lastT = -1, stuckSince = 0, pausedSince = 0;
  function askToResume() {
    pausedSince = 0;
    if (!$('gate').classList.contains('hidden')) return;
    $('startBtn').textContent = '🔊 Ituloy (may tunog)';
    $('gateHelp').textContent = 'Ang screen na ito na ang tutugtog ng kanta. Pindutin para ituloy nang may tunog.';
    if (current && current.type === 'yt' && load.muted) { // the browser refused the sound
      $('startBtn').textContent = '▶ Pindutin para tumugtog';
      $('gateHelp').textContent = 'Isang pindot lang (o OK sa remote). Ang mga susunod na kanta ay kusa nang tutugtog.';
      autoplayHelp();
    }
    show($('gate'), true);
    try { $('startBtn').focus(); } catch (e) { /* ignore */ }
  }
  function resumeWithSound() {
    if (tapShown) { load.tapped = Date.now(); load.muted = false; load.since = Date.now(); } // stays up only until the video runs
    show($('gate'), false);
    show($('apHelp'), false);
    applyVolume();
    try { if (current && current.type === 'local') video.play(); else if (ytPlayer && ytPlayer.playVideo) ytPlayer.playVideo(); } catch (e) { /* ignore */ }
  }
  setInterval(function () {
    if (!started || !current || !leader() || endedFor === current.id || (state && state.paused)) { stuckSince = 0; return; }
    try {
      if (current.type === 'local') {
        if (video.ended) reportEnd(current.id, true);
        else if (video.paused && video.currentTime > 1) askToResume(); // browser stopped it (e.g. sound blocked)
        return;
      }
      if (!ytPlayer || !ytPlayerReady || !ytPlayer.getPlayerState) return;
      var st = ytPlayer.getPlayerState(), t = ytPlayer.getCurrentTime(), d = ytPlayer.getDuration();
      if (st === 0 && t >= 15) { reportEnd(current.id, true); return; }       // ended, but the event never arrived
      // Leader but paused although nobody pressed pause: the browser blocked sound after this screen took over
      if (st === 2 && load.play && (!d || t < d - 2)) { if (!pausedSince) pausedSince = Date.now(); else if (Date.now() - pausedSince > 2000) askToResume(); }
      else pausedSince = 0;
      if (d > 30 && t >= d - 1.5 && Math.abs(t - lastT) < 0.05) {           // sitting at the very end, not moving
        if (!stuckSince) stuckSince = Date.now();
        else if (Date.now() - stuckSince > 3000) reportEnd(current.id, true);
      } else stuckSince = 0;
      lastT = t;
    } catch (e) { /* player not ready */ }
  }, 1000);

  // tell the server to move on; retry if the request doesn't get through
  function sendNext(id, reason, tries) {
    api('/api/next', { from: id, reason: reason }).then(null, function () {
      if ((tries || 0) < 5 && state && state.nowPlaying && state.nowPlaying.id === id) setTimeout(function () { sendNext(id, reason, (tries || 0) + 1); }, 2000);
    });
  }

  window.kantahanDebug = function (cmd) {
    if (cmd === 'seekEnd' && ytPlayer && ytPlayer.seekTo) ytPlayer.seekTo(ytPlayer.getDuration() - 3, true);
    if (cmd === 'seekMid' && ytPlayer && ytPlayer.seekTo) ytPlayer.seekTo(ytPlayer.getDuration() - 60, true);
    if (cmd === 'dropEnded') dropEndedEvents = true;
    return { load: load, pre: { id: pre.id, ok: pre.ok }, device: DEVICE, soundAllowed: soundAllowed, tapShown: tapShown, item: current && current.title, candidates: candidates, candIdx: candIdx,
      ytState: ytPlayer && ytPlayer.getPlayerState ? ytPlayer.getPlayerState() : null,
      ytTime: ytPlayer && ytPlayer.getCurrentTime ? ytPlayer.getCurrentTime() : null,
      quality: ytPlayer && ytPlayer.getPlaybackQuality ? ytPlayer.getPlaybackQuality() : null,
      available: ytPlayer && ytPlayer.getAvailableQualityLevels ? ytPlayer.getAvailableQualityLevels() : null,
      screen: window.innerWidth + 'x' + window.innerHeight + ' @' + (window.devicePixelRatio || 1) + 'x' };
  };

  window.onYouTubeIframeAPIReady = function () {
    ytReady = true;
    if (ytQueuedLoad && current) loadYt(ytQueuedAt);
  };
  var apiAskedAt = 0;
  function loadYtApi() {
    apiAskedAt = Date.now();
    var s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    document.head.appendChild(s);
  }

  video.addEventListener('ended', function () { if (current) reportEnd(current.id, true); });
  video.addEventListener('error', function () { if (current) { toast('Hindi ma-play ang file. Lilipat…'); var id = current.id; setTimeout(function () { reportEnd(id, false); }, 2000); } });

  function stopAll() {
    try { if (ytPlayer && ytPlayer.stopVideo) ytPlayer.stopVideo(); } catch (e) { /* ignore */ }
    if (!video.paused) video.pause();
    video.removeAttribute('src'); video.style.display = 'none';
    show($('audioViz'), false);
    show($('pausedBadge'), false);
  }
  // 🏁 from a phone: stop the song here, show the score (if turned on), then move to the next song
  function finishNow() {
    if (!current) return;
    try { if (current.type === 'local') video.pause(); else if (ytPlayer && ytPlayer.pauseVideo) ytPlayer.pauseVideo(); } catch (e) { /* ignore */ }
    if (leader()) reportEnd(current.id, true); // lyrics screens just pause; they get the score from the TV
  }

  function restart() {
    if (!current) return;
    if (current.type === 'local') { video.currentTime = 0; video.play(); }
    else if (ytPlayer && ytPlayer.seekTo) { ytPlayer.seekTo(0, true); ytPlayer.playVideo(); }
    showBanner(current);
  }
  function applyPause() {
    if (!current) return;
    show($('pausedBadge'), state.paused);
    if (current.type === 'local') { if (state.paused) video.pause(); else video.play(); }
    else if (ytPlayer && ytPlayer.pauseVideo) { if (state.paused) ytPlayer.pauseVideo(); else ytPlayer.playVideo(); }
  }
  function applyVolume() {
    var v = state ? state.volume : 80;
    var mute = !leader();
    var hush = mute || (load.muted && !load.play); // starting without sound first (see tendPlayer)
    video.volume = v / 100;
    video.muted = mute;
    try {
      if (ytPlayer && ytPlayer.setVolume) {
        if (hush) ytPlayer.mute();
        else { ytPlayer.setVolume(v); ytPlayer.unMute(); }
      }
    } catch (e) { /* ignore */ }
    show($('muteBadge'), mute && !!current);
  }

  // ------------------------------------------------------------ end of song + score
  function reportEnd(id, natural) {
    if (endedFor === id || !leader()) return;
    endedFor = id;
    var isJam = current && current.id === id && current.mode === 'original'; // 🎶 Jam songs aren't scored
    if (natural && !isJam && state && state.settings && state.settings.score) {
      showScore(current, function () { sendNext(id, 'ended'); });
    } else sendNext(id, natural ? 'ended' : 'unplayable');
  }

  function pickScore() {
    var r = Math.random();
    if (r < 0.08) return 100;
    return Math.round(72 + Math.pow(Math.random(), 0.6) * 27);
  }
  function scoreMessage(n) {
    if (n === 100) return '💯 PERFECT! Grand Champion!';
    if (n >= 95) return '🏆 Ang galing! Pang-concert na!';
    if (n >= 90) return '👏 Bravo! Palakpakan!';
    if (n >= 85) return '🔥 Ayos! Isa pa nga!';
    if (n >= 80) return '😄 Pwede na! Kanta pa!';
    return '🎤 Sige lang, practice pa!';
  }
  function showScore(item, done, fixedScore) {
    var target = fixedScore || pickScore();
    if (!fixedScore && leader() && item) api('/api/score', { id: item.id, score: target }); // the other screens show the same number
    var el = $('scoreVal');
    $('scoreMsg').textContent = '';
    $('scoreSub').textContent = item ? item.singer + ' · ' + item.title : '';
    show($('score'), true);
    qrWithScore(true);
    hideBanner();
    var n = 0;
    var tick = setInterval(function () {
      n = Math.min(target, n + Math.max(1, Math.round((target - n) / 6)));
      el.textContent = n;
      if (n >= target) {
        clearInterval(tick);
        $('scoreMsg').textContent = scoreMessage(target);
        fanfare(target);
      }
    }, 45);
    clearTimeout(scoreTimer);
    scoreTimer = setTimeout(function () { clearInterval(tick); hideScore(); if (done) done(); }, 7000);
  }
  function hideScore() {
    clearTimeout(scoreTimer);
    if (!$('score').classList.contains('hidden')) qrWithScore(false);
    show($('score'), false);
  }

  function fanfare(n) {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext; if (!Ctx) return;
      var ctx = fanfare.ctx || (fanfare.ctx = new Ctx());
      var notes = n >= 90 ? [523, 659, 784, 1047, 784, 1047] : [523, 659, 784];
      for (var i = 0; i < notes.length; i++) {
        var o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'triangle'; o.frequency.value = notes[i];
        var t = ctx.currentTime + i * 0.14;
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
        o.connect(g); g.connect(ctx.destination); o.start(t); o.stop(t + 0.32);
      }
    } catch (e) { /* ignore */ }
  }

  // ------------------------------------------------------------ banner
  function showBanner(item) {
    $('bNum').textContent = (item.mode === 'original' ? '🎶 JAM ' : '') + (item.no ? '#' + item.no : (item.type === 'local' ? 'FILE' : 'YT'));
    $('bWho').textContent = '🎤 ' + item.singer;
    $('bWhat').textContent = item.title;
    var started = item.startedAt ? new Date(item.startedAt) : null;
    var hhmm = started ? started.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
    $('bBy').textContent = (item.artist || '') + (hhmm ? (item.artist ? ' · ' : '') + 'nagsimula ' + hhmm : '');
    var b = $('banner'); show(b, true); b.classList.remove('fade');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(function () { b.classList.add('fade'); }, 9000);
  }
  function hideBanner() { clearTimeout(bannerTimer); show($('banner'), false); }

  // ------------------------------------------------------------ start gate
  function start() {
    if (started) return;
    started = true;
    show($('gate'), false);
    show($('panelBtn'), true);
    placeKantaBtn();
    try { var Ctx = window.AudioContext || window.webkitAudioContext; if (Ctx) { if (!fanfare.ctx) fanfare.ctx = new Ctx(); fanfare.ctx.resume(); } } catch (e) { /* ignore */ }
    loadYtApi();
    if (document.documentElement.requestFullscreen) { document.documentElement.requestFullscreen().catch(function () {}); }
    if (state) onState(state);
  }
  // may this screen play sound without a click? (Kantahan's own window, the phone app, or a browser set to allow it)
  var soundAllowed = false;
  (function () {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext; if (!Ctx || MIRROR) return;
      var c = new Ctx(), tries = 0;
      (function look() {
        if (c.state === 'running') { soundAllowed = true; fanfare.ctx = c; if (state && myId && !started && !handedOver) onState(state); return; }
        if (++tries < 8) setTimeout(look, 150); else if (c.close && !started) c.close();
      })();
    } catch (e) { /* the start button does it */ }
  })();
  $('startBtn').addEventListener('click', function () {
    if (handedOver) { location.reload(); return; }
    if (!started) start(); else resumeWithSound();
  });
  if (MIRROR) {
    document.title = 'Kantahan Lyrics';
    $('startBtn').textContent = '🎬 Ipakita ang Lyrics';
    $('gateHelp').textContent = 'Walang ibang screen na tumutugtog ngayon, kaya dito tutugtog ang kanta (may tunog). Kapag may TV na, magiging muted lyrics view ito na sabay sa TV.';
  }

  // fullscreen button + back link: shown on tap / mouse move, hidden after a few seconds
  function isFull() { return document.fullscreenElement || document.webkitFullscreenElement; }
  function toggleFull() {
    var d = document.documentElement;
    if (isFull()) { (document.exitFullscreen || document.webkitExitFullscreen).call(document); return; }
    var req = d.requestFullscreen || d.webkitRequestFullscreen;
    if (req) { var p = req.call(d); if (p && p.catch) p.catch(function () { toast('Hindi suportado ang fullscreen dito'); }); }
  }
  $('fsBtn').addEventListener('click', function (e) { e.stopPropagation(); toggleFull(); });
  if (/KantahanApp/.test(navigator.userAgent)) $('fsBtn').style.display = 'none'; // the Android app is already fullscreen

  // ＋ Kanta: song picker slides in over the stage; the song keeps playing underneath
  function panelOpen() { return !$('panel').classList.contains('hidden'); }
  function openPanel() {
    var f = $('panelFrame');
    if (!f.getAttribute('src')) f.setAttribute('src', '/?embed=1');
    show($('panel'), true);
    show($('panelBack'), true);
    try { f.focus(); } catch (e) { /* ignore */ }
  }
  function closePanel() { show($('panel'), false); show($('panelBack'), false); try { $('startBtn').blur(); window.focus(); } catch (e) { /* ignore */ } }
  $('panelBtn').addEventListener('click', function (e) { e.stopPropagation(); openPanel(); });
  // keep ＋ Kanta on screen: under the corner QR while it shows, otherwise floating bottom-left
  // ＋ Kanta: its own box right above the corner QR during songs; floating bottom-left otherwise
  function placeKantaBtn() {
    var b = $('panelBtn'), qr = $('cornerQr');
    var portrait = window.matchMedia && window.matchMedia('(orientation: portrait)').matches;
    var corner = !qr.classList.contains('hidden') && !portrait;
    b.classList.toggle('corner', corner);
    b.classList.toggle('float', !corner);
  }
  window.addEventListener('resize', placeKantaBtn);
  if (MIRROR) document.documentElement.className += ' mirror';
  $('panelClose').addEventListener('click', function (e) { e.stopPropagation(); closePanel(); });
  // tapping anywhere outside the picker closes it, same as ✕ Isara
  $('panelBack').addEventListener('click', function (e) { e.stopPropagation(); closePanel(); });
  // the Android app's Back button: open / close the picker instead of leaving the TV screen (which would stop the song)
  window.kantahanBack = function () { if (panelOpen()) closePanel(); else openPanel(); return true; };
  var toolsTimer = null;
  function pokeTools() {
    var t = $('tools'); t.classList.add('on');
    clearTimeout(toolsTimer); toolsTimer = setTimeout(function () { t.classList.remove('on'); }, 3500);
  }
  document.addEventListener('mousemove', pokeTools);
  document.addEventListener('touchstart', pokeTools, { passive: true });
  document.addEventListener('click', pokeTools);
  // lyrics screen: the first tap anywhere goes fullscreen (browsers only allow it after a tap)
  if (MIRROR) {
    var tappedOnce = false;
    document.addEventListener('click', function (e) {
      if (tappedOnce || e.target.closest && e.target.closest('#tools, #gate')) return;
      tappedOnce = true;
      if (!isFull()) toggleFull();
    });
  }
  setTimeout(function () { try { $('startBtn').focus(); } catch (e) { /* ignore */ } }, 300);

  // ------------------------------------------------------------ TV remote keys
  var digits = '', npTimer = null;
  function renderNumpad() {
    show($('numpad'), digits.length > 0);
    $('npDigits').textContent = digits;
    var typed = digits;
    $('npMatch').textContent = '';
    if (typed.length >= 5) findSong(parseInt(typed, 10), function (s) {
      if (digits !== typed || s === undefined) return; // kept typing, or couldn't ask
      $('npMatch').textContent = s ? s.title + ' — ' + s.artist : 'Walang ganyang numero';
    });
    clearTimeout(npTimer);
    if (digits) npTimer = setTimeout(function () { digits = ''; renderNumpad(); }, 10000);
  }
  document.addEventListener('keydown', function (e) {
    var k = e.keyCode;
    if (handedOver) return;
    if (started && !$('gate').classList.contains('hidden') && (k === 13 || k === 32) && !digits) { e.preventDefault(); resumeWithSound(); return; }
    if (!started) { if (k === 13 || k === 32) { e.preventDefault(); start(); } return; }
    if (k === 70 && !digits) { toggleFull(); return; } // F key
    if ((k >= 48 && k <= 57) || (k >= 96 && k <= 105)) {
      if (digits.length < 6) digits += String(k >= 96 ? k - 96 : k - 48);
      renderNumpad(); e.preventDefault(); return;
    }
    if (k === 13 && digits) {
      var no = parseInt(digits, 10); digits = ''; renderNumpad();
      api('/api/queue', { type: 'catalog', no: no, singer: 'TV' }).then(function (r) {
        toast(r.error ? r.error : '✅ Nadagdag: ' + r.item.title);
      });
      e.preventDefault(); return;
    }
    if ((k === 8 || k === 10009 || k === 461 || k === 27) && digits) { digits = digits.slice(0, -1); renderNumpad(); e.preventDefault(); return; }
    // media keys: play/pause, stop/next
    if (k === 415 || k === 19 || k === 179 || k === 10252) { api('/api/control', { action: 'toggle' }); e.preventDefault(); return; }
    if (k === 417 || k === 176 || k === 413) { if (current) api('/api/next', { from: current.id }); e.preventDefault(); return; }
  });
})();
