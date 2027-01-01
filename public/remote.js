/* Kantahan remote (phones / PCs). */
(function () {
  'use strict';
  // On this device itself, use "localhost" instead of 127.0.0.1: YouTube refuses most music on pages opened by number.
  // Saved settings belong to the address, so the singer's name moves along (after the #, which is never sent anywhere).
  if (location.hostname === '127.0.0.1' && window.top === window) {
    var keep = '';
    try { keep = localStorage.getItem('kantahan.singer') || ''; } catch (e) { /* none saved */ }
    location.replace('http://localhost' + (location.port ? ':' + location.port : '') + location.pathname + location.search + (keep ? '#n=' + encodeURIComponent(keep) : ''));
    return;
  }
  if (location.hash.indexOf('#n=') === 0) {
    try { if (localStorage.getItem('kantahan.singer') === null) localStorage.setItem('kantahan.singer', decodeURIComponent(location.hash.slice(3))); } catch (e) { /* ignore */ }
    history.replaceState(null, '', location.pathname + location.search);
  }
  var $ = function (id) { return document.getElementById(id); };
  var state = null, catalog = { categories: [], songs: [] }, localFiles = [];
  var activeCat = 'all', toastTimer = null, catLang = {}, genreNames = {};
  var embedded = /[?&]embed=1/.test(location.search) || window.top !== window;
  if (embedded) document.body.classList.add('embedded');

  function api(path, body) {
    return fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {})
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || r.statusText); return j; }); });
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function norm(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }
  function toast(msg) {
    var t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2600);
  }
  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } }

  // ------------------------------------------------------------ singer name
  var singerInput = $('singer');
  singerInput.value = store('kantahan.singer') || '';
  function syncNameState() { document.body.classList.toggle('noname', !singerInput.value.trim()); }
  singerInput.addEventListener('input', function () {
    store('kantahan.singer', singerInput.value);
    if (singerInput.value.trim()) singerInput.classList.remove('need');
    syncNameState();
  });
  syncNameState();
  // keep the sticky tabs right under the header, whatever height it wraps to
  // (and the frozen search block right under the tabs)
  function fitTabs() {
    document.documentElement.style.setProperty('--top-h', document.querySelector('.top').offsetHeight + 'px');
    document.documentElement.style.setProperty('--tabs-h', document.querySelector('.tabs').offsetHeight + 'px');
  }
  window.addEventListener('resize', fitTabs); fitTabs();
  function singer() { return singerInput.value.trim(); }
  function askName() {
    singerInput.classList.add('need');
    window.scrollTo(0, 0);
    singerInput.focus();
    toast('✋ Ilagay muna ang pangalan mo sa itaas bago pumili ng kanta');
  }
  function clock(ms) {
    if (!ms) return '';
    return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  // ------------------------------------------------------------ tabs
  var tabs = document.querySelectorAll('.tab');
  var jamMode = false; // 🎶 Jam tab = the Kanta list, but queues the original recordings
  // the Jam tip shows for 5 seconds each time the Jam tab opens, then fades away (it sits in the frozen block)
  var jamNoteTimer = null;
  function showJamNote(on) {
    var n = $('jamNote');
    clearTimeout(jamNoteTimer);
    n.classList.remove('fading');
    n.classList.toggle('hidden', !on);
    if (on) jamNoteTimer = setTimeout(function () {
      n.classList.add('fading');
      jamNoteTimer = setTimeout(function () { n.classList.add('hidden'); n.classList.remove('fading'); }, 400);
    }, 5000);
  }
  var currentTab = null;
  function setTab(name) {
    currentTab = name;
    for (var i = 0; i < tabs.length; i++) {
      var on = tabs[i].getAttribute('data-tab') === name;
      tabs[i].classList.toggle('active', on);
      if (on) { // keep the chosen tab fully visible in the sideways-scrolling tab bar
        var bar = tabs[i].parentNode, l = tabs[i].offsetLeft - 16, r = tabs[i].offsetLeft + tabs[i].offsetWidth + 16 - bar.clientWidth;
        if (bar.scrollLeft > l) bar.scrollLeft = l; else if (bar.scrollLeft < r) bar.scrollLeft = r;
      }
    }
    var pane = name === 'jam' ? 'catalog' : name;
    ['catalog', 'youtube', 'fav', 'top', 'local'].forEach(function (n) { $('pane-' + n).classList.toggle('hidden', n !== pane); });
    if (name === 'fav') { renderFavs(); loadFavs(); }
    if (name === 'top') loadTop();
    var wasJam = jamMode;
    jamMode = name === 'jam';
    document.body.classList.toggle('jam', jamMode);
    showJamNote(jamMode);
    if (wasJam !== jamMode && catalog.songs.length) renderCatalog();
    $('pane-queue').classList.toggle('mobile-open', name === 'queue');
    if (name === 'local' && !localFiles.length) loadLocal(false);
    store('kantahan.tab', name);
    window.scrollTo(0, 0);
  }
  for (var i = 0; i < tabs.length; i++) tabs[i].addEventListener('click', function () { setTab(this.getAttribute('data-tab')); });

  // ------------------------------------------------------------ adding songs
  function enqueue(payload, next) {
    if (!singer()) { askName(); return Promise.resolve(); }
    payload.singer = singer();
    payload.next = !!next;
    return api('/api/queue', payload).then(function (r) {
      var name = (r.item.mode === 'original' ? '🎶 ' : '') + r.item.title;
      toast(r.position === 0 ? '▶ Tutugtog na: ' + name : (next ? '⏭ Susunod na: ' : '✅ #' + r.position + ' sa pila: ') + name);
    }).catch(function (e) { toast('❌ ' + e.message); });
  }
  // star = optional ⭐ toggle: { key, ref } (see the favorites section)
  function rowActs(attrs, star) {
    return '<div class="acts">' + (star ? starBtn(star.key, star.ref) : '') +
      '<button class="btn add" ' + attrs + ' data-next="0" title="Idagdag sa pila">＋</button>' +
      '<button class="btn next" ' + attrs + ' data-next="1" title="Ikanta agad (susunod)">⏭</button></div>';
  }

  // ------------------------------------------------------------ catalog
  var savedByYt = {}; // YouTube video id -> song number, for videos already in the Kanta list
  function loadCatalog() {
    return api('/api/catalog').then(function (c) {
    catalog = c;
    savedByYt = {};
    c.songs.forEach(function (s) { s._n = norm(s.title + ' ' + s.artist); if (s.yt) savedByYt[s.yt] = s.no; });
    c.categories.forEach(function (cat) { catLang[cat.id] = cat.lang || 'opm'; });
    if (activeCat !== 'all' && activeCat.indexOf('lang:') !== 0 && !c.categories.some(function (x) { return x.id === activeCat; })) activeCat = 'all';
    var keepGenre = $('genre').value;
    var chips = [{ id: 'all', name: 'Lahat', cls: 'lang' }, { id: 'lang:opm', name: '🇵🇭 Lahat ng OPM', cls: 'lang' }, { id: 'lang:en', name: '🌎 All English', cls: 'lang' }].concat(c.categories);
    $('catChips').innerHTML = chips.map(function (ch) {
      return '<button class="chip ' + (ch.cls || '') + (ch.id === activeCat ? ' active' : '') + '" data-cat="' + esc(ch.id) + '">' + esc(ch.name) + '</button>';
    }).join('');
    $('genre').innerHTML = '<option value="">Lahat ng genre</option>' + (c.genres || []).map(function (g) {
      return '<option value="' + esc(g.id) + '">' + esc(g.name) + '</option>';
    }).join('');
    $('genre').value = keepGenre;
    genreNames = {}; (c.genres || []).forEach(function (g) { genreNames[g.id] = g.name; });
    renderCatalog();
    if (ytResults.length) renderYt();
    }).catch(function () { $('catList').innerHTML = '<li class="empty">Hindi ma-load ang listahan.</li>'; });
  }
  loadCatalog();

  $('catChips').addEventListener('click', function (e) {
    var b = e.target.closest('.chip'); if (!b) return;
    activeCat = b.getAttribute('data-cat');
    var all = this.querySelectorAll('.chip');
    for (var i = 0; i < all.length; i++) all[i].classList.toggle('active', all[i] === b);
    renderCatalog();
  });
  var catTimer = null;
  $('catSearch').addEventListener('input', function () { clearTimeout(catTimer); catTimer = setTimeout(renderCatalog, 120); });
  $('genre').addEventListener('change', renderCatalog);

  function renderCatalog() {
    var q = $('catSearch').value.trim();
    var nq = norm(q), words = nq ? nq.split(' ') : [];
    var isNum = /^\d+$/.test(q);
    var genre = $('genre').value;
    var list = catalog.songs.filter(function (s) {
      if (activeCat.indexOf('lang:') === 0) { if ((s.lang || catLang[s.cat] || 'opm') !== activeCat.slice(5)) return false; }
      else if (activeCat !== 'all' && s.cat !== activeCat) return false;
      if (genre && s.g !== genre) return false;
      if (isNum) return String(s.no).indexOf(q) === 0;
      for (var i = 0; i < words.length; i++) if (s._n.indexOf(words[i]) < 0) return false;
      return true;
    });
    if (!list.length) {
      catShown = []; catDrawn = 0;
      $('catList').innerHTML = '<li class="empty">Walang nahanap' + (q ? ' para sa “' + esc(q) + '”. <br><button class="btn primary" id="toYt" style="margin-top:12px">I-search sa YouTube</button>' : '.') + '</li>';
      var b = $('toYt'); if (b) b.onclick = function () { $('ytSearch').value = q; setTab('youtube'); searchYt(); };
      return;
    }
    catShown = list; catDrawn = 0;
    $('catList').innerHTML = '';
    drawMore();
  }
  // the list can hold thousands of songs, so draw a page at a time as the person scrolls
  var catShown = [], catDrawn = 0, CAT_PAGE = 120;
  function drawMore() {
    if (catDrawn >= catShown.length) return;
    var part = catShown.slice(catDrawn, catDrawn + CAT_PAGE);
    catDrawn += part.length;
    $('catList').insertAdjacentHTML('beforeend', part.map(function (s) {
      var star = jamMode ? { key: 'c:' + s.no + ':o', ref: { type: 'catalog', no: s.no, version: 'original' } }
                         : { key: 'c:' + s.no, ref: { type: 'catalog', no: s.no } };
      return '<li class="row"><span class="no' + (jamMode ? ' jam' : '') + '">' + (jamMode ? '🎶' : '') + s.no + '</span><div class="info"><div class="t">' + esc(s.title) + '</div><div class="a">' + esc(s.artist) + (genreNames[s.g] ? ' · ' + esc(genreNames[s.g]) : '') + '</div></div>' +
        rowActs('data-no="' + s.no + '"', star) + '</li>';
    }).join(''));
  }
  window.addEventListener('scroll', function () {
    if ($('pane-catalog').classList.contains('hidden')) return;
    if (window.innerHeight + window.pageYOffset > document.documentElement.scrollHeight - 1500) drawMore();
  }, { passive: true });
  $('catList').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-no]'); if (!b) return;
    var p = { type: 'catalog', no: Number(b.getAttribute('data-no')) };
    if (jamMode) p.version = 'original';
    enqueue(p, b.getAttribute('data-next') === '1');
  });

  // ------------------------------------------------------------ YouTube
  var ytResults = [], ytAsked = ''; // ytAsked = the words these results were searched with
  $('ytForm').addEventListener('submit', function (e) { e.preventDefault(); searchYt(); });
  function searchYt() {
    var q = $('ytSearch').value.trim(); if (!q) return;
    $('ytList').innerHTML = '<li class="empty">Hinahanap…</li>';
    api('/api/search?q=' + encodeURIComponent(q) + '&karaoke=' + ($('ytKaraoke').checked ? '1' : '0')).then(function (r) {
      ytResults = r.results || []; ytAsked = q;
      renderYt();
    }).catch(function (e) { $('ytList').innerHTML = '<li class="empty">❌ ' + esc(e.message) + '</li>'; });
  }
  function renderYt() {
    if (!ytResults.length) { $('ytList').innerHTML = '<li class="empty">Walang resulta.</li>'; return; }
    $('ytList').innerHTML = ytResults.map(function (v, i) {
      var no = savedByYt[v.videoId];
      var save = no ? '<span class="saved">✓ Nasa Kanta na · #' + no + '</span>'
                    : '<button class="savebtn" data-save="' + i + '" type="button" title="I-save sa listahan ng Kanta">💾 I-save<span class="long"> sa Kanta</span></button>';
      return '<li class="row"><img class="thumb" loading="lazy" src="' + esc(v.thumb) + '" alt=""><div class="info"><div class="t">' + esc(v.title) +
        '</div><div class="a">' + esc(v.channel) + (v.duration ? ' · ' + esc(v.duration) : '') + '</div>' + save + '</div>' +
        rowActs('data-i="' + i + '"', { key: 'y:' + v.videoId, ref: { type: 'yt', videoId: v.videoId, title: v.title, channel: v.channel } }) + '</li>';
    }).join('');
  }

  // ---- save a YouTube result into the numbered Kanta list
  var saving = null;
  // "Multo - Cup of Joe (HQ Karaoke)" -> title "Multo", artist "Cup of Joe"
  function guessSong(raw) {
    var t = String(raw || '')
      .replace(/[\(\[\{][^\)\]\}]*[\)\]\}]/g, function (m) { return /karaoke|videoke|lyric|instrumental|minus ?one|\bhd\b|\bhq\b|4k|1080|720|version|official|audio|\bmv\b|sing ?along|cover|backing/i.test(m) ? ' ' : m; })
      .replace(/\b(karaoke|videoke|minus ?one|instrumental|lyrics?|sing ?along|hd|hq|4k|1080p|720p)\b/gi, ' ')
      .replace(/\s*\|\s*.*$/, '')
      .replace(/\s{2,}/g, ' ').replace(/^[\s\-–—:]+|[\s\-–—:]+$/g, '');
    var parts = t.split(/\s+[-–—]\s+/);
    if (parts.length >= 2) return { title: parts[0].trim(), artist: parts.slice(1).join(' - ').trim() };
    var by = t.split(/\s+by\s+/i);
    if (by.length === 2) return { title: by[0].trim(), artist: by[1].trim() };
    return { title: t.trim(), artist: '' };
  }
  function guessLang(s) {
    return /\b(ang|ng|mga|ko|mo|sa|ka|kita|ikaw|mahal|puso|pag|ibig|ako|tayo|kanta|pasko|buhay|bakit|kung|wala|sana|lang|na)\b/i.test(s) ? 'opm' : 'en';
  }
  function fillCats(lang) {
    var cats = catalog.categories.filter(function (c) { return c.id !== 'custom' && (c.lang || 'opm') === lang; });
    var cur = $('svCat').value || 'custom';
    $('svCat').innerHTML = '<option value="custom">💾 Mga Idinagdag</option>' + cats.map(function (c) {
      return '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>';
    }).join('');
    $('svCat').value = cats.some(function (c) { return c.id === cur; }) ? cur : 'custom';
  }
  function openSave(v) {
    saving = v;
    var g = guessSong(v.title);
    $('svT').value = g.title;
    $('svA').value = g.artist;
    $('svOrig').textContent = v.title + (v.channel ? ' · ' + v.channel : '');
    $('svThumb').src = v.thumb;
    $('svLang').value = guessLang(g.title + ' ' + g.artist);
    $('svG').innerHTML = '<option value="">— Walang genre —</option>' + (catalog.genres || []).map(function (x) {
      return '<option value="' + esc(x.id) + '">' + esc(x.name) + '</option>';
    }).join('');
    $('svCat').value = 'custom';
    fillCats($('svLang').value);
    $('saveModal').classList.remove('hidden');
    setTimeout(function () { $('svT').focus(); }, 50);
  }
  function closeSave() { $('saveModal').classList.add('hidden'); saving = null; }
  $('svLang').addEventListener('change', function () { fillCats(this.value); });
  $('svSwap').addEventListener('click', function () { var t = $('svT').value; $('svT').value = $('svA').value; $('svA').value = t; });
  $('svCancel').addEventListener('click', closeSave);
  $('saveModal').addEventListener('click', function (e) { if (e.target === this) closeSave(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && saving) closeSave(); });
  $('saveForm').addEventListener('submit', function (e) {
    e.preventDefault();
    if (!saving) return;
    var title = $('svT').value.trim();
    if (!title) { $('svT').focus(); return; }
    $('svOk').disabled = true;
    api('/api/catalog/add', {
      videoId: saving.videoId, title: title, artist: $('svA').value.trim(),
      lang: $('svLang').value, g: $('svG').value, cat: $('svCat').value, by: singer()
    }).then(function (r) {
      savedByYt[saving.videoId] = r.no;
      closeSave();
      renderYt();
      toast(r.existed ? 'Nasa Kanta na ito: #' + r.no : '💾 Na-save bilang #' + r.no + ' sa Kanta');
    }).catch(function (err) { toast('❌ ' + err.message); })
      .then(function () { $('svOk').disabled = false; });
  });

  $('ytList').addEventListener('click', function (e) {
    var s = e.target.closest('button[data-save]');
    if (s) { openSave(ytResults[Number(s.getAttribute('data-save'))]); return; }
    var b = e.target.closest('button[data-i]'); if (!b) return;
    var v = ytResults[Number(b.getAttribute('data-i'))];
    enqueue({ type: 'yt', videoId: v.videoId, title: v.title, channel: v.channel, search: ytAsked }, b.getAttribute('data-next') === '1');
  });

  // ------------------------------------------------------------ local files
  function loadLocal(refresh) {
    $('localList').innerHTML = '<li class="empty">Loading…</li>';
    api('/api/local' + (refresh ? '?refresh=1' : '')).then(function (r) { localFiles = r.files; renderLocal(); });
  }
  function renderLocal() {
    var words = norm($('localSearch').value).split(' ').filter(Boolean);
    var list = localFiles.filter(function (f) {
      var n = norm(f.title + ' ' + f.artist);
      for (var i = 0; i < words.length; i++) if (n.indexOf(words[i]) < 0) return false;
      return true;
    });
    if (!localFiles.length) { $('localList').innerHTML = '<li class="empty">Wala pang files. Ilagay ang iyong karaoke videos (mp4/webm/mp3) sa <b>media</b> folder ng server, pangalan na “Artist - Title.mp4”, tapos pindutin ang ↻.</li>'; return; }
    $('localList').innerHTML = list.map(function (f) {
      return '<li class="row"><span class="no">' + (f.kind === 'audio' ? '🎵' : '🎬') + '</span><div class="info"><div class="t">' + esc(f.title) + '</div><div class="a">' + esc(f.artist || 'Local file') + '</div></div>' +
        rowActs('data-f="' + esc(f.id) + '"', { key: 'f:' + f.id, ref: { type: 'local', fileId: f.id } }) + '</li>';
    }).join('');
  }
  $('localSearch').addEventListener('input', renderLocal);
  $('localRefresh').addEventListener('click', function () { loadLocal(true); });
  $('localList').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-f]'); if (!b) return;
    enqueue({ type: 'local', fileId: b.getAttribute('data-f') }, b.getAttribute('data-next') === '1');
  });

  // ------------------------------------------------------------ ⭐ favorites (saved on the server under the "Aawitin ni" name)
  var favItems = [], favKeys = {}, favFor = null, favTimer = null;
  function starBtn(key, ref) {
    var on = !!favKeys[key];
    return '<button class="btn star' + (on ? ' on' : '') + '" type="button" data-star="' + esc(key) + '" data-ref="' + esc(JSON.stringify(ref)) +
      '" title="' + (on ? 'Tanggalin sa Favorites' : 'Idagdag sa Favorites') + '">' + (on ? '★' : '☆') + '</button>';
  }
  function setFavs(items) {
    favItems = items || [];
    favKeys = {};
    favItems.forEach(function (r) { favKeys[r.key] = true; });
    // refresh every ⭐ already on screen
    var bs = document.querySelectorAll('button[data-star]');
    for (var i = 0; i < bs.length; i++) {
      var on = !!favKeys[bs[i].getAttribute('data-star')];
      bs[i].classList.toggle('on', on); bs[i].textContent = on ? '★' : '☆';
      bs[i].title = on ? 'Tanggalin sa Favorites' : 'Idagdag sa Favorites';
    }
    if (currentTab === 'fav') renderFavs();
  }
  function loadFavs() {
    var name = singer();
    favFor = name;
    if (!name) { setFavs([]); return Promise.resolve(); }
    return api('/api/favorites?singer=' + encodeURIComponent(name)).then(function (r) { if (favFor === name) setFavs(r.items); })
      .catch(function () { /* keep what we have */ });
  }
  singerInput.addEventListener('input', function () { // a different name = a different person's favorites
    clearTimeout(favTimer);
    favTimer = setTimeout(function () { loadFavs(); if (currentTab === 'top' && topWho === 'me') loadTop(); }, 600);
  });
  document.addEventListener('click', function (e) {
    var b = e.target.closest('button[data-star]'); if (!b) return;
    e.stopPropagation();
    if (!singer()) { askName(); return; }
    var key = b.getAttribute('data-star'), on = !favKeys[key], ref;
    try { ref = JSON.parse(b.getAttribute('data-ref')); } catch (err) { return; }
    var body = { singer: singer(), on: on, key: key };
    for (var k in ref) body[k] = ref[k];
    api('/api/favorites', body).then(function (r) {
      setFavs(r.items);
      toast(on ? '⭐ Idinagdag sa Favorites mo' : 'Tinanggal sa Favorites');
    }).catch(function (err) { toast('❌ ' + err.message); });
  }, true);

  // a saved song (favorite / most played) -> one list row
  function refPayload(r) {
    if (r.type === 'catalog') return { type: 'catalog', no: r.no, version: r.version === 'original' ? 'original' : undefined };
    if (r.type === 'yt') return { type: 'yt', videoId: r.videoId, title: r.title, channel: r.artist };
    return { type: 'local', fileId: r.fileId };
  }
  function refRow(r, list, i, sub) {
    var orig = r.version === 'original';
    var lead = r.type === 'catalog' ? '<span class="no' + (orig ? ' jam' : '') + '">' + (orig ? '🎶' : '') + r.no + '</span>'
      : r.type === 'yt' ? '<img class="thumb" loading="lazy" src="https://i.ytimg.com/vi/' + esc(r.videoId) + '/mqdefault.jpg" alt="">'
      : '<span class="no">🎬</span>';
    var s = catalog.songs.length && r.type === 'catalog' ? catalogByNoLookup(r.no) : null;
    var a = esc(r.artist || '') + (s && genreNames[s.g] ? ' · ' + esc(genreNames[s.g]) : '') + (r.type === 'yt' ? ' · YouTube' : '');
    var ref = r.type === 'catalog' ? { type: 'catalog', no: r.no, version: orig ? 'original' : undefined }
      : r.type === 'yt' ? { type: 'yt', videoId: r.videoId, title: r.title, channel: r.artist } : { type: 'local', fileId: r.fileId };
    return '<li class="row">' + lead + '<div class="info"><div class="t">' + esc(r.title) + '</div><div class="a">' + (sub || a) + '</div></div>' +
      rowActs('data-li="' + list + ':' + i + '"', { key: r.key, ref: ref }) + '</li>';
  }
  var byNo = null;
  function catalogByNoLookup(no) {
    if (!byNo || byNo._n !== catalog.songs.length) { byNo = { _n: catalog.songs.length }; catalog.songs.forEach(function (s) { byNo[s.no] = s; }); }
    return byNo[no] || null;
  }

  var favShown = [];
  function renderFavs() {
    var name = singer();
    $('favTitle').innerHTML = name ? '⭐ Mga paborito ni ' + esc(name) + ' <small>· ' + favItems.length + '</small>' : '⭐ Mga paborito';
    if (!name) { favShown = []; $('favList').innerHTML = '<li class="empty">Ilagay ang pangalan mo sa <b>Aawitin ni</b> sa itaas para makita ang favorites mo.</li>'; return; }
    var words = norm($('favSearch').value).split(' ').filter(Boolean);
    favShown = favItems.filter(function (r) {
      var n = norm(r.title + ' ' + r.artist + ' ' + (r.no || ''));
      for (var i = 0; i < words.length; i++) if (n.indexOf(words[i]) < 0) return false;
      return true;
    });
    if (!favItems.length) { $('favList').innerHTML = '<li class="empty">Wala ka pang favorites.<br>Pindutin ang <b>☆</b> sa tabi ng kanta sa Kanta, Jam o YouTube.</li>'; return; }
    if (!favShown.length) { $('favList').innerHTML = '<li class="empty">Walang nahanap.</li>'; return; }
    $('favList').innerHTML = favShown.map(function (r, i) { return refRow(r, 'fav', i); }).join('');
  }
  $('favSearch').addEventListener('input', renderFavs);

  // ------------------------------------------------------------ 🔥 most played (everyone, or just this singer)
  var topItems = [], topWho = 'all', topMin = 45;
  function loadTop() {
    if (topWho === 'me' && !singer()) { topItems = []; renderTop(); return; }
    api('/api/mostplayed' + (topWho === 'me' ? '?singer=' + encodeURIComponent(singer()) : '')).then(function (r) {
      topItems = r.items || []; topMin = r.minSeconds || 45; renderTop();
    }).catch(function (e) { $('topList').innerHTML = '<li class="empty">❌ ' + esc(e.message) + '</li>'; });
  }
  function shortDate(ms) {
    if (!ms) return '';
    var d = new Date(ms), now = new Date();
    if (d.toDateString() === now.toDateString()) return 'kanina ' + clock(ms);
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }
  function renderTop() {
    if (topWho === 'me' && !singer()) { $('topList').innerHTML = '<li class="empty">Ilagay ang pangalan mo sa <b>Aawitin ni</b> sa itaas para makita ang mga kanta mo.</li>'; return; }
    if (!topItems.length) {
      $('topList').innerHTML = '<li class="empty">Wala pang nakantang kanta' + (topWho === 'me' ? ' mo' : '') + '.<br>Lalabas dito ang mga kantang tumugtog nang ' + topMin + ' segundo pataas.</li>';
      return;
    }
    $('topList').innerHTML = topItems.map(function (r, i) {
      var sub = '<span class="plays">' + (i < 3 ? ['🥇', '🥈', '🥉'][i] + ' ' : '#' + (i + 1) + ' · ') + r.n + '× kinanta</span>' +
        (r.artist ? ' · ' + esc(r.artist) : '') + (r.last ? ' · ' + shortDate(r.last) : '');
      return refRow(r, 'top', i, sub);
    }).join('');
  }
  $('topChips').addEventListener('click', function (e) {
    var b = e.target.closest('.chip'); if (!b) return;
    topWho = b.getAttribute('data-who');
    var all = this.querySelectorAll('.chip');
    for (var i = 0; i < all.length; i++) all[i].classList.toggle('active', all[i] === b);
    loadTop();
  });

  // ＋ / ⏭ on a favorites or most-played row
  function onRefList(e) {
    var b = e.target.closest('button[data-li]'); if (!b) return;
    var p = b.getAttribute('data-li').split(':'), r = (p[0] === 'fav' ? favShown : topItems)[Number(p[1])];
    if (r) enqueue(refPayload(r), b.getAttribute('data-next') === '1');
  }
  $('favList').addEventListener('click', onRefList);
  $('topList').addEventListener('click', onRefList);
  loadFavs();

  // ------------------------------------------------------------ live state
  function connect() {
    var es = new EventSource('/api/events');
    es.addEventListener('state', function (e) { state = JSON.parse(e.data); renderState(); });
    es.addEventListener('catalog', function () { loadCatalog(); }); // someone saved a song to the Kanta list
  }
  connect();

  var PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>', PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.6v14H7zM13.4 5H17v14h-3.6z"/></svg>', ppIcon = null;
  $('verBtn').addEventListener('click', function () {
    var b = this, np = state && state.nowPlaying;
    if (!np || b.disabled) return;
    b.disabled = true;
    toast('🔁 Naghahanap ng ibang version…');
    api('/api/version', { id: np.id }).then(function () { toast('🔁 Ibang version na ang tumutugtog'); })
      .catch(function (e) { toast(e.message); })
      .then(function () { b.disabled = false; });
  });
  var lastDoneAt = null;
  function renderState() {
    var np = state.nowPlaying;
    // a song just finished: Most Played may have changed
    var doneAt = state.history[0] ? state.history[0].finishedAt : null;
    if (lastDoneAt !== null && doneAt !== lastDoneAt && currentTab === 'top') loadTop();
    lastDoneAt = doneAt || 0;
    $('npTitle').textContent = np ? (np.mode === 'original' ? '🎶 ' : '') + np.title : '—';
    $('npSub').textContent = np
      ? '🎤 ' + np.singer + (np.artist ? ' · ' + np.artist : '') + (np.startedAt ? ' · nagsimula ' + clock(np.startedAt) : '')
      : 'Walang tumutugtog. Pumili ng kanta!';
    var icon = np && !state.paused ? PAUSE : PLAY;
    if (ppIcon !== icon) { ppIcon = icon; $('ppBtn').innerHTML = icon; }
    // only songs Kantahan looked up have other versions (not your own files or an exact YouTube pick)
    $('verBtn').classList.toggle('hidden', !(np && np.type === 'yt' && np.query));
    $('volVal').textContent = state.volume;
    $('scoreToggle').checked = !!state.settings.score;
    $('tvStatus').textContent = state.tvs ? '· 📺 ' + state.tvs + ' TV online' : '· ⚠ walang TV na bukas';
    var c = $('qCount'); c.textContent = state.queue.length; c.classList.toggle('hidden', !state.queue.length);

    $('queueList').innerHTML = state.queue.length ? state.queue.map(function (it) {
      return '<li><div class="info" style="flex:1;min-width:0"><div class="who">🎤 ' + esc(it.singer) +
        (it.addedAt ? ' <span class="when">· idinagdag ' + clock(it.addedAt) + '</span>' : '') + '</div><div class="t" style="font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + (it.mode === 'original' ? '<span class="tag">🎶 Jam · </span>' : '') + esc(it.title) +
        '</div></div><div class="acts"><button data-q="up" data-id="' + it.id + '" title="Taas">↑</button> <button data-q="top" data-id="' + it.id + '" title="Susunod na">⤒</button> <button data-q="del" data-id="' + it.id + '" title="Tanggalin">✕</button></div></li>';
    }).join('') : '<li class="qempty">Walang nakapila.</li>';

    $('historyList').innerHTML = state.history.map(function (it, i) {
      return '<li class="row"><div class="info"><div class="t">' + (it.mode === 'original' ? '🎶 ' : '') + esc(it.title) + '</div><div class="a">🎤 ' + esc(it.singer) +
        (it.startedAt ? ' · ' + clock(it.startedAt) : it.finishedAt ? ' · ' + clock(it.finishedAt) : '') +
        '</div></div><button class="btn small" data-h="' + i + '">Ulitin</button></li>';
    }).join('') || '<li class="empty">Wala pa.</li>';
  }

  $('queueList').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-q]'); if (!b) return;
    var id = b.getAttribute('data-id'), act = b.getAttribute('data-q');
    if (act === 'del') { // the TV shows who took it out, so send this phone's name along
      api('/api/queue/remove', { id: id, by: singer() }).then(function (r) {
        if (r.removed) toast('🗑 Tinanggal sa pila: ' + (r.removed.mode === 'original' ? '🎶 ' : '') + r.removed.title);
      }).catch(function (err) { toast('❌ ' + err.message); });
    }
    else api('/api/queue/move', { id: id, to: act });
  });
  $('historyList').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-h]'); if (!b) return;
    var it = state.history[Number(b.getAttribute('data-h'))]; if (!it) return;
    if (it.no) enqueue(it.mode === 'original' ? { type: 'catalog', no: it.no, version: 'original' } : { type: 'catalog', no: it.no });
    else if (it.type === 'local') enqueue({ type: 'local', fileId: it.fileId });
    else enqueue({ type: 'yt', videoId: it.videoIds[0], title: it.title, channel: it.artist, search: it.search });
  });
  // Clear: tap once to arm, tap again within 4 s to clear. (No confirm() box: the phone app's WebView can't show one,
  // so it always answered "no" there.) The song playing now is not touched; ⏭ skips that one.
  var clearArmed = null;
  function disarmClear() { clearTimeout(clearArmed); clearArmed = null; var b = $('clearQueue'); b.textContent = 'Clear'; b.classList.remove('danger'); }
  $('clearQueue').addEventListener('click', function () {
    var b = this;
    if (!state || !state.queue || !state.queue.length) { disarmClear(); toast('Walang laman ang pila'); return; }
    if (!clearArmed) {
      b.textContent = 'Sigurado? Tap ulit'; b.classList.add('danger');
      clearArmed = setTimeout(disarmClear, 4000);
      return;
    }
    var n = state.queue.length;
    disarmClear();
    api('/api/queue/clear', {}).then(function () { toast('🗑 Binura ang ' + n + ' kanta sa pila'); })
      .catch(function (e) { toast('Hindi na-clear: ' + e.message); });
  });
  $('scoreToggle').addEventListener('change', function () { api('/api/settings', { score: this.checked }); });

  document.querySelector('.ctrls').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-act]'); if (!b || !state) return;
    var a = b.getAttribute('data-act');
    if (a === 'skip') { if (state.nowPlaying) api('/api/next', { from: state.nowPlaying.id }); }
    else if (a === 'finish') {
      if (!state.nowPlaying) return;
      api('/api/control', { action: 'finish' });
      toast(state.settings.score ? '🏁 Tinapos — ipapakita ang score' : '🏁 Tinapos ang kanta');
    }
    else if (a === 'volup') api('/api/control', { action: 'volume', delta: 10 });
    else if (a === 'voldown') api('/api/control', { action: 'volume', delta: -10 });
    else api('/api/control', { action: a });
  });

  // ------------------------------------------------------------ About (tap the logo)
  var nativeApp = window.KantahanNative; // only inside the Android app
  function abStatus(msg) { var s = $('abStatus'); s.textContent = msg; s.classList.remove('hidden'); }
  window.kantahanUpdateStatus = abStatus; // the Android app reports update progress here
  function openAbout() {
    $('abStatus').classList.add('hidden');
    $('abLinks').classList.add('hidden');
    $('abQuality').value = (state && state.settings && state.settings.quality) || '1080';
    $('abSongs').textContent = catalog.songs.length ? catalog.songs.length + ' (Kanta + Jam)' : '…';
    var v = null;
    try { if (nativeApp && nativeApp.version) v = nativeApp.version(); } catch (e) { /* not in the app */ }
    $('abVer').textContent = v ? 'Android app v' + v : 'Web';
    $('abSrv').textContent = location.host;
    api('/api/info').then(function (i) {
      var where = i.server === 'phone' ? 'Phone app' : 'PC / home server';
      $('abSrv').textContent = where + ' · ' + location.host;
      if (!v && i.server === 'phone') $('abVer').textContent = i.appVersion ? 'Web · server: phone app v' + i.appVersion : 'Web';
      if (i.songs) $('abSongs').textContent = i.songs + ' (Kanta + Jam)';
    }).catch(function () { /* keep the basics */ });
    if (!(nativeApp && nativeApp.checkForUpdates)) api('/api/update').then(function (u) { // what the daily check found
      if (!v) $('abVer').textContent = (u.kind === 'windows' ? 'Windows' : 'Home server') + ' v' + u.version;
      showUpdate(u);
    }).catch(function () { /* phone server */ });
    disarmForget(); showMemory();
    $('aboutModal').classList.remove('hidden');
  }
  // which video works for each song is remembered; clearing makes Kantahan look every song up again
  var forgetArmed = null;
  function showMemory() {
    api('/api/memory').then(function (r) { $('abMem').textContent = r.songs + ' kanta ang naaalala. Hindi kasama ang favorites, pila at mga na-save.'; }).catch(function () { /* keep the text */ });
  }
  function disarmForget() { clearTimeout(forgetArmed); forgetArmed = null; var b = $('abForget'); b.textContent = 'Burahin ang song memory'; b.classList.remove('danger'); }
  $('abForget').addEventListener('click', function () {
    if (!forgetArmed) { this.textContent = 'Sigurado? Tap ulit'; this.classList.add('danger'); forgetArmed = setTimeout(disarmForget, 4000); return; }
    disarmForget();
    api('/api/memory/clear', {}).then(function (r) { toast('🧹 Nabura ang memory ng ' + r.songs + ' kanta'); showMemory(); })
      .catch(function (e) { toast('❌ ' + e.message); });
  });
  function closeAbout() { $('aboutModal').classList.add('hidden'); }
  $('brandBtn').addEventListener('click', openAbout);
  $('abClose').addEventListener('click', closeAbout);
  $('aboutModal').addEventListener('click', function (e) { if (e.target === this) closeAbout(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeAbout(); });
  $('abReload').addEventListener('click', function () { location.reload(); });
  // shared setting: every TV screen switches right away
  $('abQuality').addEventListener('change', function () {
    var q = this.value;
    api('/api/settings', { quality: q }).then(function () { toast('🎞 Video quality ng TV: ' + q + 'p'); })
      .catch(function (e) { toast('❌ ' + e.message); });
  });
  $('abUpdate').addEventListener('click', function () {
    if (nativeApp && nativeApp.checkForUpdates) { // in the app: check now, install if newer (Android asks to confirm)
      abStatus('Hinahanap ang update…');
      nativeApp.checkForUpdates();
      return;
    }
    // in a browser: is the Kantahan on that PC / home server up to date?
    abStatus('Tinitingnan…');
    api('/api/update?check=1').then(function (u) {
      $('abLinks').classList.remove('hidden');
      if (!showUpdate(u)) abStatus(u.off ? 'Naka-off ang update check sa server na ito (v' + u.version + ').'
        : u.ok ? '✅ Pinakabago na ang Kantahan: v' + u.version : 'Hindi ma-check ngayon. Tingnan ang internet, tapos subukan ulit.');
    }).catch(askPhoneServer);
  });
  // -> true when there is a newer version; shows how to get it
  function showUpdate(u) {
    $('abInstall').classList.toggle('hidden', !(u.newer && u.canInstall));
    $('abPage').classList.toggle('hidden', !u.newer || u.canInstall);
    $('abPage').href = u.page;
    if (!u.newer) return false;
    $('abLinks').classList.remove('hidden');
    abStatus('🆕 May bagong version: v' + u.latest + ' (ngayon: v' + u.version + '). ' + (u.canInstall ? 'Hindi puputulin ang kanta; mag-a-update pagkatapos.'
      : u.kind === 'windows' ? 'I-update ito sa PC na may Kantahan.' : 'I-download ito at palitan ang files sa home server.'));
    return true;
  }
  $('abInstall').addEventListener('click', function () {
    var b = this;
    b.disabled = true;
    api('/api/update/install', {}).then(function () { abStatus('⬇ Nagda-download na. Tingnan ang maliit na Kantahan window sa PC.'); })
      .catch(function (e) { abStatus(e.message); }).then(function () { setTimeout(function () { b.disabled = false; }, 5000); });
  });
  function askPhoneServer() { // the server is the phone app: it updates itself
    fetch('/api/app/version').then(function (r) { return r.ok ? r.json() : null; }).then(function (v) {
      $('abLinks').classList.remove('hidden');
      $('abApk').classList.toggle('hidden', !v);
      abStatus(v ? 'Pinakabagong Android app dito: v' + v.versionName + '. Sa phone, i-download ito o buksan ang app para mag-update. I-reload ang page para sa pinakabagong bersyon ng web.'
                 : 'Walang Android app download sa server na ito. I-reload ang page para sa pinakabagong bersyon.');
    }).catch(function () { abStatus('Hindi ma-check ngayon.'); });
  }

  var lastTab = store('kantahan.tab');
  setTab(['youtube', 'jam', 'fav', 'top'].indexOf(lastTab) >= 0 ? lastTab : 'catalog');
})();
