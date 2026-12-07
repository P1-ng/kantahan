package app.kantahan;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;
import android.widget.Toast;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URL;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Finds the latest app version in two places and takes the newer one:
 *  - the Kantahan server on the PC / home server (GET /api/app/version, then /app/Kantahan.apk), and
 *  - online: the public GitHub releases named in update.json "online" (Kantahan.apk.json + Kantahan.apk),
 *    so phones also update away from home or when the PC is off.
 * The download is checked against its SHA-256 before Android's installer gets it; the installer asks the
 * user to confirm, and refuses the update unless it is signed with the same key.
 *
 * checkOnOpen: automatic, first thing on every launch and on every return to the app; waits if someone is singing.
 * checkNow:    from the About popup's "Check for updates" button; reports each step.
 */
final class Updater {
    interface Status { void say(String msg); }

    private static final String TAG = "KantahanUpdate";
    private static final String PREFS = "kantahan";
    private static final long RESUME_GAP_MS = 60 * 1000;
    private static volatile boolean running = false;

    private Updater() { }

    /**
     * Runs on every launch (first thing) and every time the app comes back to the front.
     * fromResume: skip if a check ran within the last minute, so cancelling Android's
     * "Update?" prompt (which also brings the app back to the front) doesn't ask again right away.
     */
    static void checkOnOpen(Activity act, boolean fromResume) {
        SharedPreferences prefs = act.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        if (fromResume && System.currentTimeMillis() - prefs.getLong("lastCheck", 0) < RESUME_GAP_MS) return;
        start(act, false, msg -> Log.i(TAG, msg));
    }

    static void checkNow(Activity act, Status status) { start(act, true, status); }

    private static void start(Activity act, boolean force, Status status) {
        if (running) { status.say("Naghahanap na ng update…"); return; }
        running = true;
        SharedPreferences prefs = act.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        prefs.edit().putLong("lastCheck", System.currentTimeMillis()).apply();
        new Thread(() -> {
            try { check(act, prefs, force, status); }
            catch (Throwable t) { Log.w(TAG, "update check failed: " + t); status.say("Hindi natapos ang pag-check: " + t.getMessage()); }
            finally { running = false; }
        }, "kantahan-update").start();
    }

    static long installedCode(Context c) {
        try {
            PackageInfo pi = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
        } catch (Exception e) { return 0; }
    }

    static String installedName(Context c) {
        try { return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName; }
        catch (Exception e) { return "?"; }
    }

    /** "1.5 (26120303)" */
    static String versionLabel(Context c) { return installedName(c) + " (" + installedCode(c) + ")"; }

    private static String httpText(String url, int timeoutMs) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(timeoutMs);
        c.setReadTimeout(timeoutMs);
        try {
            if (c.getResponseCode() != 200) return null;
            try (InputStream in = c.getInputStream()) { return KantahanServer.readAll(in); }
        } finally { c.disconnect(); }
    }

    /** The version info if `base` is a Kantahan server offering an app build, else null. */
    private static Map<String, Object> askVersion(String base, int timeoutMs) {
        try {
            String text = httpText(base + "/api/app/version", timeoutMs);
            if (text == null) return null;
            Map<String, Object> m = Json.obj(Json.parse(text));
            if (m == null || !"kantahan".equals(m.get("app")) || !(m.get("versionCode") instanceof Number)) return null;
            return m;
        } catch (Exception e) { return null; }
    }

    /** The online release info (Kantahan.apk.json next to Kantahan.apk at `base`), with "url" filled in, or null. */
    private static Map<String, Object> askOnline(String base, int timeoutMs) {
        try {
            String text = httpText(base + "Kantahan.apk.json", timeoutMs);
            if (text == null) return null;
            Map<String, Object> m = Json.obj(Json.parse(text));
            if (m == null || !(m.get("versionCode") instanceof Number)) return null;
            if (m.get("app") != null && !"kantahan".equals(m.get("app"))) return null;
            m.put("url", base + "Kantahan.apk");
            return m;
        } catch (Exception e) { return null; }
    }

    private static long code(Map<String, Object> info) { return info == null ? -1 : ((Number) info.get("versionCode")).longValue(); }

    private static void check(Activity act, SharedPreferences prefs, boolean force, Status status) throws Exception {
        status.say("Hinahanap ang update…");
        // 1) where to look: last place that worked, then the addresses built in at build time
        Set<String> sources = new LinkedHashSet<>();
        String remembered = prefs.getString("updateSource", null);
        if (remembered != null) sources.add(remembered);
        String online = null; // e.g. https://github.com/<user>/kantahan-updates/releases/latest/download/
        try (InputStream in = act.getAssets().open("update.json")) {
            Map<String, Object> cfg = Json.obj(Json.parse(KantahanServer.readAll(in)));
            List<Object> list = cfg == null ? null : Json.arr(cfg.get("sources"));
            if (list != null) for (Object o : list) sources.add(o.toString().replaceAll("/+$", ""));
            Object o = cfg == null ? null : cfg.get("online");
            if (o != null && o.toString().startsWith("https://")) online = o.toString().replaceAll("/*$", "/");
        } catch (Exception ignore) { }

        String found = null;
        Map<String, Object> info = null;
        for (String s : sources) {
            info = askVersion(s, 2500);
            if (info != null) { found = s; break; }
        }
        // 2) online releases (GitHub): works away from home and when the PC is off
        Map<String, Object> web = null;
        if (online != null) {
            status.say("Tinitingnan ang online update…");
            web = askOnline(online, 8000);
        }
        // 3) no PC answered and nothing online: the PC's address may have changed, so look around the Wi-Fi
        if (found == null && web == null) {
            status.say("Hinahanap ang PC / home server sa Wi-Fi…");
            String hit = scanLan(sources);
            if (hit != null) { found = hit; info = askVersion(found, 2500); }
        }
        if (found != null && info != null) prefs.edit().putString("updateSource", found).apply();
        // the newer of the two wins; on a tie the PC (same Wi-Fi, faster download)
        if (web != null && code(web) > code(info)) { info = web; found = online; }
        if (found == null || info == null) {
            status.say("Walang nakitang update. Kailangan ng internet, o bukas ang Kantahan sa PC / home server sa parehong Wi-Fi.");
            return;
        }

        long latest = ((Number) info.get("versionCode")).longValue();
        long mine = installedCode(act);
        String name = String.valueOf(info.get("versionName"));
        Log.i(TAG, "installed " + mine + ", available " + latest + " at " + found);
        String from = found.equals(online) ? "online" : Uri.parse(found).getHost();
        if (latest <= mine) {
            status.say("✅ Pinakabago na: v" + installedName(act) + " (galing sa " + from + ")");
            return;
        }

        KantahanServer srv = ServerService.server;
        if (!force && srv != null && srv.isBusy()) {
            toast(act, "May bagong Kantahan v" + name + " — mag-a-update sa susunod na pagbukas kapag walang kumakanta.");
            prefs.edit().putLong("lastCheck", 0).apply();
            return;
        }
        if (Build.VERSION.SDK_INT >= 26 && !act.getPackageManager().canRequestPackageInstalls()) {
            status.say("May bagong v" + name + ". Payagan muna ang Kantahan na mag-install ng apps, tapos subukan ulit.");
            act.runOnUiThread(() -> new AlertDialog.Builder(act)
                    .setTitle("May bagong Kantahan v" + name)
                    .setMessage("Para mag-update, payagan muna ang Kantahan na mag-install ng apps. Pagkatapos, bumalik sa Kantahan.")
                    .setPositiveButton("Buksan ang Settings", (d, w) -> {
                        try { act.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + act.getPackageName()))); }
                        catch (Exception e) { toast(act, "Settings › Apps › Kantahan › Install unknown apps"); }
                    })
                    .setNegativeButton("Mamaya", null)
                    .show());
            prefs.edit().putLong("lastCheck", 0).apply();
            return;
        }
        String url = String.valueOf(info.get("url"));
        if (!url.startsWith("http")) url = found + (url.startsWith("/") ? "" : "/") + url;
        status.say("⬇ Dina-download ang v" + name + " (" + from + ")…");
        toast(act, "Dina-download ang Kantahan v" + name + "…");
        Object sha = info.get("sha256");
        install(act, url, sha == null ? null : sha.toString().toLowerCase(java.util.Locale.ROOT));
        status.say("Pindutin ang \"Update\" sa lalabas na tanong ng Android.");
    }

    /** Downloads the APK into an install session; if `sha256` is given, the file must match it or nothing is installed. */
    private static void install(Activity act, String url, String sha256) throws Exception {
        PackageInstaller pi = act.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(act.getPackageName());
        int sessionId = pi.createSession(params);
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(8000);
        c.setReadTimeout(30000);
        c.setInstanceFollowRedirects(true); // GitHub release downloads redirect to its file servers
        try (PackageInstaller.Session session = pi.openSession(sessionId)) {
            if (c.getResponseCode() != 200) throw new Exception("download HTTP " + c.getResponseCode());
            long len = c.getContentLength();
            java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-256");
            try (InputStream in = c.getInputStream(); OutputStream out = session.openWrite("kantahan.apk", 0, len > 0 ? len : -1)) {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) { out.write(buf, 0, n); md.update(buf, 0, n); }
                session.fsync(out);
            }
            if (sha256 != null && !sha256.isEmpty()) {
                StringBuilder hex = new StringBuilder();
                for (byte b : md.digest()) hex.append(String.format("%02x", b));
                if (!hex.toString().equals(sha256)) throw new Exception("sira ang na-download (hindi tugma ang checksum)");
            }
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            PendingIntent status = PendingIntent.getBroadcast(act, sessionId, new Intent(act, UpdateReceiver.class), flags);
            session.commit(status.getIntentSender()); // Android shows its own "Update?" confirmation
        } catch (Exception e) {
            try { pi.abandonSession(sessionId); } catch (Exception ignore) { }
            toast(act, "Hindi ma-download ang update: " + e.getMessage());
            throw e;
        } finally { c.disconnect(); }
    }

    /** Try every address on the phone's Wi-Fi network (x.x.x.1-254) on the usual ports. */
    private static String scanLan(Set<String> tried) throws Exception {
        KantahanServer srv = ServerService.server;
        if (srv == null) return null;
        List<String> prefixes = new ArrayList<>();
        String me = null;
        for (String u : srv.lanUrls()) {
            String host = Uri.parse(u).getHost();
            if (host == null || !host.matches("\\d+\\.\\d+\\.\\d+\\.\\d+") || host.startsWith("127.")) continue;
            if (me == null) me = host;
            String p = host.substring(0, host.lastIndexOf('.') + 1);
            if (!prefixes.contains(p)) prefixes.add(p);
        }
        if (prefixes.isEmpty()) return null;
        final String self = me;
        AtomicReference<String> hit = new AtomicReference<>();
        ExecutorService ex = Executors.newFixedThreadPool(48);
        for (String prefix : prefixes) {
            for (int i = 1; i <= 254; i++) {
                String host = prefix + i;
                if (host.equals(self)) continue;
                for (int port : new int[]{8080, 8081}) {
                    String base = "http://" + host + ":" + port;
                    if (tried.contains(base)) continue;
                    ex.submit(() -> {
                        if (hit.get() != null) return;
                        try (Socket s = new Socket()) { s.connect(new InetSocketAddress(host, port), 350); }
                        catch (Exception e) { return; }
                        if (askVersion(base, 2000) != null) hit.compareAndSet(null, base);
                    });
                }
            }
        }
        ex.shutdown();
        ex.awaitTermination(20, TimeUnit.SECONDS);
        ex.shutdownNow();
        return hit.get();
    }

    private static void toast(Activity act, String msg) {
        act.runOnUiThread(() -> Toast.makeText(act, msg, Toast.LENGTH_LONG).show());
    }
}
