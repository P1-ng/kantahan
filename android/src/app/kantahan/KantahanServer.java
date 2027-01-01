package app.kantahan;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArraySet;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Kantahan karaoke server - a Java port of server.js so a phone (or Android TV box) can be the host.
 * Plain Java (no Android APIs) so it can be tested on a desktop JVM too.
 */
public class KantahanServer {

    public interface Assets { InputStream open(String path) throws IOException; }
    public interface Log { void i(String msg); }

    private final int port;
    private final Assets assets;
    private final File dataDir, mediaDir;
    private final Log log;
    private volatile String publicUrl = null;

    private ServerSocket serverSocket;
    private volatile boolean running;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final ScheduledExecutorService timer = Executors.newScheduledThreadPool(2);
    private final Object lock = new Object();

    private final File customFile, stateFile, ytCacheFile;

    public KantahanServer(int port, Assets assets, File dataDir, File mediaDir, Log log) {
        this.port = port;
        this.assets = assets;
        this.dataDir = dataDir;
        this.mediaDir = mediaDir;
        this.log = log;
        this.customFile = new File(dataDir, "custom-songs.json");
        this.stateFile = new File(dataDir, "state.json");
        this.ytCacheFile = new File(dataDir, "yt-cache.json");
    }

    public int getPort() { return port; }
    public void setPublicUrl(String url) { publicUrl = url; }
    private volatile String appVersion = null; // e.g. "1.5 (26120303)", shown in the About popup
    public void setAppVersion(String v) { appVersion = v; }

    // =================================================================== lifecycle
    public synchronized void start() throws IOException {
        if (running) return;
        dataDir.mkdirs();
        mediaDir.mkdirs();
        loadCatalog();
        loadYtCache();
        loadState();
        loadStatsAndFavs();
        serverSocket = new ServerSocket();
        serverSocket.setReuseAddress(true);
        serverSocket.bind(new InetSocketAddress(port));
        running = true;
        Thread t = new Thread(this::acceptLoop, "kantahan-accept");
        t.setDaemon(true);
        t.start();
        timer.scheduleAtFixedRate(this::pingClients, 20, 20, TimeUnit.SECONDS);
        timer.scheduleAtFixedRate(buckets::clear, 60, 60, TimeUnit.SECONDS);
        log.i("Kantahan running on port " + port + "  " + lanUrls());
    }

    public synchronized void stop() {
        running = false;
        try { if (serverSocket != null) serverSocket.close(); } catch (IOException ignore) { }
        for (Client c : clients) c.close();
        clients.clear();
        saveStateNow();
        saveYtCacheNow();
        saveStatsNow(false);
        saveStatsNow(true);
        timer.shutdownNow();
        pool.shutdownNow();
    }

    public boolean isRunning() { return running; }

    /** True while a song is playing (the app waits before installing an update). */
    public boolean isBusy() {
        boolean screenOpen = leaderId() != null;
        synchronized (lock) { return nowPlaying != null && screenOpen; }
    }

    private void acceptLoop() {
        while (running) {
            try {
                Socket s = serverSocket.accept();
                pool.submit(() -> handle(s));
            } catch (IOException e) {
                if (running) log.i("accept failed: " + e.getMessage());
            }
        }
    }

    // =================================================================== helpers
    static String clean(Object o, int max) {
        String s = o == null ? "" : o.toString();
        s = s.replaceAll("[\\u0000-\\u001f]", " ").trim();
        return s.length() > max ? s.substring(0, max) : s;
    }

    static String normalize(String s) {
        if (s == null) return "";
        String n = Normalizer.normalize(s.toLowerCase(Locale.ROOT), Normalizer.Form.NFD).replaceAll("\\p{M}", "");
        return n.replaceAll("[^a-z0-9]+", " ").trim();
    }

    private static final SecureRandom RNG = new SecureRandom();
    static String newId() {
        byte[] b = new byte[6];
        RNG.nextBytes(b);
        StringBuilder sb = new StringBuilder();
        for (byte x : b) sb.append(String.format("%02x", x));
        return sb.toString();
    }

    static String readAll(InputStream in) throws IOException {
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
        return new String(bo.toByteArray(), StandardCharsets.UTF_8);
    }

    private Object readJsonFile(File f) {
        if (!f.isFile()) return null;
        try (InputStream in = new FileInputStream(f)) { return Json.parse(readAll(in)); }
        catch (Exception e) { log.i("could not read " + f.getName() + ": " + e.getMessage()); return null; }
    }

    private void writeJsonFile(File f, Object data) throws IOException {
        File tmp = new File(f.getPath() + ".tmp");
        try (OutputStream out = new FileOutputStream(tmp)) { out.write(Json.pretty(data).getBytes(StandardCharsets.UTF_8)); }
        if (!tmp.renameTo(f)) { f.delete(); if (!tmp.renameTo(f)) throw new IOException("rename failed"); }
    }

    private static long num(Object o, long dflt) {
        if (o instanceof Number) return ((Number) o).longValue();
        try { return o == null ? dflt : Long.parseLong(o.toString().trim()); } catch (NumberFormatException e) { return dflt; }
    }

    private static boolean isVideoId(Object o) { return o != null && o.toString().matches("[\\w-]{11}"); }

    // =================================================================== catalog
    private volatile Map<String, Object> catalog = Json.map("categories", new ArrayList<>(), "genres", new ArrayList<>(), "songs", new ArrayList<>());
    private volatile Map<Long, Map<String, Object>> catalogByNo = new HashMap<>();
    private Map<String, Object> baseCatalog; // from assets, parsed once
    private byte[] catalogGzip;              // /api/catalog, ready to send (thousands of songs, so built once)

    // Song numbers: the built-in list is 10001-20000, then carries on at 30001, because 20001-30000 belongs to
    // the songs people save themselves (custom-songs.json). Numbers never change once released.
    static long songNo(int i) { return i < 10000 ? 10001L + i : 20001L + i; }

    private synchronized byte[] catalogGzip() throws IOException {
        if (catalogGzip == null) {
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            try (java.util.zip.GZIPOutputStream gz = new java.util.zip.GZIPOutputStream(bo)) { gz.write(Json.stringify(catalog).getBytes(StandardCharsets.UTF_8)); }
            catalogGzip = bo.toByteArray();
        }
        return catalogGzip;
    }

    private synchronized void loadCatalog() {
        if (baseCatalog == null) {
            try (InputStream in = assets.open("catalog/songs.json")) { baseCatalog = Json.obj(Json.parse(readAll(in))); }
            catch (Exception e) { log.i("catalog missing: " + e.getMessage()); baseCatalog = Json.map("categories", new ArrayList<>(), "songs", new ArrayList<>()); }
        }
        List<Object> cats = new ArrayList<>(nz(Json.arr(baseCatalog.get("categories"))));
        List<Object> songs = new ArrayList<>();
        List<Object> base = nz(Json.arr(baseCatalog.get("songs")));
        for (int k = 0; k < base.size(); k++) {
            Map<String, Object> s = Json.obj(base.get(k)); // numbered in place: no second copy of a very long list
            s.put("no", songNo(k));
            songs.add(s);
        }
        Object raw = readJsonFile(customFile);
        List<Object> custom = raw instanceof List ? Json.arr(raw) : raw instanceof Map ? nz(Json.arr(Json.obj(raw).get("songs"))) : new ArrayList<>();
        if (!custom.isEmpty()) {
            boolean has = false;
            for (Object c : cats) if ("custom".equals(Json.obj(c).get("id"))) has = true;
            if (!has) cats.add(Json.map("id", "custom", "name", "💾 Mga Idinagdag", "lang", "mix"));
            for (int k = 0; k < Math.min(custom.size(), 10000); k++) {
                Map<String, Object> s = new LinkedHashMap<>();
                s.put("cat", "custom");
                s.putAll(Json.obj(custom.get(k)));
                s.put("no", (long) (20001 + k));
                songs.add(s);
            }
        }
        Map<Long, Map<String, Object>> byNo = new HashMap<>();
        for (Object o : songs) { Map<String, Object> s = Json.obj(o); byNo.put((Long) s.get("no"), s); }
        Object genres = baseCatalog.get("genres");
        catalog = Json.map("categories", cats, "genres", genres == null ? new ArrayList<>() : genres, "songs", songs);
        catalogByNo = byNo;
        catalogGzip = null;
        log.i("Catalog: " + songs.size() + " songs (" + custom.size() + " custom)");
    }

    private static List<Object> nz(List<Object> l) { return l == null ? new ArrayList<>() : l; }

    // =================================================================== local media files
    private static final Map<String, String> MEDIA_EXT = new HashMap<>();
    static {
        MEDIA_EXT.put(".mp4", "video/mp4"); MEDIA_EXT.put(".m4v", "video/mp4"); MEDIA_EXT.put(".webm", "video/webm");
        MEDIA_EXT.put(".mp3", "audio/mpeg"); MEDIA_EXT.put(".m4a", "audio/mp4"); MEDIA_EXT.put(".ogg", "audio/ogg"); MEDIA_EXT.put(".wav", "audio/wav");
    }
    private static final class LocalFile { String id, rel, title, artist, kind, mime; File file; }
    private volatile List<LocalFile> localFiles = new ArrayList<>();
    private volatile Map<String, LocalFile> localById = new HashMap<>();
    private volatile long localScannedAt = 0;

    private synchronized void scanLocal(boolean force) {
        if (!force && System.currentTimeMillis() - localScannedAt < 60000) return;
        List<LocalFile> out = new ArrayList<>();
        walk(mediaDir, 0, out);
        Collections.sort(out, (a, b) -> (a.artist + a.title).compareToIgnoreCase(b.artist + b.title));
        Map<String, LocalFile> m = new HashMap<>();
        for (LocalFile f : out) m.put(f.id, f);
        localFiles = out;
        localById = m;
        localScannedAt = System.currentTimeMillis();
    }

    private void walk(File dir, int depth, List<LocalFile> out) {
        if (depth > 6) return;
        File[] list = dir.listFiles();
        if (list == null) return;
        for (File f : list) {
            if (f.getName().startsWith(".")) continue;
            if (f.isDirectory()) { walk(f, depth + 1, out); continue; }
            String name = f.getName();
            int dot = name.lastIndexOf('.');
            if (dot < 0) continue;
            String ext = name.substring(dot).toLowerCase(Locale.ROOT);
            String mime = MEDIA_EXT.get(ext);
            if (mime == null) continue;
            LocalFile lf = new LocalFile();
            lf.file = f;
            lf.rel = mediaDir.toURI().relativize(f.toURI()).getPath();
            StringBuilder hex = new StringBuilder();
            for (byte x : lf.rel.getBytes(StandardCharsets.UTF_8)) hex.append(String.format("%02x", x));
            lf.id = hex.toString();
            String base = name.substring(0, dot).replace('_', ' ');
            int dash = base.indexOf(" - ");
            lf.artist = dash > 0 ? base.substring(0, dash).trim() : "";
            lf.title = dash > 0 ? base.substring(dash + 3).trim() : base.trim();
            lf.mime = mime;
            lf.kind = mime.substring(0, mime.indexOf('/'));
            out.add(lf);
        }
    }

    // =================================================================== YouTube
    private static final String BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
    private final Map<String, Object[]> searchCache = Collections.synchronizedMap(new LinkedHashMap<String, Object[]>(64, 0.75f, true) {
        @Override protected boolean removeEldestEntry(Map.Entry<String, Object[]> e) { return size() > 500; }
    });
    private Map<String, Object> ytCache = new LinkedHashMap<>();
    private final Object ytLock = new Object();
    private ScheduledFuture<?> ytSaveTask;

    private void loadYtCache() {
        Object o = readJsonFile(ytCacheFile);
        synchronized (ytLock) {
            ytCache = o instanceof Map ? Json.obj(o) : new LinkedHashMap<>();
            if (!(ytCache.get("__probe") instanceof Map)) ytCache.put("__probe", new LinkedHashMap<String, Object>());
        }
    }

    private void saveYtCacheSoon() {
        synchronized (ytLock) {
            if (ytSaveTask != null) ytSaveTask.cancel(false);
            ytSaveTask = timer.schedule(this::saveYtCacheNow, 1500, TimeUnit.MILLISECONDS);
        }
    }

    private void saveYtCacheNow() {
        try {
            String text;
            synchronized (ytLock) { text = Json.pretty(ytCache); }
            try (OutputStream out = new FileOutputStream(ytCacheFile)) { out.write(text.getBytes(StandardCharsets.UTF_8)); }
        } catch (IOException e) { log.i("save yt cache failed: " + e.getMessage()); }
    }

    private static String httpGet(String url, int timeoutMs) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(timeoutMs);
        c.setReadTimeout(timeoutMs);
        c.setRequestProperty("User-Agent", BROWSER_UA);
        c.setRequestProperty("Accept-Language", "en-US,en;q=0.9");
        c.setRequestProperty("Cookie", "CONSENT=YES+cb; SOCS=CAI");
        try {
            int code = c.getResponseCode();
            if (code >= 400) throw new IOException("YouTube " + code);
            try (InputStream in = c.getInputStream()) { return readAll(in); }
        } finally { c.disconnect(); }
    }

    private static String enc(String s) {
        try { return URLEncoder.encode(s, "UTF-8"); } catch (Exception e) { return s; }
    }

    private List<Map<String, Object>> ytSearchScrape(String q) throws IOException {
        String html = httpGet("https://www.youtube.com/results?search_query=" + enc(q) + "&sp=EgIQAQ%253D%253D", 30000);
        Set<String> seen = new HashSet<>();
        List<Map<String, Object>> out = parseVideos(html, seen);
        if (out.isEmpty()) { // crude fallback if YouTube changed its page layout
            Matcher m = Pattern.compile("\"videoId\":\"([\\w-]{11})\"").matcher(html);
            while (m.find() && out.size() < 10) {
                String id = m.group(1);
                if (!seen.add(id)) continue;
                // rough: the real title is unknown (the search words stand in), so karaoke picks never trust these
                out.add(Json.map("videoId", id, "title", q, "channel", "", "duration", "", "rough", true, "thumb", "https://i.ytimg.com/vi/" + id + "/mqdefault.jpg"));
            }
        }
        return out;
    }

    private List<Map<String, Object>> parseVideos(String html, Set<String> seen) {
        List<Map<String, Object>> out = new ArrayList<>();
        int a = html.indexOf("var ytInitialData");
        if (a >= 0) {
            int eq = html.indexOf('=', a);
            int b = html.indexOf(";</script>", eq);
            if (eq > 0 && b > eq) {
                try { collectVideos(Json.parse(html.substring(eq + 1, b).trim()), out, seen); } catch (Exception ignore) { /* layout changed */ }
            }
        }
        return out;
    }

    /** Search inside one channel (its own search box). No crude fallback: the titles must be real to be trusted. */
    @SuppressWarnings("unchecked")
    private List<Map<String, Object>> ytChannelSearch(String handle, String q) throws IOException {
        String key = "ch:" + handle + ":" + normalize(q);
        Object[] hit = searchCache.get(key);
        if (hit != null && System.currentTimeMillis() - (Long) hit[0] < 6 * 3600 * 1000L) return (List<Map<String, Object>>) hit[1];
        // handle = "@handle" or "UC…" channel ID (from channels.txt)
        String base = "https://www.youtube.com/" + (handle.startsWith("@") ? handle : "channel/" + handle);
        List<Map<String, Object>> results = parseVideos(httpGet(base + "/search?query=" + enc(q), 30000), new HashSet<String>());
        searchCache.put(key, new Object[]{System.currentTimeMillis(), results});
        return results;
    }

    private static String runsText(Object o) {
        Map<String, Object> m = Json.obj(o);
        if (m == null) return "";
        List<Object> runs = Json.arr(m.get("runs"));
        if (runs != null) {
            StringBuilder b = new StringBuilder();
            for (Object r : runs) { Object t = Json.obj(r) == null ? null : Json.obj(r).get("text"); if (t != null) b.append(t); }
            if (b.length() > 0) return b.toString();
        }
        Object st = m.get("simpleText");
        return st == null ? "" : st.toString();
    }

    private void collectVideos(Object o, List<Map<String, Object>> out, Set<String> seen) {
        if (o == null || out.size() >= 20) return;
        if (o instanceof List) { for (Object x : Json.arr(o)) collectVideos(x, out, seen); return; }
        Map<String, Object> m = Json.obj(o);
        if (m == null) return;
        Map<String, Object> vr = Json.obj(m.get("videoRenderer"));
        if (vr != null && vr.get("videoId") != null) {
            String id = vr.get("videoId").toString();
            Map<String, Object> length = Json.obj(vr.get("lengthText"));
            if (length != null && seen.add(id)) { // no lengthText = live stream
                String channel = "", channelId = "", channelHandle = "";
                Map<String, Object> owner = Json.obj(vr.get("ownerText"));
                if (owner != null) {
                    List<Object> runs = Json.arr(owner.get("runs"));
                    Map<String, Object> run0 = runs != null && !runs.isEmpty() ? Json.obj(runs.get(0)) : null;
                    if (run0 != null) {
                        channel = Json.str(run0.get("text"));
                        Map<String, Object> nav = Json.obj(run0.get("navigationEndpoint"));
                        Map<String, Object> browse = nav == null ? null : Json.obj(nav.get("browseEndpoint"));
                        if (browse != null && browse.get("browseId") != null) channelId = browse.get("browseId").toString();
                        if (browse != null) channelHandle = channelKey(Json.str(browse.get("canonicalBaseUrl"))); // "@acousticlounge"
                    }
                }
                out.add(Json.map("videoId", id, "title", runsText(vr.get("title")), "channel", channel == null ? "" : channel,
                        "channelId", channelId, "channelHandle", channelHandle,
                        "duration", length.get("simpleText") == null ? "" : length.get("simpleText").toString(),
                        "thumb", "https://i.ytimg.com/vi/" + id + "/mqdefault.jpg"));
            }
            return;
        }
        for (Object v : m.values()) collectVideos(v, out, seen);
    }

    @SuppressWarnings("unchecked")
    private List<Map<String, Object>> ytSearch(String q) throws IOException {
        String key = normalize(q);
        Object[] hit = searchCache.get(key);
        if (hit != null && System.currentTimeMillis() - (Long) hit[0] < 6 * 3600 * 1000L) return (List<Map<String, Object>>) hit[1];
        List<Map<String, Object>> raw = ytSearchScrape(q);
        // YouTube sometimes answers a burst of searches with a page we can't read (guessed results only): try once more
        if (allRough(raw)) {
            try { Thread.sleep(1500); } catch (InterruptedException ignore) { }
            List<Map<String, Object>> again = ytSearchScrape(q);
            if (!allRough(again) || raw.isEmpty()) raw = again;
        }
        List<Map<String, Object>> results = new ArrayList<>();
        for (Map<String, Object> r : raw) if (!blockedChannel(r)) results.add(r);
        if (allRough(results)) return results; // don't remember guesses: the next search should ask YouTube again
        searchCache.put(key, new Object[]{System.currentTimeMillis(), results});
        return results;
    }

    /** true when there are no results with real titles (empty, or only guessed ones) */
    private static boolean allRough(List<Map<String, Object>> rs) {
        for (Map<String, Object> r : rs) if (!Boolean.TRUE.equals(r.get("rough"))) return false;
        return true;
    }

    // =================================================================== channels.txt (bundled in the app's assets)
    // [priority]  karaoke: search these channels first, top to bottom, before the rest of YouTube
    // [blacklist] never used anywhere: YouTube tab results, karaoke picks, 🎶 Jam picks
    // One channel per line: a link, @handle or UC… channel ID.
    private static final Pattern HANDLE = Pattern.compile("(@[\\w.\\-]+)");
    private static final Pattern CHANNEL_ID = Pattern.compile("\\b(UC[\\w-]{22})\\b");

    /** any channel link / @handle / channel ID -> "@handle" (lowercase) or "UC…" ID; "" if none */
    static String channelKey(String s) {
        if (s == null) return "";
        s = s.trim().replaceAll("[?#].*$", "");
        Matcher m = HANDLE.matcher(s);
        if (m.find()) return m.group(1).toLowerCase(Locale.ROOT);
        m = CHANNEL_ID.matcher(s);
        return m.find() ? m.group(1) : "";
    }

    private volatile List<String> priorityChannels, blacklistChannels;
    private volatile String karaokeTag = "", originalTag = "";

    private synchronized void loadChannels() {
        if (priorityChannels != null) return;
        List<String> pri = new ArrayList<>(), black = new ArrayList<>();
        String text = "";
        try (InputStream in = assets.open("channels.txt")) { text = readAll(in); }
        catch (Exception e) { log.i("channels.txt not found: no priority or blacklisted channels"); }
        List<String> section = null;
        for (String line : text.split("\\r?\\n")) {
            line = line.trim();
            if (line.isEmpty() || line.startsWith("#")) continue;
            Matcher sec = Pattern.compile("^\\[\\s*(\\w+)\\s*\\]$").matcher(line);
            if (sec.find()) {
                String name = sec.group(1).toLowerCase(Locale.ROOT);
                section = "priority".equals(name) ? pri : "blacklist".equals(name) ? black : null;
                continue;
            }
            String k = channelKey(line);
            if (k.isEmpty() || section == null) { log.i("channels.txt: skipped \"" + line + "\""); continue; }
            if (!section.contains(k)) section.add(k);
        }
        // a short fingerprint of the lists: earlier song picks are looked up again whenever the file changes
        karaokeTag = Integer.toString(String.join(",", pri).concat("|").concat(String.join(",", black)).hashCode() & 0x7fffffff, 36);
        originalTag = Integer.toString(String.join(",", black).hashCode() & 0x7fffffff, 36);
        blacklistChannels = black;
        priorityChannels = pri;
        log.i("Channels: " + pri.size() + " priority, " + black.size() + " blacklisted (channels.txt)");
    }

    private boolean blockedChannel(Map<String, Object> r) {
        loadChannels();
        String id = Json.str(r.get("channelId")), handle = Json.str(r.get("channelHandle"));
        return (handle != null && blacklistChannels.contains(handle)) || (id != null && blacklistChannels.contains(id));
    }

    /** Read a video's YouTube page (not the video) to learn its best quality and whether it may play embedded. */
    /**
     * Embed permission comes from YouTube's oEmbed service first: 401 = the owner turned off playback on other
     * sites, 404 = the video is gone. It keeps answering when YouTube throttles full watch pages (HTTP 429).
     * A throttled or failed check is never remembered, so it is asked again later.
     */
    private Map<String, Object> probeVideo(String id) {
        synchronized (ytLock) {
            Map<String, Object> known = Json.obj(Json.obj(ytCache.get("__probe")).get(id));
            if (known != null && num(known.get("v"), 0) == 2 && System.currentTimeMillis() - num(known.get("at"), 0) < 30L * 24 * 3600 * 1000) return known;
        }
        boolean embed = true, sure = false;
        long best = 0;
        try {
            HttpURLConnection c = (HttpURLConnection) new URL("https://www.youtube.com/oembed?format=json&url=https://www.youtube.com/watch?v=" + id).openConnection();
            c.setConnectTimeout(15000);
            c.setReadTimeout(15000);
            try {
                int code = c.getResponseCode();
                if (code == 401 || code == 403 || code == 404) { embed = false; sure = true; }
                else if (code == 200) sure = true;
            } finally { c.disconnect(); }
        } catch (Exception ignore) { /* fall back to the watch page */ }
        if (embed) {
            try { // quality (and a second embed check) from the watch page, when YouTube serves it
                String html = httpGet("https://www.youtube.com/watch?v=" + id, 15000);
                Matcher m = Pattern.compile("\"qualityLabel\":\"(\\d+)p").matcher(html);
                boolean any = false;
                while (m.find()) { best = Math.max(best, Long.parseLong(m.group(1))); any = true; }
                if (html.contains("\"playableInEmbed\":false")) embed = false;
                if (any || html.contains("\"playableInEmbed\":true")) sure = true;
            } catch (Exception ignore) { /* throttled or offline: unknown */ }
        }
        Map<String, Object> info = Json.map("q", best, "embed", embed, "at", sure ? System.currentTimeMillis() : 0L, "v", 2L);
        if (sure) synchronized (ytLock) { Json.obj(ytCache.get("__probe")).put(id, info); }
        return info;
    }

    private static final Pattern KARAOKE_WORDS = Pattern.compile("karaoke|videoke|minus ?one|instrumental|lyrics|sing ?along", Pattern.CASE_INSENSITIVE);
    private static final Pattern KARAOKE_STRONG = Pattern.compile("karaoke|videoke", Pattern.CASE_INSENSITIVE);
    private static final Pattern NOT_ORIGINAL = Pattern.compile("karaoke|videoke|minus ?one|instrumental|backing track|cover|remix|8d|slowed|sped up|reverb|nightcore|tutorial|chords|reaction|live at|full album|playlist|nonstop|medley", Pattern.CASE_INSENSITIVE);
    private static final Pattern OFFICIAL = Pattern.compile("official", Pattern.CASE_INSENSITIVE);
    private final ConcurrentHashMap<String, CompletableFuture<List<String>>> resolving = new ConcurrentHashMap<>();

    private static double minutes(Object duration) { // "4:12" -> 4.2
        try {
            String[] p = String.valueOf(duration).split(":");
            if (p.length == 3) return Integer.parseInt(p[0]) * 60 + Integer.parseInt(p[1]) + Integer.parseInt(p[2]) / 60.0;
            if (p.length == 2) return Integer.parseInt(p[0]) + Integer.parseInt(p[1]) / 60.0;
        } catch (Exception ignore) { }
        return 0;
    }

    private static final Set<String> TITLE_NOISE = new HashSet<>(java.util.Arrays.asList(
            "official music video lyric lyrics audio hd hq 4k mv visualizer remastered remaster version with by ft feat the and of a".split(" ")));
    private static final Pattern LIVE = Pattern.compile("\\blive\\b|concert|perform", Pattern.CASE_INSENSITIVE);

    /** Does the video title name this song? missing -> big penalty; extra words (e.g. "Epilog", another song) -> small penalty each. */
    private static int titleFit(String videoTitle, String wantTitle, String wantArtist) {
        if (wantTitle == null || wantTitle.isEmpty()) return 0;
        String vt = " " + normalize(videoTitle) + " ";
        String song = normalize(wantTitle.replaceAll("\\([^)]*\\)", ""));
        if (song.isEmpty() || !vt.contains(" " + song + " ")) return 50;
        Set<String> known = new HashSet<>(java.util.Arrays.asList((song + " " + normalize(wantArtist)).split(" ")));
        int extra = 0;
        for (String w : vt.trim().split(" ")) if (!w.isEmpty() && !known.contains(w) && !TITLE_NOISE.contains(w) && !w.matches("\\d+")) extra++;
        return Math.min(extra, 6) * 3;
    }

    /** karaoke: prefer titles that say karaoke. original (🎶 Jam): prefer "official", avoid karaoke/covers/remixes/live/long videos. */
    private static int rankResult(Map<String, Object> r, int i, String mode, String wantTitle, String wantArtist) {
        String title = Json.str(r.get("title"));
        if (title == null) title = "";
        int fit = titleFit(title, wantTitle, wantArtist);
        if ("original".equals(mode)) {
            int longPenalty = minutes(r.get("duration")) > 9 ? 30 : 0;
            int live = LIVE.matcher(title).find() ? 15 : 0;
            return (NOT_ORIGINAL.matcher(title).find() ? 40 : 0) + (OFFICIAL.matcher(title).find() ? 0 : 8) + longPenalty + live + fit + i;
        }
        return (KARAOKE_STRONG.matcher(title).find() ? 0 : KARAOKE_WORDS.matcher(title).find() ? 5 : 20) + (fit >= 50 ? 50 : 0) +
                (GUIDE_VOCAL.matcher(title).find() ? 15 : 0) + i;
    }

    // Karaoke picks must be real karaoke videos (lyrics on screen): the title has to say so, and
    // tutorials, lessons, chords, piano/guitar covers and plain instrumentals are never used.
    private static final Pattern KARAOKE_TITLE = Pattern.compile("karaoke|videoke|sing ?-?along", Pattern.CASE_INSENSITIVE);
    private static final Pattern NOT_KARAOKE = Pattern.compile(
            "tutorial|lesson|how to play|\\bchords?\\b|synthesia|sheet ?music|piano cover|guitar cover|drum cover|bass cover|easy piano|fingerstyle|reaction",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern GUIDE_VOCAL = Pattern.compile("lead vocal|guide vocal|guide on|with vocals?\\b", Pattern.CASE_INSENSITIVE); // only if nothing better

    /** a guessed title proves nothing */
    static boolean isKaraokeResult(Map<String, Object> r) {
        return !Boolean.TRUE.equals(r.get("rough")) && isKaraokeTitle(Json.str(r.get("title")));
    }

    // jazz re-arrangements ("Smooth Jazz Karaoke", "Jazz Version") are never picked, unless the song or singer itself is jazz
    private static final Pattern JAZZ = Pattern.compile("jazz", Pattern.CASE_INSENSITIVE);

    static boolean jazzVersion(String title, String wantTitle, String wantArtist) {
        return title != null && JAZZ.matcher(title).find()
                && !JAZZ.matcher((wantTitle == null ? "" : wantTitle) + " " + (wantArtist == null ? "" : wantArtist)).find();
    }

    // karaoke with one half already sung or left out ("Duet version", "Sing with me", "Male part only") is never picked.
    // A song that is a duet to begin with (two singers named) keeps its "duet version".
    private static final Pattern DUET_PART = Pattern.compile("duet with (?:me|us)|sing (?:it |this )?with me|(?:fe)?male(?:'?s)? part\\b|(?:girl|boy)(?:'?s)? part\\b|\\bpart only\\b", Pattern.CASE_INSENSITIVE);
    private static final Pattern DUET_VERSION = Pattern.compile("\\bduet (?:ver(?:sion)?\\b|karaoke)|\\(duet\\)", Pattern.CASE_INSENSITIVE);
    private static final Pattern TWO_SINGERS = Pattern.compile("&|,|/|\\b(?:and|with|feat|ft|featuring|duet|x)\\b", Pattern.CASE_INSENSITIVE);

    static boolean duetVersion(String title, String wantTitle, String wantArtist) {
        if (title == null) return false;
        String own = (wantTitle == null ? "" : wantTitle) + " " + (wantArtist == null ? "" : wantArtist);
        if (DUET_PART.matcher(title).find()) return !DUET_PART.matcher(own).find();
        return DUET_VERSION.matcher(title).find() && !TWO_SINGERS.matcher(own).find();
    }

    static boolean unwanted(String title, String wantTitle, String wantArtist) {
        return jazzVersion(title, wantTitle, wantArtist) || duetVersion(title, wantTitle, wantArtist);
    }

    static boolean isKaraokeTitle(String t) {
        return t != null && KARAOKE_TITLE.matcher(t).find() && !NOT_KARAOKE.matcher(t).find();
    }

    // Karaoke: look in the [priority] channels of channels.txt first, one by one in order, before searching all of YouTube
    private static final Pattern KEY_VARIANT = Pattern.compile("female key|male key|lower key|higher key|medley|guide on", Pattern.CASE_INSENSITIVE);

    /** The video title must name the singer/band too (a channel search also returns their other songs). */
    private static boolean artistFits(String videoTitle, String wantArtist) {
        List<String> words = new ArrayList<>();
        for (String w : normalize(wantArtist).split(" ")) if (w.length() >= 3 && !TITLE_NOISE.contains(w)) words.add(w);
        if (words.isEmpty()) return true;
        String vt = " " + normalize(videoTitle) + " ";
        for (String w : words) if (vt.contains(" " + w + " ")) return true;
        return false;
    }

    /** {handle, List<String> ids} from the first favorite channel that has this song, or null. */
    private Object[] favoriteChannelMatch(String wantTitle, String wantArtist) {
        String q = (wantTitle + " " + (wantArtist == null ? "" : wantArtist)).trim();
        loadChannels();
        List<Future<List<Map<String, Object>>>> asked = new ArrayList<>();
        for (int n = 0; n < priorityChannels.size(); n++) {
            // three channels are asked at once (the list is long); the first one in the file that has the song still wins
            if (n % 3 == 0) for (int j = n; j < Math.min(n + 3, priorityChannels.size()); j++) {
                String h = priorityChannels.get(j);
                asked.add(pool.submit(() -> ytChannelSearch(h, q)));
            }
            String handle = priorityChannels.get(n);
            List<Map<String, Object>> results;
            try { results = asked.get(n).get(65, TimeUnit.SECONDS); } catch (Exception e) { continue; }
            List<Object[]> fits = new ArrayList<>(); // {id, rank}
            for (int k = 0; k < results.size(); k++) {
                String title = Json.str(results.get(k).get("title"));
                if (title == null) continue;
                int fit = titleFit(title, wantTitle, wantArtist);
                if (fit >= 50 || !artistFits(title, wantArtist) || !isKaraokeTitle(title) || unwanted(title, wantTitle, wantArtist)) continue;
                fits.add(new Object[]{Json.str(results.get(k).get("videoId")),
                        fit + (KEY_VARIANT.matcher(title).find() ? 20 : 0) + (GUIDE_VOCAL.matcher(title).find() ? 15 : 0) + k});
            }
            Collections.sort(fits, (a, b) -> (Integer) a[1] - (Integer) b[1]);
            List<String> ids = new ArrayList<>();
            for (int k = 0; k < Math.min(3, fits.size()); k++) {
                String id = (String) fits.get(k)[0];
                if (!Boolean.FALSE.equals(probeVideo(id).get("embed"))) ids.add(id);
            }
            if (!ids.isEmpty()) return new Object[]{handle, ids};
        }
        return null;
    }

    // v5 = karaoke, priority channels first then ranked by quality; o3 = original versions.
    // The tag changes whenever channels.txt does, so earlier picks get looked up again.
    private String pickKey(String q, String mode) {
        loadChannels();
        // (v6: karaoke-only filter; v8/o5: no duet versions; songs picked before it are looked up again)
        return ("original".equals(mode) ? "o5." + originalTag : "v8." + karaokeTag) + ":" + normalize(q);
    }

    // ---- videos YouTube refused to play, per kind of device. Song owners (often music labels) can allow a video
    // on computers but block it on phones, so a screen reports each refusal and phones skip those videos next time.
    private static final long BLOCK_MS = 30L * 24 * 3600 * 1000;

    // YouTube also refuses most music on pages opened by a bare number (http://192.168.1.5, http://127.0.0.1) while the
    // same video plays on a page with a name (http://localhost). Such pages report as "ip", so they don't spoil the other
    // lists; the refusals collected before that was known (__blocked) are dropped.

    /** One of the lists kept inside the YouTube memory file. Call with ytLock held. */
    private Map<String, Object> memo(String name) {
        Map<String, Object> b = Json.obj(ytCache.get(name));
        if (b == null) { b = new LinkedHashMap<>(); ytCache.put(name, b); }
        return b;
    }

    /** videoId -> {mobile: when, desktop: when, ip: when, code}. Call with ytLock held. */
    private Map<String, Object> blockedMap() { ytCache.remove("__blocked"); return memo("__refused"); }

    private static String deviceOf(Object d) { return "mobile".equals(d) ? "mobile" : "ip".equals(d) ? "ip" : "desktop"; }

    private static String songKey(Map<String, Object> item) {
        return ("original".equals(item.get("mode")) ? "o:" : "k:") + normalize(Json.str(item.get("query")));
    }

    private static boolean searchable(Map<String, Object> item) {
        String q = Json.str(item.get("query"));
        return q != null && !q.isEmpty(); // a YouTube-tab pick is one exact video
    }

    private List<String> droppedFor(Map<String, Object> item) {
        List<String> out = new ArrayList<>();
        synchronized (ytLock) {
            List<Object> d = Json.arr(memo("__dropped").get(songKey(item)));
            if (d != null) for (Object o : d) out.add(String.valueOf(o));
        }
        return out;
    }

    /** This song's videos, best first: the one that worked before leads, dropped ones (🔁 Ibang version) are gone. */
    private List<String> arrange(Map<String, Object> item, List<String> ids) {
        if (!searchable(item)) return ids;
        List<String> dropped = droppedFor(item), out = new ArrayList<>();
        String key = pickKey(Json.str(item.get("query")), Json.str(item.get("mode"))), worked;
        synchronized (ytLock) { worked = Json.str(memo("__worked").get(key)); }
        if (worked != null && !dropped.contains(worked)) out.add(worked);
        for (String v : ids) if (!dropped.contains(v) && !out.contains(v)) out.add(v);
        return out;
    }

    private void rememberWorked(Map<String, Object> item, String vid) {
        if (!searchable(item)) return;
        String key = pickKey(Json.str(item.get("query")), Json.str(item.get("mode")));
        synchronized (ytLock) {
            if (vid.equals(memo("__worked").get(key))) return;
            memo("__worked").put(key, vid);
        }
        saveYtCacheSoon();
    }

    /** This song's videos, looked up and in the right order; wider search when every known one was dropped. */
    private List<String> videosFor(Map<String, Object> item) throws Exception {
        List<String> ids = resolveQuery(Json.str(item.get("query")), Json.str(item.get("mode")), item).get(180, TimeUnit.SECONDS);
        List<String> out = arrange(item, ids);
        return !out.isEmpty() || ids.isEmpty() ? out : moreVideos(item, "desktop", ids);
    }

    private volatile int memoryEpoch = 0; // lookups already running must not bring cleared answers back

    private long memoryCount() {
        long n = 0;
        synchronized (ytLock) { for (String k : ytCache.keySet()) if (!k.startsWith("__")) n++; }
        return n;
    }

    private long clearMemory() {
        long n;
        synchronized (ytLock) {
            n = memoryCount();
            memoryEpoch++;
            ytCache.clear();
            for (String k : new String[]{"__probe", "__refused", "__worked", "__dropped"}) ytCache.put(k, new LinkedHashMap<String, Object>());
        }
        searchCache.clear();
        Map<String, Object> next;
        synchronized (lock) {
            for (Map<String, Object> it : queue) {
                if (!"yt".equals(it.get("type")) || !searchable(it)) continue;
                Map<String, Object> s = catalogByNo.get(num(it.get("no"), -1)); // the exact video it was saved with, if any
                Object v = s == null ? null : s.get("original".equals(it.get("mode")) ? "yto" : "yt");
                List<Object> l = new ArrayList<>();
                if (v != null) l.add(v.toString());
                it.put("videoIds", l);
            }
            next = queue.isEmpty() ? null : queue.get(0);
        }
        saveYtCacheSoon();
        prefetch(next);
        return n;
    }

    /** 🔁 Ibang version: drop the video playing now and restart the song with the next best one. */
    private final Set<Object> switching = ConcurrentHashMap.newKeySet();

    private void otherVersion(OutputStream out, Object askedId) throws IOException {
        Map<String, Object> np;
        synchronized (lock) { np = nowPlaying; }
        if (np == null || (askedId != null && !askedId.equals(np.get("id")))) { json(out, 409, err("Lumipat na ang kanta.")); return; }
        if (!"yt".equals(np.get("type")) || !searchable(np)) { json(out, 400, err("Isang video lang ang kantang ito.")); return; }
        if (!switching.add(np.get("id"))) { json(out, 409, err("Naghahanap na ng ibang version…")); return; }
        long left;
        try {
            List<String> known = new ArrayList<>();
            String cur = null, device = "desktop";
            synchronized (lock) {
                List<Object> v = Json.arr(np.get("videoIds"));
                if (v != null) for (Object o : v) known.add(String.valueOf(o));
                Object[] lp = lastProgress;
                if (lp != null && lp[0].equals(np.get("id"))) { cur = (String) lp[3]; device = (String) lp[4]; }
            }
            if (cur == null && !known.isEmpty()) cur = known.get(0);
            if (cur == null) { json(out, 409, err("Hinahanap pa ang video. Subukan ulit mamaya.")); return; }
            List<Object> rest = new ArrayList<>();
            for (String v : known) if (!v.equals(cur) && !isBlocked(v, device)) rest.add(v);
            if (rest.isEmpty()) for (String v : moreVideos(np, device, Collections.singletonList(cur))) if (!v.equals(cur) && !isBlocked(v, device)) rest.add(v);
            synchronized (lock) { if (nowPlaying != np) { json(out, 409, err("Lumipat na ang kanta.")); return; } }
            if (rest.isEmpty()) { json(out, 404, err("Walang ibang version ang kantang ito. Tuloy lang ang kasalukuyan.")); return; }
            String wk = pickKey(Json.str(np.get("query")), Json.str(np.get("mode"))), sk = songKey(np);
            synchronized (ytLock) {
                List<Object> gone = Json.arr(memo("__dropped").get(sk));
                if (gone == null) { gone = new ArrayList<>(); memo("__dropped").put(sk, gone); }
                if (!gone.contains(cur)) gone.add(cur);
                if (cur.equals(memo("__worked").get(wk))) memo("__worked").remove(wk);
            }
            saveYtCacheSoon();
            synchronized (lock) { np.put("videoIds", rest); lastProgress = null; paused = false; }
            left = rest.size();
            broadcastRaw("cmd", Json.stringify(Json.map("action", "version", "id", np.get("id"), "videoIds", rest)));
            log.i("other version of \"" + np.get("title") + "\": " + cur + " -> " + rest.get(0));
        } finally { switching.remove(np.get("id")); }
        changed();
        json(out, 200, Json.map("ok", true, "left", left));
    }

    private boolean isBlocked(String vid, String device) {
        synchronized (ytLock) {
            Map<String, Object> e = Json.obj(blockedMap().get(vid));
            long at = e == null ? 0 : num(e.get(device), 0);
            return at > 0 && System.currentTimeMillis() - at < BLOCK_MS;
        }
    }

    /** Only for the songs on screen and coming up, to keep the live state small. Call with lock held. */
    private Map<String, Object> blockedLists() {
        List<Object> mobile = new ArrayList<>(), desktop = new ArrayList<>(), ip = new ArrayList<>();
        List<Map<String, Object>> items = new ArrayList<>();
        if (nowPlaying != null) items.add(nowPlaying);
        for (int k = 0; k < Math.min(5, queue.size()); k++) items.add(queue.get(k));
        for (Map<String, Object> it : items) {
            List<Object> v = Json.arr(it.get("videoIds"));
            if (v == null) continue;
            for (Object o : v) {
                String id = String.valueOf(o);
                if (isBlocked(id, "mobile") && !mobile.contains(id)) mobile.add(id);
                if (isBlocked(id, "desktop") && !desktop.contains(id)) desktop.add(id);
                if (isBlocked(id, "ip") && !ip.contains(id)) ip.add(id);
            }
        }
        return Json.map("mobile", mobile, "desktop", desktop, "ip", ip);
    }

    // ---- a pick from the YouTube tab is one exact video. When it won't play, its title tells which song it is, so another
    // upload of that same song by the same singer can take over ("Always - Atlantic Starr (Karaoke Version)").
    private static final Pattern EXTRA_WORDS = Pattern.compile("karaoke|videoke|minus ?one|instrumental|sing ?-?along|(?:lower|higher|female|male|original) key|\\bofficial\\b|\\b(?:music|lyrics?) video\\b|\\bvideo\\b|\\baudio\\b|\\bwith lyrics\\b|\\blyrics?\\b|\\bvisualizer\\b|\\bremaster(?:ed)?\\b(?: \\d{4})?|\\bhigh quality\\b|\\b(?:hq|hd|4k|mv)\\b|\\bversion\\b|\\bno vocals?\\b|\\bbacking track\\b", Pattern.CASE_INSENSITIVE);
    private static final Pattern SAYS_KARAOKE = Pattern.compile("karaoke|videoke|minus ?one|sing ?-?along", Pattern.CASE_INSENSITIVE);

    /** The words that name the song and singer. */
    private static List<String> songWords(String s) {
        String t = EXTRA_WORDS.matcher((s == null ? "" : s).replaceAll("(?i)\\b(?:ft|feat|featuring)\\b.*$", "")).replaceAll(" ");
        List<String> out = new ArrayList<>();
        for (String w : normalize(t).split(" ")) if (!w.isEmpty() && !w.matches("the|a|an|and|of|by|from|in|style") && !out.contains(w)) out.add(w);
        return out;
    }

    private static List<String> words(String s) { return java.util.Arrays.asList(normalize(s).split(" ")); }

    static final class SongOf { boolean karaoke, exact; List<String> words = new ArrayList<>(); }

    /**
     * Best first; empty when the title doesn't say. The picked video's own title is the base. The words searched for are
     * compared with it: what they share shows which parts of the title are the song and singer. Searched words that share
     * nothing with the title are ignored.
     */
    static List<SongOf> songsOfVideo(String title, String channel, String search) {
        List<SongOf> out = new ArrayList<>();
        if (title == null) return out;
        SongOf s = new SongOf();
        s.karaoke = SAYS_KARAOKE.matcher(title).find();
        List<String> own = words(channel);
        List<List<String>> parts = new ArrayList<>();
        for (String p : title.replaceAll("(?i)\\b(?:in the style of|made famous by|popularized by|originally by|by)\\b", "|").split("[|()\\[\\]{}\u2022:~\u2013\u2014\"\u201c\u201d]|\\s[-/]\\s")) {
            List<String> w = songWords(p);
            if (!w.isEmpty() && !(s.karaoke && own.containsAll(w))) parts.add(w); // not the karaoke channel's own name
        }
        if (parts.isEmpty()) return out;
        out.add(s);
        List<String> asked = songWords(search);
        if (parts.size() > 1) {
            List<List<String>> two = new ArrayList<>();
            for (List<String> p : parts) if (!Collections.disjoint(p, asked)) two.add(p);
            for (List<String> p : parts) if (Collections.disjoint(p, asked)) two.add(p);
            for (int k = 0; k < 2; k++) for (String w : two.get(k)) if (!s.words.contains(w)) s.words.add(w);
            return out;
        }
        s.words.addAll(parts.get(0));
        s.exact = true; // no singer named: only the very same words will do
        if (!s.karaoke && channel != null)
            for (String w : words(channel.replaceAll("([a-z])([A-Z])", "$1 $2").replaceAll("(?i)VEVO|- Topic|\\b(?:official|music|channel|tv)\\b", " ")))
                if (!w.isEmpty()) { s.exact = false; if (!s.words.contains(w)) s.words.add(w); }
        // "Always karaoke", found by searching "always atlantic starr": the whole title was searched for, so the rest is the singer
        if (asked.containsAll(parts.get(0)) && asked.size() > parts.get(0).size()) {
            SongOf both = new SongOf();
            both.karaoke = s.karaoke;
            both.words.addAll(parts.get(0));
            for (String w : asked) if (!both.words.contains(w)) both.words.add(w);
            out.add(s.karaoke ? 0 : 1, both); // originals: the channel is usually the singer
        }
        return out;
    }

    static boolean sameSong(SongOf song, String title, String channel) {
        List<String> w = songWords(title == null ? "" : title.replaceAll("[()\\[\\]{}]", " ")), own = words(channel);
        String ch = normalize(channel).replace(" ", "");
        for (String x : song.words) if (!w.contains(x) && (song.karaoke || x.length() <= 2 || !ch.contains(x))) return false;
        int extra = 0;
        for (String x : w) if (!song.words.contains(x) && !own.contains(x)) extra++;
        return extra <= (song.exact ? 0 : 4);
    }

    private static final Pattern VIDEO_DETAILS = Pattern.compile("\"videoDetails\":\\{\"videoId\":\"([\\w-]{11})\",\"title\":(\"(?:[^\"\\\\]|\\\\.)*+\")");
    private static final Pattern VIDEO_AUTHOR = Pattern.compile("\"author\":(\"(?:[^\"\\\\]|\\\\.)*+\")");

    /**
     * {title, channel} of the very video that was picked, asked from YouTube itself. The words someone searched for never
     * decide the song: an unreadable results page shows those as a stand-in title, with no channel, and then this is null.
     */
    private String[] pickedVideo(Map<String, Object> item, String id) {
        try {
            Map<String, Object> j = Json.obj(Json.parse(httpGet("https://www.youtube.com/oembed?format=json&url=https://www.youtube.com/watch?v=" + id, 15000)));
            String t = j == null ? null : Json.str(j.get("title")), c = j == null ? null : Json.str(j.get("author_name"));
            if (t != null && !t.isEmpty()) return new String[]{t, c == null ? "" : c};
        } catch (Exception e) { /* try its page */ }
        try { // playback on other sites turned off: only its own page tells
            String html = httpGet("https://www.youtube.com/watch?v=" + id, 30000);
            Matcher m = VIDEO_DETAILS.matcher(html);
            if (m.find() && m.group(1).equals(id)) {
                Matcher a = VIDEO_AUTHOR.matcher(html);
                return new String[]{String.valueOf(Json.parse(m.group(2))), a.find(m.end()) ? String.valueOf(Json.parse(a.group(1))) : ""};
            }
        } catch (Exception e) { /* removed, or YouTube is busy */ }
        String t = Json.str(item.get("title")), c = Json.str(item.get("artist")); // as YouTube listed it when it was picked
        return t == null || c == null || c.isEmpty() ? null : new String[]{t, c};
    }

    private List<String> otherUploads(Map<String, Object> item, String device, List<String> tried) {
        List<String> ids = new ArrayList<>();
        String first = null;
        synchronized (lock) { List<Object> v = Json.arr(item.get("videoIds")); if (v != null && !v.isEmpty()) first = String.valueOf(v.get(0)); }
        String[] picked = first == null ? null : pickedVideo(item, first);
        if (picked == null) return ids;
        String title = picked[0], was = Json.str(item.get("artist"));
        if (was == null || was.isEmpty()) synchronized (lock) { item.put("title", clean(title, 150)); item.put("artist", clean(picked[1], 80)); } // show the real title too
        Set<String> seen = new HashSet<>(tried);
        synchronized (lock) {
            List<Object> have = Json.arr(item.get("videoIds"));
            if (have != null) for (Object o : have) seen.add(String.valueOf(o));
        }
        loadChannels();
        List<Object[]> found = new ArrayList<>(); // {id, rank}
        List<Object[]> asks = new ArrayList<>(); // {song, query, first query of this reading}
        for (SongOf s : songsOfVideo(title, picked[1], Json.str(item.get("search")))) {
            String q = String.join(" ", s.words);
            asks.add(new Object[]{s, q + (s.karaoke ? " karaoke" : " official"), true});
            asks.add(new Object[]{s, q + (s.karaoke ? " videoke" : " lyrics"), false});
        }
        for (Object[] a : asks) {
            if ((Boolean) a[2] && !found.isEmpty()) break; // the better reading of the title already found some
            SongOf song = (SongOf) a[0];
            String query = (String) a[1];
            List<Map<String, Object>> results;
            try { results = ytSearch(query); } catch (Exception e) { continue; }
            for (int i = 0; i < results.size(); i++) {
                Map<String, Object> r = results.get(i);
                String id = Json.str(r.get("videoId")), t = Json.str(r.get("title"));
                if (id == null || t == null || seen.contains(id) || Boolean.TRUE.equals(r.get("rough")) || isBlocked(id, device) || !sameSong(song, t, Json.str(r.get("channel")))) continue;
                if (song.karaoke ? !isKaraokeTitle(t) || unwanted(t, title, null) : NOT_ORIGINAL.matcher(t).find() && !NOT_ORIGINAL.matcher(title).find()) continue;
                seen.add(id);
                String h = Json.str(r.get("channelHandle"));
                found.add(new Object[]{id, rankResult(r, i, song.karaoke ? "karaoke" : "original", null, null) - (h != null && priorityChannels.contains(h) ? 20 : 0)});
            }
            if (found.size() >= 4) break;
        }
        Collections.sort(found, (a, b) -> (Integer) a[1] - (Integer) b[1]);
        List<Object[]> top = found.subList(0, Math.min(6, found.size()));
        List<Future<Map<String, Object>>> probes = new ArrayList<>();
        for (Object[] t : top) { String id = (String) t[0]; probes.add(pool.submit(() -> probeVideo(id))); }
        for (int k = 0; k < top.size(); k++) {
            Map<String, Object> p;
            try { p = probes.get(k).get(35, TimeUnit.SECONDS); } catch (Exception e) { p = Json.map("embed", true); }
            if (!Boolean.FALSE.equals(p.get("embed"))) ids.add((String) top.get(k)[0]);
        }
        log.i("YouTube pick \"" + title + "\" won't play; same song: " + (ids.isEmpty() ? "none" : String.join(" ", ids)));
        return ids;
    }

    /** Every candidate was refused on this kind of device: search wider for other uploads of the same song. */
    private List<String> moreVideos(Map<String, Object> item, String device, List<String> tried) {
        List<String> ids = new ArrayList<>();
        String title = Json.str(item.get("title")), artist = Json.str(item.get("artist")), query = Json.str(item.get("query"));
        if (title == null || title.isEmpty()) return ids;
        if (query == null || query.isEmpty()) return otherUploads(item, device, tried); // picked in the YouTube tab
        boolean orig = "original".equals(item.get("mode"));
        String base = (title + " " + (artist == null ? "" : artist)).trim();
        String[] queries = orig ? new String[]{base + " lyrics", base + " audio", base}
                                : new String[]{base + " karaoke", base + " karaoke lyrics", base + " videoke"};
        Set<String> seen = new HashSet<>(tried);
        seen.addAll(droppedFor(item));
        synchronized (lock) {
            List<Object> have = Json.arr(item.get("videoIds"));
            if (have != null) for (Object o : have) seen.add(String.valueOf(o));
        }
        List<Object[]> found = new ArrayList<>(); // {id, rank}
        for (int qi = 0; qi < queries.length && found.size() < 12; qi++) {
            List<Map<String, Object>> results;
            try { results = ytSearch(queries[qi]); } catch (Exception e) { continue; }
            for (int i = 0; i < results.size(); i++) {
                Map<String, Object> r = results.get(i);
                String id = Json.str(r.get("videoId")), t = Json.str(r.get("title"));
                if (id == null || t == null || seen.contains(id) || isBlocked(id, device)) continue;
                if (titleFit(t, title, artist) >= 50 || !artistFits(t, artist)) continue; // must be this song by this singer
                if (Boolean.TRUE.equals(r.get("rough")) || (!orig && !isKaraokeTitle(t)) || unwanted(t, title, artist)) continue; // and a real karaoke video (known title)
                seen.add(id);
                found.add(new Object[]{id, rankResult(r, i, orig ? "original" : "karaoke", title, artist) + qi * 3});
            }
        }
        Collections.sort(found, (a, b) -> (Integer) a[1] - (Integer) b[1]);
        List<Object[]> top = found.subList(0, Math.min(8, found.size()));
        List<Future<Map<String, Object>>> probes = new ArrayList<>();
        for (Object[] t : top) { String id = (String) t[0]; probes.add(pool.submit(() -> probeVideo(id))); }
        for (int k = 0; k < top.size() && ids.size() < 6; k++) {
            Map<String, Object> p;
            try { p = probes.get(k).get(35, TimeUnit.SECONDS); } catch (Exception e) { p = Json.map("embed", true); }
            if (!Boolean.FALSE.equals(p.get("embed"))) ids.add((String) top.get(k)[0]);
        }
        if (!ids.isEmpty()) { // keep them as spares for next time too
            String key = pickKey(query, Json.str(item.get("mode")));
            synchronized (ytLock) {
                List<Object> c = Json.arr(ytCache.get(key));
                if (c != null) { for (String id : ids) if (!c.contains(id)) c.add(id); while (c.size() > 14) c.remove(c.size() - 1); }
            }
            saveYtCacheSoon();
        }
        log.i("more videos for \"" + title + "\" (" + device + ", " + tried.size() + " refused): " + (ids.isEmpty() ? "none" : String.join(" ", ids)));
        return ids;
    }

    private CompletableFuture<List<String>> resolveQuery(String q, String mode, Map<String, Object> want) {
        String key = pickKey(q, mode);
        String wantTitle = want == null ? null : Json.str(want.get("title"));
        String wantArtist = want == null ? null : Json.str(want.get("artist"));
        synchronized (ytLock) {
            List<Object> cached = Json.arr(ytCache.get(key));
            if (cached != null && !cached.isEmpty()) {
                List<String> ids = new ArrayList<>();
                for (Object o : cached) ids.add(o.toString());
                return CompletableFuture.completedFuture(ids);
            }
        }
        CompletableFuture<List<String>> f = resolving.get(key);
        if (f != null) return f;
        CompletableFuture<List<String>> nf = new CompletableFuture<>();
        f = resolving.putIfAbsent(key, nf);
        if (f != null) return f;
        pool.submit(() -> {
            try { nf.complete(matchVideos(q, key, mode, wantTitle, wantArtist)); }
            catch (Throwable t) { nf.completeExceptionally(t); }
            finally { resolving.remove(key); }
        });
        return nf;
    }

    private List<String> matchVideos(String q, String key, String mode, String wantTitle, String wantArtist) throws Exception {
        int epoch = memoryEpoch;
        Object[] fav = !"original".equals(mode) && wantTitle != null && !wantTitle.isEmpty() ? favoriteChannelMatch(wantTitle, wantArtist) : null;
        List<Map<String, Object>> results = new ArrayList<>();
        try {
            try { results = ytSearch(q); }
            catch (IOException e) { Thread.sleep(2000); results = ytSearch(q); } // YouTube sometimes refuses one request
        } catch (IOException e) { if (fav == null) throw e; } // the favorite channel's video is enough; the others are only spares
        List<Object[]> ranked = new ArrayList<>(); // {result, rank}
        boolean anyReal = false;
        for (Map<String, Object> x : results) if (!Boolean.TRUE.equals(x.get("rough"))) anyReal = true;
        // no real answer: ask again later, don't say "no karaoke version"
        if (fav == null && !"original".equals(mode) && !results.isEmpty() && !anyReal) throw new IOException("YouTube is busy");
        for (int k = 0; k < results.size(); k++) {
            String t = Json.str(results.get(k).get("title"));
            boolean rough = Boolean.TRUE.equals(results.get(k).get("rough"));
            // karaoke: karaoke videos of this song only (no tutorials, covers or plain instrumentals)
            // singer not named in the title: only a close title match, or "Landlord" plays "Let's Lynch the Landlord"
            if (!"original".equals(mode) && (!isKaraokeResult(results.get(k)) || titleFit(t, wantTitle, wantArtist) >= (artistFits(t, wantArtist) ? 50 : 13))) continue;
            if (unwanted(t, wantTitle, wantArtist)) continue; // no jazz or duet versions
            if ("original".equals(mode) && rough && anyReal) continue; // Jam: real titles beat guessed ones
            ranked.add(new Object[]{results.get(k), rankResult(results.get(k), k, mode, wantTitle, wantArtist)});
        }
        Collections.sort(ranked, (a, b) -> (Integer) a[1] - (Integer) b[1]);
        List<Object[]> top = ranked.subList(0, Math.min(8, ranked.size()));
        // check the best 8 matches at once, drop ones that can't play embedded, put 1080p+ first
        List<Future<Map<String, Object>>> probes = new ArrayList<>();
        for (Object[] t : top) {
            String id = Json.str(Json.obj(t[0]).get("videoId"));
            probes.add(pool.submit(() -> probeVideo(id)));
        }
        List<Object[]> ok = new ArrayList<>(); // {id, tier, rank, quality}
        for (int k = 0; k < top.size(); k++) {
            Map<String, Object> p;
            try { p = probes.get(k).get(35, TimeUnit.SECONDS); } catch (Exception e) { p = Json.map("q", 0L, "embed", true); }
            if (Boolean.FALSE.equals(p.get("embed"))) continue;
            long qy = num(p.get("q"), 0);
            int tier = qy >= 1080 ? 0 : qy >= 720 ? 1 : qy == 0 ? 2 : 3;
            ok.add(new Object[]{Json.str(Json.obj(top.get(k)[0]).get("videoId")), tier, top.get(k)[1], qy});
        }
        Collections.sort(ok, (a, b) -> (Integer) a[1] != (Integer) b[1] ? (Integer) a[1] - (Integer) b[1] : (Integer) a[2] - (Integer) b[2]);
        // favorite channel's video plays first; the general results stay as spares in case it won't play
        List<String> ids = new ArrayList<>();
        StringBuilder logLine = new StringBuilder();
        if (fav != null) {
            logLine.append(" [").append(fav[0]).append(']');
            for (Object id : (List<?>) fav[1]) { ids.add((String) id); logLine.append(' ').append(id); }
        }
        for (Object[] o : ok) {
            if (ids.size() >= 6) break;
            if (ids.contains((String) o[0])) continue;
            ids.add((String) o[0]);
            logLine.append(' ').append(o[0]).append('(').append((Long) o[3] == 0 ? "?" : o[3]).append("p)");
        }
        if (!ids.isEmpty()) {
            synchronized (ytLock) { if (epoch == memoryEpoch) ytCache.put(key, new ArrayList<Object>(ids)); }
            log.i("matched \"" + q + "\":" + logLine);
            saveYtCacheSoon();
        }
        return ids;
    }

    // =================================================================== state
    private Map<String, Object> nowPlaying = null;
    private List<Map<String, Object>> queue = new ArrayList<>();
    private List<Map<String, Object>> history = new ArrayList<>();
    private boolean paused = false;
    private long volume = 80;
    private Map<String, Object> settings = Json.map("score", true, "quality", "1080"); // quality: TV screen video 480 / 720 / 1080
    private long rev = 0;
    private final Set<String> resolvingItems = ConcurrentHashMap.newKeySet();
    private ScheduledFuture<?> stateSaveTask;

    private void loadState() {
        Map<String, Object> s = Json.obj(readJsonFile(stateFile));
        if (s == null) return;
        synchronized (lock) {
            nowPlaying = Json.obj(s.get("nowPlaying"));
            queue = itemList(s.get("queue"));
            history = itemList(s.get("history"));
            if (s.get("volume") instanceof Number) volume = ((Number) s.get("volume")).longValue();
            Map<String, Object> st = Json.obj(s.get("settings"));
            if (st != null) settings.putAll(st);
        }
    }

    private static List<Map<String, Object>> itemList(Object o) {
        List<Map<String, Object>> out = new ArrayList<>();
        List<Object> a = Json.arr(o);
        if (a != null) for (Object x : a) if (Json.obj(x) != null) out.add(Json.obj(x));
        return out;
    }

    private void saveStateSoon() {
        synchronized (lock) {
            if (stateSaveTask != null) stateSaveTask.cancel(false);
            stateSaveTask = timer.schedule(this::saveStateNow, 400, TimeUnit.MILLISECONDS);
        }
    }

    private void saveStateNow() {
        try {
            Map<String, Object> data;
            synchronized (lock) {
                data = Json.map("nowPlaying", nowPlaying, "queue", new ArrayList<>(queue), "history", new ArrayList<>(history),
                        "volume", volume, "settings", new LinkedHashMap<>(settings));
                data = Json.obj(Json.parse(Json.stringify(data))); // snapshot
            }
            writeJsonFile(stateFile, data);
        } catch (Exception e) { log.i("save state failed: " + e.getMessage()); }
    }

    // ---- live connections (Server-Sent Events)
    private static final class Client {
        final Socket sock; final OutputStream out; final String role;
        final String id = newId();
        final long at = System.nanoTime(); // connection order, for picking the leader
        Client(Socket s, OutputStream o, String r) { sock = s; out = o; role = r; }
        boolean screen() { return "tv".equals(role) || "mirror".equals(role); }
        synchronized boolean write(String text) {
            try { out.write(text.getBytes(StandardCharsets.UTF_8)); out.flush(); return true; }
            catch (IOException e) { close(); return false; }
        }
        void close() { try { sock.close(); } catch (IOException ignore) { } }
    }
    private final Set<Client> clients = new CopyOnWriteArraySet<>();

    private static String event(String name, String json) { return "event: " + name + "\ndata: " + json + "\n\n"; }

    private void broadcastRaw(String name, String json) {
        String msg = event(name, json);
        for (Client c : clients) if (!c.write(msg)) clients.remove(c);
    }

    // screens = TV pages + lyrics pages. Exactly ONE leads (plays with sound, reports position, decides the score);
    // the rest follow it muted. A TV page leads if one is open, otherwise the first lyrics page that connected.
    private void toScreens(String name, Object data) {
        String msg = event(name, Json.stringify(data));
        for (Client c : clients) if (c.screen() && !c.write(msg)) clients.remove(c);
    }

    private String leaderId() {
        Client best = null;
        for (Client c : clients) if ("tv".equals(c.role) && (best == null || c.at < best.at)) best = c;
        if (best == null) for (Client c : clients) if ("mirror".equals(c.role) && (best == null || c.at < best.at)) best = c;
        return best == null ? null : best.id;
    }

    private volatile Object[] lastProgress = null; // {songId, seconds, System.currentTimeMillis(), videoId, device} from the leader

    /** Where the current song is now (for a screen joining mid-song), or null. */
    private Map<String, Object> currentPosition() {
        Object[] p = lastProgress;
        synchronized (lock) {
            if (p == null || nowPlaying == null || !p[0].equals(nowPlaying.get("id"))) return null;
            double t = (Double) p[1] + (paused ? 0 : (System.currentTimeMillis() - (Long) p[2]) / 1000.0);
            return Json.map("id", p[0], "t", t);
        }
    }

    private void pingClients() {
        for (Client c : clients) if (!c.write(": ping\n\n")) clients.remove(c);
    }

    private String publicStateJson() {
        int tvs = 0;
        for (Client c : clients) if ("tv".equals(c.role)) tvs++;
        synchronized (lock) {
            Map<String, Object> m = Json.map("nowPlaying", nowPlaying, "queue", queue,
                    "history", history.subList(0, Math.min(30, history.size())),
                    "paused", paused, "volume", volume, "settings", settings, "rev", rev, "tvs", (long) tvs, "leader", leaderId(),
                    "blocked", blockedLists()); // {mobile: [videoIds], desktop: [...]} that YouTube refused on that kind of device
            return Json.stringify(m);
        }
    }

    private void changed() {
        synchronized (lock) { rev++; }
        saveStateSoon();
        broadcastRaw("state", publicStateJson());
    }

    // =================================================================== ⭐ favorites (per singer name) + 🔥 most played
    // A song "ref" is what's needed to queue it again: {key, type: catalog|yt|local, no, version, videoId, fileId, title, artist}
    // key: "c:10001" (karaoke) · "c:10001:o" (🎶 Jam original) · "y:<videoId>" (YouTube tab) · "f:<fileId>" (local file)
    private static final double WORKED_SECONDS = 40;   // a version sung this far is the one to use next time
    private static final double MIN_PLAY_SECONDS = 45; // a song counts as played once a screen has played this much of it
    private final Object statsLock = new Object();
    private Map<String, Object> plays = new LinkedHashMap<>();   // key -> ref + {n, last, singers: {name: n}}
    private Map<String, Object> people = new LinkedHashMap<>();  // normalized singer name -> {name, items: [ref + at]}
    private ScheduledFuture<?> statsSaveTask, favSaveTask;

    private File statsFile() { return new File(dataDir, "stats.json"); }
    private File favFile() { return new File(dataDir, "favorites.json"); }

    private void loadStatsAndFavs() {
        Map<String, Object> s = Json.obj(readJsonFile(statsFile()));
        Map<String, Object> f = Json.obj(readJsonFile(favFile()));
        synchronized (statsLock) {
            Map<String, Object> p = s == null ? null : Json.obj(s.get("plays"));
            plays = p != null ? p : new LinkedHashMap<String, Object>();
            Map<String, Object> pe = f == null ? null : Json.obj(f.get("people"));
            people = pe != null ? pe : new LinkedHashMap<String, Object>();
        }
    }

    private void saveSoon(boolean favorites) {
        synchronized (statsLock) {
            ScheduledFuture<?> t = favorites ? favSaveTask : statsSaveTask;
            if (t != null) t.cancel(false);
            t = timer.schedule(() -> saveStatsNow(favorites), favorites ? 500 : 1000, TimeUnit.MILLISECONDS);
            if (favorites) favSaveTask = t; else statsSaveTask = t;
        }
    }

    private void saveStatsNow(boolean favorites) {
        try {
            Object snap;
            synchronized (statsLock) { snap = Json.parse(Json.stringify(favorites ? Json.map("people", people) : Json.map("plays", plays))); }
            writeJsonFile(favorites ? favFile() : statsFile(), snap);
        } catch (Exception e) { log.i("save " + (favorites ? "favorites" : "stats") + " failed: " + e.getMessage()); }
    }

    private static Map<String, Object> ref(String key, String type, Object... more) {
        Map<String, Object> m = Json.map("key", key, "type", type);
        for (int k = 0; k + 1 < more.length; k += 2) if (more[k + 1] != null) m.put((String) more[k], more[k + 1]);
        return m;
    }

    /** queue item -> ref */
    private static Map<String, Object> refFromItem(Map<String, Object> it) {
        if (it == null) return null;
        if ("local".equals(it.get("type"))) {
            String f = Json.str(it.get("fileId"));
            return f == null ? null : ref("f:" + f, "local", "fileId", f, "title", it.get("title"), "artist", it.get("artist"));
        }
        long no = num(it.get("no"), 0);
        if (no > 0) {
            boolean orig = "original".equals(it.get("mode"));
            return ref("c:" + no + (orig ? ":o" : ""), "catalog", "no", no, "version", orig ? "original" : null, "title", it.get("title"), "artist", it.get("artist"));
        }
        List<Object> v = Json.arr(it.get("videoIds"));
        if (v == null || v.isEmpty()) return null;
        String vid = v.get(0).toString();
        return ref("y:" + vid, "yt", "videoId", vid, "title", it.get("title"), "artist", it.get("artist"));
    }

    /** what a phone sent -> ref (checked against the catalog / files) */
    private Map<String, Object> refFromBody(Map<String, Object> b) {
        String type = Json.str(b.get("type"));
        if ("catalog".equals(type)) {
            Map<String, Object> s = catalogByNo.get(num(b.get("no"), -1));
            if (s == null) return null;
            long no = num(s.get("no"), 0);
            boolean orig = "original".equals(b.get("version"));
            return ref("c:" + no + (orig ? ":o" : ""), "catalog", "no", no, "version", orig ? "original" : null, "title", s.get("title"), "artist", s.get("artist"));
        }
        if ("yt".equals(type) && isVideoId(b.get("videoId"))) {
            String title = clean(b.get("title"), 150), ch = clean(b.get("channel") != null ? b.get("channel") : b.get("artist"), 80);
            return ref("y:" + b.get("videoId"), "yt", "videoId", b.get("videoId").toString(), "title", title.isEmpty() ? "YouTube video" : title, "artist", ch);
        }
        if ("local".equals(type)) {
            scanLocal(false);
            LocalFile f = localById.get(Json.str(b.get("fileId")));
            return f == null ? null : ref("f:" + f.id, "local", "fileId", f.id, "title", f.title, "artist", f.artist);
        }
        return null;
    }

    /** catalog songs: show the current title/artist (in case the song list changed) */
    private Map<String, Object> freshRef(Map<String, Object> r) {
        Map<String, Object> m = new LinkedHashMap<>(r);
        if ("catalog".equals(r.get("type"))) {
            Map<String, Object> s = catalogByNo.get(num(r.get("no"), -1));
            if (s != null) { m.put("title", s.get("title")); m.put("artist", s.get("artist")); }
        }
        return m;
    }

    /** Called with lock held, before the song leaves "now playing". */
    private void countPlay(Map<String, Object> np) {
        Map<String, Object> pos = currentPosition();
        if (pos == null || !pos.get("id").equals(np.get("id")) || ((Number) pos.get("t")).doubleValue() < MIN_PLAY_SECONDS) return;
        Map<String, Object> r = refFromItem(np);
        if (r == null) return;
        String key = (String) r.get("key");
        synchronized (statsLock) {
            Map<String, Object> p = Json.obj(plays.get(key));
            if (p == null) { p = Json.map("n", 0L, "singers", new LinkedHashMap<String, Object>()); plays.put(key, p); }
            long n = num(p.get("n"), 0) + 1;
            p.putAll(r);
            p.put("n", n);
            p.put("last", System.currentTimeMillis());
            Map<String, Object> singers = Json.obj(p.get("singers"));
            if (singers == null) { singers = new LinkedHashMap<>(); p.put("singers", singers); }
            String who = normalize(Json.str(np.get("singer")));
            if (!who.isEmpty()) singers.put(who, num(singers.get(who), 0) + 1);
        }
        saveSoon(false);
    }

    private List<Object> mostPlayed(String singerName) {
        String who = normalize(singerName);
        List<Map<String, Object>> list = new ArrayList<>();
        synchronized (statsLock) {
            for (Object o : plays.values()) {
                Map<String, Object> p = Json.obj(o);
                if (p == null) continue;
                Map<String, Object> singers = Json.obj(p.get("singers"));
                long n = who.isEmpty() ? num(p.get("n"), 0) : (singers == null ? 0 : num(singers.get(who), 0));
                if (n <= 0) continue;
                Map<String, Object> m = freshRef(p);
                m.remove("singers");
                m.put("n", n);
                list.add(m);
            }
        }
        Collections.sort(list, (a, b) -> {
            int c = Long.compare(num(b.get("n"), 0), num(a.get("n"), 0));
            return c != 0 ? c : Long.compare(num(b.get("last"), 0), num(a.get("last"), 0));
        });
        return new ArrayList<Object>(list.subList(0, Math.min(50, list.size())));
    }

    private List<Object> favoritesOf(String singerName) {
        List<Object> out = new ArrayList<>();
        synchronized (statsLock) {
            Map<String, Object> person = Json.obj(people.get(normalize(singerName)));
            List<Object> items = person == null ? null : Json.arr(person.get("items"));
            if (items != null) for (Object o : items) if (Json.obj(o) != null) out.add(freshRef(Json.obj(o)));
        }
        return out;
    }

    /** Call with lock held; caller calls changed() afterwards. */
    private void advanceLocked() {
        if (nowPlaying != null) {
            countPlay(nowPlaying);
            Map<String, Object> done = new LinkedHashMap<>(nowPlaying);
            done.put("finishedAt", System.currentTimeMillis());
            history.add(0, done);
            while (history.size() > 60) history.remove(history.size() - 1);
        }
        nowPlaying = queue.isEmpty() ? null : queue.remove(0);
        if (nowPlaying != null) nowPlaying.put("startedAt", System.currentTimeMillis());
        paused = false;
        if (nowPlaying != null) prefetch(nowPlaying);
        if (!queue.isEmpty()) prefetch(queue.get(0));
    }

    private void prefetch(Map<String, Object> item) {
        if (item == null || !"yt".equals(item.get("type"))) return;
        List<Object> v = Json.arr(item.get("videoIds"));
        if (v != null && !v.isEmpty()) return;
        String id = Json.str(item.get("id"));
        if (!resolvingItems.add(id)) return;
        String q = Json.str(item.get("query"));
        if (q == null || q.isEmpty()) { resolvingItems.remove(id); return; }
        pool.submit(() -> {
            try {
                List<String> ids = videosFor(item);
                synchronized (lock) { item.put("videoIds", new ArrayList<Object>(ids)); }
            } catch (Exception e) { log.i("resolve failed: " + q + " " + e.getMessage()); return; }
            finally { resolvingItems.remove(id); }
            changed();
        });
    }

    private Map<String, Object> makeItem(Map<String, Object> body) {
        String singer = clean(body.get("singer"), 40);
        if (singer.isEmpty()) throw new IllegalArgumentException("Ilagay muna ang pangalan mo bago pumili ng kanta.");
        Map<String, Object> it = Json.map("id", newId(), "singer", singer, "addedAt", System.currentTimeMillis());
        String type = Json.str(body.get("type"));
        if ("catalog".equals(type)) {
            Map<String, Object> s = catalogByNo.get(num(body.get("no"), -1));
            if (s == null) throw new IllegalArgumentException("Walang kantang #" + body.get("no"));
            if ("original".equals(body.get("version"))) { // 🎶 Jam: the original recording, not the karaoke version
                Object qo = s.get("qo");
                it.put("type", "yt"); it.put("mode", "original"); it.put("no", s.get("no")); it.put("title", s.get("title")); it.put("artist", s.get("artist"));
                it.put("query", qo != null ? qo.toString() : s.get("title") + " " + s.get("artist") + " official");
                List<Object> vids = new ArrayList<>();
                if (s.get("yto") != null) vids.add(s.get("yto").toString());
                it.put("videoIds", vids);
                return it;
            }
            Object q = s.get("q");
            it.put("type", "yt"); it.put("no", s.get("no")); it.put("title", s.get("title")); it.put("artist", s.get("artist"));
            it.put("query", q != null ? q.toString() : s.get("title") + " " + s.get("artist") + " karaoke");
            List<Object> vids = new ArrayList<>();
            if (s.get("yt") != null) vids.addAll(arrange(it, Collections.singletonList(s.get("yt").toString())));
            it.put("videoIds", vids);
            return it;
        }
        if ("yt".equals(type)) {
            if (!isVideoId(body.get("videoId"))) throw new IllegalArgumentException("Bad video id");
            String title = clean(body.get("title"), 150);
            it.put("type", "yt"); it.put("title", title.isEmpty() ? "YouTube video" : title); it.put("artist", clean(body.get("channel"), 80));
            it.put("query", ""); it.put("search", clean(body.get("search"), 120)); List<Object> vids = new ArrayList<>(); vids.add(body.get("videoId").toString()); it.put("videoIds", vids);
            return it;
        }
        if ("local".equals(type)) {
            scanLocal(false);
            LocalFile f = localById.get(Json.str(body.get("fileId")));
            if (f == null) throw new IllegalArgumentException("File not found");
            it.put("type", "local"); it.put("title", f.title); it.put("artist", f.artist); it.put("fileId", f.id);
            it.put("url", "/media/" + f.id); it.put("kind", f.kind);
            return it;
        }
        throw new IllegalArgumentException("Unknown song type");
    }

    // =================================================================== network info
    public List<String> lanUrls() {
        List<String> urls = new ArrayList<>();
        if (publicUrl != null && !publicUrl.isEmpty()) { urls.add(publicUrl); return urls; }
        List<String[]> found = new ArrayList<>(); // {name, url}
        try {
            Enumeration<NetworkInterface> ifs = NetworkInterface.getNetworkInterfaces();
            while (ifs != null && ifs.hasMoreElements()) {
                NetworkInterface ni = ifs.nextElement();
                try { if (!ni.isUp() || ni.isLoopback()) continue; } catch (Exception e) { continue; }
                String name = ni.getName() == null ? "" : ni.getName().toLowerCase(Locale.ROOT);
                String disp = ni.getDisplayName() == null ? "" : ni.getDisplayName().toLowerCase(Locale.ROOT);
                if ((name + " " + disp).matches(".*(rmnet|ccmni|tun|dummy|p2p|ipsec|docker|veth|vethernet|virtual|vmware|wsl|hyper-v|loopback|tailscale|zerotier).*")) continue;
                Enumeration<InetAddress> addrs = ni.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress a = addrs.nextElement();
                    if (!(a instanceof Inet4Address) || a.isLoopbackAddress() || a.isLinkLocalAddress()) continue;
                    found.add(new String[]{name, "http://" + a.getHostAddress() + ":" + port});
                }
            }
        } catch (Exception ignore) { }
        // phones: Wi-Fi first, then hotspot; PCs: 192.168.* first
        Collections.sort(found, (a, b) -> score(a) - score(b));
        for (String[] f : found) urls.add(f[1]);
        if (urls.isEmpty()) urls.add("http://127.0.0.1:" + port);
        return urls;
    }

    private static int score(String[] f) {
        if (f[0].startsWith("wlan0")) return 0;
        if (f[0].startsWith("wlan") || f[0].startsWith("ap") || f[0].startsWith("swlan")) return 1;
        return f[1].contains("//192.168.") ? 2 : 3;
    }

    // =================================================================== HTTP
    private static final Map<String, String> MIME = new HashMap<>();
    static {
        MIME.put(".html", "text/html; charset=utf-8"); MIME.put(".js", "application/javascript; charset=utf-8");
        MIME.put(".css", "text/css; charset=utf-8"); MIME.put(".json", "application/json"); MIME.put(".svg", "image/svg+xml");
        MIME.put(".png", "image/png"); MIME.put(".ico", "image/x-icon"); MIME.put(".webmanifest", "application/manifest+json");
    }

    private static final class Req {
        String method, path, remote;
        Map<String, String> query = new HashMap<>();
        Map<String, String> headers = new HashMap<>();
        byte[] body = new byte[0];
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) != -1) {
            if (c == '\n') break;
            if (c != '\r') b.write(c);
            if (b.size() > 16384) throw new IOException("line too long");
        }
        if (c == -1 && b.size() == 0) return null;
        return new String(b.toByteArray(), StandardCharsets.ISO_8859_1);
    }

    private static String urlDecode(String s) {
        try { return URLDecoder.decode(s, "UTF-8"); } catch (Exception e) { return s; }
    }

    // =================================================================== who may talk to this server
    // There is no login: people at home just join. So everything that isn't "someone at home, on Kantahan's own page" is turned away.

    /** This device or a home network, never an internet address. */
    static boolean homeAddress(InetAddress a) {
        if (a == null) return false;
        if (a.isLoopbackAddress() || a.isSiteLocalAddress() || a.isLinkLocalAddress()) return true;
        byte[] b = a.getAddress();
        if (b.length == 4) return (b[0] & 0xff) == 100 && (b[1] & 0xc0) == 64;
        return (b[0] & 0xfe) == 0xfc;
    }

    /**
     * A hostile website can point its own name at this address ("DNS rebinding"). Home names never look like that:
     * a number, a plain device name, or a name ending in .local / .lan / .home and the like.
     */
    static boolean homeName(String host) {
        if (host == null || host.isEmpty()) return false;
        String h = host.toLowerCase(Locale.ROOT);
        if (h.startsWith("[")) return true;
        h = h.replaceAll(":\\d*$", "");
        if (!h.matches("[a-z0-9._-]+")) return false;
        return h.matches("[\\d.]+") || !h.contains(".") || h.matches(".*\\.(local|localhost|lan|home|internal|home\\.arpa)");
    }

    private final Map<String, int[]> buckets = new ConcurrentHashMap<>(); // address -> {requests, YouTube lookups} this minute
    private final Map<String, Integer> openSockets = new HashMap<>();     // address -> open connections

    /** Status code to refuse with, or 0 when welcome. */
    private int refuse(Socket sock, Req r) {
        if (!homeAddress(sock.getInetAddress())) return 403;
        String host = r.headers.get("host");
        if (!homeName(host)) return 403;
        if (!r.method.equals("GET") && !r.method.equals("HEAD")) { // commands only from Kantahan's own pages, not from other websites
            String o = r.headers.get("origin"), site = r.headers.get("sec-fetch-site");
            if (o != null && !o.equalsIgnoreCase("http://" + host)) return 403;
            if (site != null && !site.equals("same-origin") && !site.equals("none")) return 403;
        }
        int[] b = buckets.computeIfAbsent(r.remote, k -> new int[2]); // per device and minute: plenty for a party, not for a flood
        synchronized (b) {
            if (r.path.equals("/api/search") || r.path.equals("/api/resolve") || r.path.equals("/api/version")) return ++b[1] > 90 ? 429 : 0;
            return ++b[0] > 1500 ? 429 : 0;
        }
    }

    private void handle(Socket sock) {
        String ip = sock.getInetAddress() == null ? "?" : sock.getInetAddress().getHostAddress();
        boolean full;
        synchronized (openSockets) {
            int n = openSockets.containsKey(ip) ? openSockets.get(ip) : 0, all = 0;
            for (int k : openSockets.values()) all += k;
            full = n >= 60 || all >= 400; // one device never needs this many
            if (!full) openSockets.put(ip, n + 1);
        }
        if (full) { try { sock.close(); } catch (IOException ignore) { } return; }
        try { serve(sock); }
        finally {
            synchronized (openSockets) {
                int n = openSockets.get(ip) - 1;
                if (n > 0) openSockets.put(ip, n); else openSockets.remove(ip);
            }
        }
    }

    private void serve(Socket sock) {
        try {
            sock.setSoTimeout(15000);
            InputStream in = new BufferedInputStream(sock.getInputStream());
            OutputStream out = new BufferedOutputStream(sock.getOutputStream(), 65536);
            String line = readLine(in);
            if (line == null || line.isEmpty()) { sock.close(); return; }
            String[] parts = line.split(" ");
            if (parts.length < 2) { sock.close(); return; }
            Req r = new Req();
            r.method = parts[0].toUpperCase(Locale.ROOT);
            r.remote = sock.getInetAddress() == null ? "?" : sock.getInetAddress().getHostAddress();
            String target = parts[1];
            int qm = target.indexOf('?');
            r.path = urlDecode(qm >= 0 ? target.substring(0, qm) : target);
            if (qm >= 0) {
                for (String kv : target.substring(qm + 1).split("&")) {
                    if (kv.isEmpty()) continue;
                    int e = kv.indexOf('=');
                    r.query.put(urlDecode(e >= 0 ? kv.substring(0, e) : kv), e >= 0 ? urlDecode(kv.substring(e + 1)) : "");
                }
            }
            String h;
            while ((h = readLine(in)) != null && !h.isEmpty()) {
                int c = h.indexOf(':');
                if (r.headers.size() > 100) throw new IOException("too many headers");
                if (c > 0) r.headers.put(h.substring(0, c).trim().toLowerCase(Locale.ROOT), h.substring(c + 1).trim());
            }
            int len = (int) num(r.headers.get("content-length"), 0);
            int no = refuse(sock, r); // before reading what they sent
            if (no != 0) { json(out, no, err(no == 429 ? "Sandali lang, masyadong mabilis." : "Para sa home network lang.")); out.flush(); return; }
            if (len > 64 * 1024) { send(out, 413, "application/json", "{\"error\":\"Body too large\"}".getBytes(StandardCharsets.UTF_8), null, r); sock.close(); return; }
            if (len > 0) {
                byte[] b = new byte[len];
                int got = 0;
                while (got < len) { int n = in.read(b, got, len - got); if (n < 0) break; got += n; }
                r.body = b;
            }

            if (r.path.equals("/api/events")) { events(sock, in, out, r); return; }
            if (r.path.startsWith("/api/")) api(out, r);
            else if (r.path.startsWith("/media/")) media(out, r);
            else if (!r.method.equals("GET") && !r.method.equals("HEAD")) send(out, 405, "text/plain", new byte[0], null, r);
            else staticFile(out, r);
            out.flush();
        } catch (Exception e) {
            // client went away, bad request, etc.
        } finally {
            try { if (!sock.isClosed() && !Thread.currentThread().getName().startsWith("sse")) sock.close(); } catch (IOException ignore) { }
        }
    }

    private static String statusText(int code) {
        switch (code) {
            case 200: return "OK"; case 206: return "Partial Content"; case 400: return "Bad Request"; case 403: return "Forbidden";
            case 404: return "Not Found"; case 405: return "Method Not Allowed"; case 413: return "Payload Too Large"; case 409: return "Conflict"; case 429: return "Too Many Requests";
            case 416: return "Range Not Satisfiable"; case 500: return "Internal Server Error"; case 502: return "Bad Gateway";
            default: return "OK";
        }
    }

    private static void send(OutputStream out, int code, String type, byte[] body, Map<String, String> extra, Req r) throws IOException {
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(code).append(' ').append(statusText(code)).append("\r\n");
        sb.append("Content-Type: ").append(type).append("\r\n");
        sb.append("Content-Length: ").append(body.length).append("\r\n");
        if (extra != null) for (Map.Entry<String, String> e : extra.entrySet()) sb.append(e.getKey()).append(": ").append(e.getValue()).append("\r\n");
        sb.append("X-Content-Type-Options: nosniff\r\nContent-Security-Policy: frame-ancestors 'self'\r\n"); // other sites can't frame Kantahan
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.ISO_8859_1));
        if (r == null || !"HEAD".equals(r.method)) out.write(body);
    }

    private static void json(OutputStream out, int code, Object data) throws IOException {
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-store");
        send(out, code, "application/json; charset=utf-8", Json.stringify(data).getBytes(StandardCharsets.UTF_8), h, null);
    }

    private static Map<String, Object> err(String msg) { return Json.map("error", msg); }

    private void staticFile(OutputStream out, Req r) throws IOException {
        String p = r.path;
        if (p.equals("/")) p = "/remote.html";
        else if (p.equals("/tv") || p.equals("/tv/")) p = "/tv.html";
        if (p.contains("..") || p.contains("\\")) { send(out, 403, "text/plain", new byte[0], null, r); return; }
        byte[] data;
        try (InputStream in = assets.open("public" + p)) {
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] buf = new byte[16384]; int n;
            while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
            data = bo.toByteArray();
        } catch (IOException e) {
            send(out, 404, "text/plain", "Not found".getBytes(StandardCharsets.UTF_8), null, r);
            return;
        }
        int dot = p.lastIndexOf('.');
        String mime = dot >= 0 ? MIME.get(p.substring(dot).toLowerCase(Locale.ROOT)) : null;
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-cache");
        send(out, 200, mime == null ? "application/octet-stream" : mime, data, h, r);
    }

    private void media(OutputStream out, Req r) throws IOException {
        scanLocal(false);
        LocalFile f = localById.get(r.path.substring(7));
        if (f == null || !f.file.isFile()) { send(out, 404, "text/plain", new byte[0], null, r); return; }
        long size = f.file.length();
        long start = 0, end = size - 1;
        int code = 200;
        String range = r.headers.get("range");
        Map<String, String> h = new LinkedHashMap<>();
        h.put("Accept-Ranges", "bytes");
        h.put("Cache-Control", "max-age=3600");
        if (range != null) {
            Matcher m = Pattern.compile("bytes=(\\d*)-(\\d*)").matcher(range);
            if (m.find()) {
                String a = m.group(1), b = m.group(2);
                if (!a.isEmpty()) start = Long.parseLong(a);
                if (!b.isEmpty()) end = Long.parseLong(b);
                if (a.isEmpty() && !b.isEmpty()) { start = Math.max(0, size - Long.parseLong(b)); end = size - 1; }
            }
            if (start >= size || end >= size || start > end) {
                h.put("Content-Range", "bytes */" + size);
                send(out, 416, "text/plain", new byte[0], h, r);
                return;
            }
            code = 206;
            h.put("Content-Range", "bytes " + start + "-" + end + "/" + size);
        }
        long len = end - start + 1;
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(code).append(' ').append(statusText(code)).append("\r\n");
        sb.append("Content-Type: ").append(f.mime).append("\r\nContent-Length: ").append(len).append("\r\n");
        for (Map.Entry<String, String> e : h.entrySet()) sb.append(e.getKey()).append(": ").append(e.getValue()).append("\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.ISO_8859_1));
        if ("HEAD".equals(r.method)) return;
        try (RandomAccessFile raf = new RandomAccessFile(f.file, "r")) {
            raf.seek(start);
            byte[] buf = new byte[65536];
            long left = len;
            while (left > 0) {
                int n = raf.read(buf, 0, (int) Math.min(buf.length, left));
                if (n < 0) break;
                out.write(buf, 0, n);
                left -= n;
            }
        }
    }

    private void events(Socket sock, InputStream in, OutputStream out, Req r) throws IOException {
        String role = r.query.get("role");
        if (!"tv".equals(role) && !"mirror".equals(role)) role = "remote";
        out.write(("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\n" +
                "Connection: keep-alive\r\nX-Accel-Buffering: no\r\n\r\nretry: 2000\n\n").getBytes(StandardCharsets.ISO_8859_1));
        out.flush();
        Client c = new Client(sock, out, role);
        clients.add(c);
        if (c.screen()) c.write(event("hello", Json.stringify(Json.map("id", c.id, "position", currentPosition())))); // its id + where the song is now
        c.write(event("state", publicStateJson()));
        if (c.screen()) broadcastRaw("state", publicStateJson()); // the leader may have changed
        sock.setSoTimeout(0);
        try { while (in.read() != -1) { /* wait until the browser disconnects */ } }
        catch (IOException ignore) { }
        finally {
            clients.remove(c);
            c.close();
            if (c.screen()) broadcastRaw("state", publicStateJson());
        }
    }

    // =================================================================== API
    private void api(OutputStream out, Req r) throws IOException {
        String p = r.path;
        boolean get = "GET".equals(r.method);

        if (p.equals("/api/state") && get) { send(out, 200, "application/json; charset=utf-8", publicStateJson().getBytes(StandardCharsets.UTF_8), null, r); return; }
        if (p.equals("/api/info") && get) {
            json(out, 200, Json.map("urls", new ArrayList<Object>(lanUrls()), "port", (long) port, "youtubeApi", false,
                    "server", "phone", "songs", (long) Json.arr(catalog.get("songs")).size(), "developer", "Ping", "appVersion", appVersion));
            return;
        }
        if (p.equals("/api/catalog") && get) {
            String ae = r.headers.get("accept-encoding");
            if (ae == null || !ae.contains("gzip")) { json(out, 200, catalog); return; }
            Map<String, String> h = new HashMap<>();
            h.put("Cache-Control", "no-store");
            h.put("Content-Encoding", "gzip");
            send(out, 200, "application/json; charset=utf-8", catalogGzip(), h, r);
            return;
        }
        if (p.equals("/api/memory") && get) { json(out, 200, Json.map("songs", memoryCount())); return; }
        if (p.equals("/api/song") && get) { json(out, 200, Json.map("song", catalogByNo.get(num(r.query.get("no"), -1)))); return; }
        if (p.equals("/api/local") && get) {
            scanLocal("1".equals(r.query.get("refresh")));
            List<Object> files = new ArrayList<>();
            for (LocalFile f : localFiles) files.add(Json.map("id", f.id, "title", f.title, "artist", f.artist, "kind", f.kind));
            json(out, 200, Json.map("files", files));
            return;
        }
        if (p.equals("/api/search") && get) {
            String q = clean(r.query.get("q"), 120);
            if (q.isEmpty()) { json(out, 200, Json.map("results", new ArrayList<>())); return; }
            String full = "0".equals(r.query.get("karaoke")) || KARAOKE_STRONG.matcher(q).find() ? q : q + " karaoke";
            try {
                List<Map<String, Object>> results = ytSearch(full);
                if (!"0".equals(r.query.get("karaoke"))) { // "Karaoke versions lang"
                    List<Map<String, Object>> keep = new ArrayList<>();
                    for (Map<String, Object> x : results) if (isKaraokeResult(x)) keep.add(x);
                    results = keep;
                }
                json(out, 200, Json.map("results", results));
            }
            catch (Exception e) { json(out, 502, err("YouTube search failed: " + e.getMessage())); }
            return;
        }
        if (p.equals("/api/favorites") && get) { json(out, 200, Json.map("items", favoritesOf(r.query.get("singer")))); return; }
        if (p.equals("/api/mostplayed") && get) {
            json(out, 200, Json.map("items", mostPlayed(r.query.get("singer")), "minSeconds", (long) MIN_PLAY_SECONDS));
            return;
        }
        if (p.equals("/api/resolve") && get) {
            String id = r.query.get("item");
            Map<String, Object> item = null;
            synchronized (lock) {
                if (nowPlaying != null && id != null && id.equals(nowPlaying.get("id"))) item = nowPlaying;
                else for (Map<String, Object> x : queue) if (id != null && id.equals(x.get("id"))) item = x;
            }
            if (item == null) { json(out, 404, err("Item not in queue")); return; }
            if (!"yt".equals(item.get("type"))) { json(out, 200, Json.map("videoIds", new ArrayList<>())); return; }
            if ("1".equals(r.query.get("more"))) { // a screen tried every video and YouTube refused them all
                String device = deviceOf(r.query.get("device"));
                List<String> tried = new ArrayList<>();
                String tq = r.query.get("tried");
                if (tq != null) for (String v : tq.split(",")) if (v.matches("[\\w-]{11}")) tried.add(v);
                List<String> more = moreVideos(item, device, tried);
                if (!more.isEmpty()) {
                    synchronized (lock) {
                        List<Object> v = Json.arr(item.get("videoIds"));
                        List<Object> nv = v == null ? new ArrayList<>() : new ArrayList<>(v);
                        for (String m : more) if (!nv.contains(m)) nv.add(m);
                        item.put("videoIds", nv);
                    }
                    changed();
                }
                json(out, 200, Json.map("videoIds", new ArrayList<Object>(more)));
                return;
            }
            List<Object> have = Json.arr(item.get("videoIds"));
            if (have != null && !have.isEmpty()) { json(out, 200, Json.map("videoIds", have)); return; }
            try {
                List<String> ids = videosFor(item);
                synchronized (lock) {
                    List<Object> cur = Json.arr(item.get("videoIds"));
                    if (!ids.isEmpty() || cur == null || cur.isEmpty()) item.put("videoIds", new ArrayList<Object>(ids)); // never replace found videos with nothing
                }
                changed();
                json(out, 200, Json.map("videoIds", item.get("videoIds")));
            } catch (Exception e) { json(out, 502, err(String.valueOf(e.getMessage()))); }
            return;
        }

        if (!"POST".equals(r.method)) { json(out, 404, err("Not found")); return; }
        Map<String, Object> parsed;
        try { parsed = r.body.length == 0 ? new HashMap<>() : Json.obj(Json.parse(new String(r.body, StandardCharsets.UTF_8))); }
        catch (Exception e) { json(out, 400, err("Bad JSON")); return; }
        final Map<String, Object> body = parsed == null ? new HashMap<>() : parsed;

        switch (p) {
            case "/api/queue": {
                Map<String, Object> item;
                try { item = makeItem(body); } catch (IllegalArgumentException e) { json(out, 400, err(e.getMessage())); return; }
                long position;
                synchronized (lock) {
                    if (Boolean.TRUE.equals(body.get("next"))) queue.add(0, item); else queue.add(item);
                    if (nowPlaying == null) advanceLocked();
                    else if (queue.get(0) == item) prefetch(item);
                    position = nowPlaying != null && nowPlaying.get("id").equals(item.get("id")) ? 0 : queue.indexOf(item) + 1;
                }
                changed();
                broadcastRaw("added", Json.stringify(Json.map("singer", item.get("singer"), "title", item.get("title"), "position", position)));
                json(out, 200, Json.map("ok", true, "item", item, "position", position));
                return;
            }
            case "/api/queue/remove": {
                Map<String, Object> gone = null;
                synchronized (lock) {
                    for (Map<String, Object> x : queue) if (String.valueOf(x.get("id")).equals(String.valueOf(body.get("id")))) { gone = x; break; }
                    if (gone != null) queue.remove(gone);
                }
                changed();
                if (gone == null) { json(out, 200, Json.map("ok", true)); return; } // already gone (someone else was quicker)
                Map<String, Object> removed = Json.map("title", gone.get("title"), "singer", gone.get("singer"), "mode", gone.get("mode"),
                        "by", clean(body.get("by"), 40));
                broadcastRaw("removed", Json.stringify(removed)); // the TV shows a small notice
                json(out, 200, Json.map("ok", true, "removed", removed));
                return;
            }
            case "/api/queue/move": {
                synchronized (lock) {
                    int i = -1;
                    for (int k = 0; k < queue.size(); k++) if (String.valueOf(queue.get(k).get("id")).equals(String.valueOf(body.get("id")))) i = k;
                    if (i < 0) { json(out, 404, err("Not in queue")); return; }
                    Map<String, Object> it = queue.remove(i);
                    String to = Json.str(body.get("to"));
                    int dest = "top".equals(to) ? 0 : "up".equals(to) ? Math.max(0, i - 1) : "down".equals(to) ? Math.min(queue.size(), i + 1) : i;
                    queue.add(dest, it);
                    if (dest == 0) prefetch(it);
                }
                changed(); json(out, 200, Json.map("ok", true)); return;
            }
            case "/api/queue/clear": { synchronized (lock) { queue.clear(); } changed(); json(out, 200, Json.map("ok", true)); return; }
            case "/api/next": {
                boolean moved = false;
                synchronized (lock) {
                    Object from = body.get("from");
                    if (nowPlaying != null && (from == null || from.equals(nowPlaying.get("id")))) {
                        log.i("next: \"" + nowPlaying.get("title") + "\" (" + (body.get("reason") == null ? "skip" : body.get("reason")) + ") from " + r.remote);
                        advanceLocked(); moved = true;
                    } else if (nowPlaying == null && !queue.isEmpty()) { advanceLocked(); moved = true; }
                }
                if (moved) changed();
                json(out, 200, Json.map("ok", true)); return;
            }
            case "/api/control": {
                String a = Json.str(body.get("action"));
                if ("finish".equals(a)) { // end the song now but still show the score (the TV screen scores, then asks for the next song)
                    boolean screenOpen = leaderId() != null; // no screen open: nothing to show a score on
                    Object id;
                    synchronized (lock) {
                        id = nowPlaying == null ? null : nowPlaying.get("id");
                        if (id != null && !screenOpen) advanceLocked();
                        else paused = false;
                    }
                    if (id != null && screenOpen) broadcastRaw("cmd", Json.stringify(Json.map("action", "finish", "id", id)));
                    if (id != null) changed();
                    json(out, 200, Json.map("ok", true));
                    return;
                }
                boolean restart = false;
                synchronized (lock) {
                    if ("pause".equals(a)) paused = true;
                    else if ("play".equals(a)) paused = false;
                    else if ("toggle".equals(a)) paused = !paused;
                    else if ("volume".equals(a)) volume = Math.max(0, Math.min(100, Math.round(volume + (body.get("delta") instanceof Number ? ((Number) body.get("delta")).doubleValue() : 0))));
                    else if ("restart".equals(a)) { restart = true; paused = false; }
                    else { json(out, 400, err("Unknown action")); return; }
                }
                if (restart) broadcastRaw("cmd", "{\"action\":\"restart\"}");
                changed(); json(out, 200, Json.map("ok", true)); return;
            }
            case "/api/progress": { // the leading screen reports its position so every other screen can follow it
                Object from = body.get("from");
                if (from != null && !from.equals(leaderId())) { json(out, 200, Json.map("ok", true, "ignored", "not the leader")); return; }
                boolean ok;
                synchronized (lock) { ok = nowPlaying != null && body.get("id") != null && body.get("id").equals(nowPlaying.get("id")) && body.get("t") instanceof Number; }
                if (ok) {
                    Object vid = isVideoId(body.get("vid")) ? body.get("vid") : null;
                    lastProgress = new Object[]{body.get("id"), ((Number) body.get("t")).doubleValue(), System.currentTimeMillis(), vid, deviceOf(body.get("device"))};
                    if (vid != null && ((Number) body.get("t")).doubleValue() >= WORKED_SECONDS) {
                        Map<String, Object> np;
                        boolean listed;
                        synchronized (lock) { np = nowPlaying; List<Object> v = np == null ? null : Json.arr(np.get("videoIds")); listed = v != null && v.contains(vid); }
                        if (listed) rememberWorked(np, vid.toString());
                    }
                    toScreens("progress", Json.map("id", body.get("id"), "t", body.get("t"), "vid", vid, "playing", !Boolean.FALSE.equals(body.get("playing"))));
                }
                json(out, 200, Json.map("ok", true)); return;
            }
            case "/api/score": { // the leading screen picked a score; the others show the same number
                if (body.get("score") instanceof Number)
                    toScreens("score", Json.map("id", String.valueOf(body.get("id") == null ? "" : body.get("id")), "score", Math.round(((Number) body.get("score")).doubleValue())));
                json(out, 200, Json.map("ok", true)); return;
            }
            case "/api/version": { otherVersion(out, body.get("id")); return; }
            case "/api/memory/clear": { long n = clearMemory(); changed(); json(out, 200, Json.map("ok", true, "songs", n)); return; }
            case "/api/catalog/add": { addToCatalog(out, body); return; }
            case "/api/settings": {
                synchronized (lock) {
                    if (body.get("score") instanceof Boolean) settings.put("score", body.get("score"));
                    String q = String.valueOf(body.get("quality"));
                    if (q.equals("480") || q.equals("720") || q.equals("1080")) settings.put("quality", q);
                }
                changed(); json(out, 200, Json.map("ok", true)); return;
            }
            case "/api/history/clear": { synchronized (lock) { history.clear(); } changed(); json(out, 200, Json.map("ok", true)); return; }
            case "/api/blocked": {
                // a screen says YouTube refused this video on its kind of device (phone or computer)
                String vid = Json.str(body.get("videoId"));
                if (!isVideoId(vid)) { json(out, 400, err("Bad video id")); return; }
                String device = deviceOf(body.get("device"));
                long code = num(body.get("code"), 0);
                synchronized (ytLock) {
                    Map<String, Object> e = Json.obj(blockedMap().get(vid));
                    if (e == null) { e = new LinkedHashMap<>(); blockedMap().put(vid, e); }
                    e.put(device, System.currentTimeMillis());
                    e.put("code", code);
                }
                saveYtCacheSoon();
                log.i("YouTube refused " + vid + " on " + device + " (error " + code + ")");
                changed();
                json(out, 200, Json.map("ok", true));
                return;
            }
            case "/api/favorites": {
                // ⭐ add (on: true) or remove (on: false) one song in this singer's favorites
                String name = clean(body.get("singer"), 40), who = normalize(name);
                if (who.isEmpty()) { json(out, 400, err("Ilagay muna ang pangalan mo.")); return; }
                Map<String, Object> add = Boolean.FALSE.equals(body.get("on")) ? null : refFromBody(body);
                if (!Boolean.FALSE.equals(body.get("on")) && add == null) { json(out, 400, err("Hindi mahanap ang kantang iyan.")); return; }
                String removeKey = null;
                if (Boolean.FALSE.equals(body.get("on"))) {
                    removeKey = clean(body.get("key"), 200);
                    if (removeKey.isEmpty()) { Map<String, Object> rr = refFromBody(body); removeKey = rr == null ? "" : (String) rr.get("key"); }
                }
                synchronized (statsLock) {
                    Map<String, Object> person = Json.obj(people.get(who));
                    if (person == null) { person = Json.map("name", name, "items", new ArrayList<Object>()); people.put(who, person); }
                    person.put("name", name);
                    List<Object> items = Json.arr(person.get("items"));
                    if (items == null) { items = new ArrayList<>(); person.put("items", items); }
                    if (removeKey != null) {
                        for (int k = items.size() - 1; k >= 0; k--) {
                            Map<String, Object> x = Json.obj(items.get(k));
                            if (x != null && removeKey.equals(x.get("key"))) items.remove(k);
                        }
                    } else {
                        boolean has = false;
                        for (Object o : items) { Map<String, Object> x = Json.obj(o); if (x != null && add.get("key").equals(x.get("key"))) has = true; }
                        if (!has) { add.put("at", System.currentTimeMillis()); items.add(0, add); }
                        while (items.size() > 500) items.remove(items.size() - 1);
                    }
                }
                saveSoon(true);
                json(out, 200, Json.map("ok", true, "items", favoritesOf(name)));
                return;
            }
            default: json(out, 404, err("Not found"));
        }
    }

    /** Save a YouTube video as a numbered song in the Kanta list (custom-songs.json, numbers 20001+). */
    private synchronized void addToCatalog(OutputStream out, Map<String, Object> body) throws IOException {
        Object vid = body.get("videoId");
        if (!isVideoId(vid)) { json(out, 400, err("Bad video id")); return; }
        String title = clean(body.get("title"), 120);
        if (title.isEmpty()) { json(out, 400, err("Kailangan ng title.")); return; }
        for (Object o : Json.arr(catalog.get("songs"))) {
            Map<String, Object> s = Json.obj(o);
            if (vid.equals(s.get("yt"))) { json(out, 200, Json.map("ok", true, "no", s.get("no"), "existed", true)); return; }
        }
        Object raw = readJsonFile(customFile);
        Map<String, Object> file;
        if (raw instanceof Map) file = Json.obj(raw);
        else {
            file = Json.map("_note", "Your own songs. Added from the YouTube tab, or by hand. Numbers start at 20001 in this order, so add new ones at the end.",
                    "songs", raw instanceof List ? raw : new ArrayList<>());
        }
        if (!(file.get("songs") instanceof List)) file.put("songs", new ArrayList<>());
        Set<String> catIds = new HashSet<>();
        catIds.add("custom");
        for (Object c : Json.arr(catalog.get("categories"))) catIds.add(Json.str(Json.obj(c).get("id")));
        Set<String> genreIds = new HashSet<>();
        for (Object g : nz(Json.arr(catalog.get("genres")))) genreIds.add(Json.str(Json.obj(g).get("id")));
        Map<String, Object> song = Json.map("title", title, "artist", clean(body.get("artist"), 80),
                "cat", catIds.contains(Json.str(body.get("cat"))) ? body.get("cat") : "custom", "yt", vid.toString());
        if (genreIds.contains(Json.str(body.get("g")))) song.put("g", body.get("g"));
        if ("opm".equals(body.get("lang")) || "en".equals(body.get("lang"))) song.put("lang", body.get("lang"));
        String by = clean(body.get("by"), 40);
        if (!by.isEmpty()) song.put("addedBy", by);
        Json.arr(file.get("songs")).add(song);
        try { writeJsonFile(customFile, file); } catch (IOException e) { json(out, 500, err("Hindi ma-save: " + e.getMessage())); return; }
        loadCatalog();
        broadcastRaw("catalog", "{\"changed\":" + System.currentTimeMillis() + "}");
        Object no = null;
        for (Object o : Json.arr(catalog.get("songs"))) if (vid.equals(Json.obj(o).get("yt"))) no = Json.obj(o).get("no");
        log.i("saved to Kanta: #" + no + " \"" + title + "\" (" + vid + ")" + (by.isEmpty() ? "" : " by " + by));
        json(out, 200, Json.map("ok", true, "no", no));
    }
}
