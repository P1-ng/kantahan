/* Kantahan TV screen. Plain ES5 on purpose so older smart-TV browsers can run it. */
(function () {
  'use strict';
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
  function fitHd() {
    // sized in real screen pixels: on a scaled display (e.g. 125%, common on TVs) CSS pixels are bigger,
    // and YouTube would otherwise see a larger player and pick a higher quality than chosen
    var q = qualitySpec(), dpr = window.devicePixelRatio || 1, w = Math.round(q[0] / dpr), h = Math.round(q[1] / dpr);
    var root = document.documentElement.style;
    root.setProperty('--hd-w', w + 'px');
    root.setProperty('--hd-h', h + 'px');
    root.setProperty('--hd-scale', String(Math.min(window.innerWidth / w, window.innerHeight / h)));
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
  if (!MIRROR) {
    document.documentElement.className += ' hd';
    fitHd();
    window.addEventListener('resize', fitHd);
  }

  // ------------------------------------------------------------ helpers
  function api(path, body) {
    return fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {})
      .then(function (r) { return r.json(); });
  }
  function show(el, on) { el.classList[on ? 'remove' : 'add']('hidden'); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function toast(msg) {
    var t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.classList.remove('show'); }, 3500);
  }

  // ------------------------------------------------------------ join info + QR
  api('/api/info').then(function (info) {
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
  function findSong(no, cb) {
    if (songByNo[no] !== undefined) { cb(songByNo[no]); return; }
    api('/api/song?no=' + no).then(function (r) { songByNo[no] = r.song || null; cb(songByNo[no]); }, function () { cb(undefined); });
  }

  // ------------------------------------------------------------ live state
  function connect() {
    var es = new EventSource('/api/events?role=' + (MIRROR ? 'mirror' : 'tv'));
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
    else if (!started && s.leader === undefined && MIRROR && s.tvs > 0) start(); // older server
    if (!started) return;
    var np = s.nowPlaying;
    if (!np) { stopAll(); current = null; show($('idle'), true); hideBanner(); stopQrCycle(); show($('cornerQr'), false); placeKantaBtn(); return; }
    show($('cornerQr'), true); // the waiting screen has the big QR; during songs keep a small one in the corner
    qrCycleFor(np.id);         // ...that slides in for 10 s at the start of each song, then every minute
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
  var QR_SHOW_MS = 10000, QR_HIDE_MS = 60000;
  var qrSong = null, qrTimer = null;
  function qrPeek() {
    var q = $('cornerQr');
    q.classList.remove('tucked');                 // slide in
    qrTimer = setTimeout(function () {
      q.classList.add('tucked');                  // slide out
      qrTimer = setTimeout(qrPeek, QR_HIDE_MS);
    }, QR_SHOW_MS);
  }
  function qrCycleFor(songId) {
    if (qrSong === songId) return;                // same song: keep the running cycle
    stopQrCycle();
    qrSong = songId;
    var q = $('cornerQr');
    q.classList.add('tucked');                    // start just off-screen so it slides in
    void q.offsetWidth;                           // (let the browser place it there first)
    qrPeek();
  }
  function stopQrCycle() { clearTimeout(qrTimer); qrTimer = null; qrSong = null; }

  function playItem(item) {
    current = item;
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
      // (two-argument then: a bug in the success path must not be mistaken for "YouTube search failed")
      api('/api/resolve?item=' + encodeURIComponent(item.id)).then(function (r) {
        if (!current || current.id !== item.id) return;
        if (candidates.length || askedMore === item.id) return; // the live state update already delivered the videos
        candidates = usable(r.videoIds);
        if (!candidates.length && r.videoIds && r.videoIds.length) { allRefused(); return; }
        if (!candidates.length) { toast(item.mode === 'original' ? 'Walang nahanap na video. Lilipat sa susunod…' : 'Walang karaoke version ang kantang ito. Subukan sa 🎶 Jam. Lilipat sa susunod…'); setTimeout(function () { reportEnd(item.id, false); }, 4500); return; }
        loadYt(startAt);
      }, function () {
        if (!current || current.id !== item.id || candidates.length) return;
        toast('Hindi ma-search ang YouTube. Lilipat…'); setTimeout(function () { reportEnd(item.id, false); }, 2500);
      });
    }
  }

  function loadYt(startAt) {
    var vid = candidates[candIdx];
    if (!vid) return;
    if (!ytReady) { ytQueuedLoad = vid; ytQueuedAt = startAt || 0; return; }
    if (!ytPlayer) {
      ytPlayer = new YT.Player('yt', {
        videoId: vid,
        // vq = quality hint; YouTube may ignore it and pick by screen size + internet speed
        playerVars: { autoplay: 1, controls: 0, rel: 0, modestbranding: 1, playsinline: 1, iv_load_policy: 3, fs: 0, disablekb: 1, vq: MIRROR ? 'default' : qualitySpec()[2], start: Math.floor(startAt || 0) },
        events: {
          onReady: function () {
            ytPlayerReady = true;
            applyVolume();
            if (pendingLoad) { var p = pendingLoad; pendingLoad = null; cueYt(p.vid, p.at); }
            else ytPlayer.playVideo();
          },
          onStateChange: function (e) {
            if (e.data === 1) {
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
            } else allBlocked = false;
            tryNextCandidate();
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
    toast('Hinahanap ang ibang bersyon na puwede rito…');
    api('/api/resolve?item=' + encodeURIComponent(item.id) + '&more=1&device=' + DEVICE + '&tried=' + encodeURIComponent(tried.join(','))).then(function (r) {
      if (!current || current.id !== item.id) return;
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
    toast(allBlocked && DEVICE === 'mobile' ? PHONE_REFUSED + ' Lilipat sa susunod…'
      : allBlocked ? '🚫 Hindi pinapayagan ng YouTube i-play ang kantang ito dito. Lilipat sa susunod…'
      : 'Walang ma-play na video. Lilipat sa susunod…');
    setTimeout(function () { reportEnd(id, false); }, 5000);
  }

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
    if (t !== null) api('/api/progress', { id: current.id, t: t, vid: current.type === 'yt' ? candidates[candIdx] : null, from: myId });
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
    show($('gate'), true);
    try { $('startBtn').focus(); } catch (e) { /* ignore */ }
  }
  function resumeWithSound() {
    show($('gate'), false);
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
      if (st === 2 && t > 1 && (!d || t < d - 2)) { if (!pausedSince) pausedSince = Date.now(); else if (Date.now() - pausedSince > 2000) askToResume(); }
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
    if (cmd === 'dropEnded') dropEndedEvents = true;
    return { item: current && current.title, candidates: candidates, candIdx: candIdx,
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
  function loadYtApi() {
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
    video.volume = v / 100;
    video.muted = mute;
    try {
      if (ytPlayer && ytPlayer.setVolume) {
        if (mute) ytPlayer.mute();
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
  function hideScore() { clearTimeout(scoreTimer); show($('score'), false); }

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
    try { var Ctx = window.AudioContext || window.webkitAudioContext; if (Ctx) { fanfare.ctx = new Ctx(); fanfare.ctx.resume(); } } catch (e) { /* ignore */ }
    loadYtApi();
    if (document.documentElement.requestFullscreen) { document.documentElement.requestFullscreen().catch(function () {}); }
    if (state) onState(state);
  }
  $('startBtn').addEventListener('click', function () { if (!started) start(); else resumeWithSound(); });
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
