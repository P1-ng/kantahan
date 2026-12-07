package app.kantahan;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;

import java.io.File;
import java.util.List;

/**
 * Keeps the Kantahan server running on the phone (also with the screen off or the app in the background),
 * so other phones, PCs and TVs on the same Wi-Fi or hotspot can connect.
 */
public class ServerService extends Service {
    static final String ACTION_STOP = "app.kantahan.STOP";
    private static final String CHANNEL = "kantahan";
    private static final int NOTIF_ID = 1;

    static volatile KantahanServer server;
    static volatile String startError;

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        goForeground("Starting…");
        if (server == null) {
            new Thread(this::startServer, "kantahan-start").start();
        }
        return START_STICKY;
    }

    private void startServer() {
        File data = getFilesDir();
        File media = getExternalFilesDir("media");
        if (media == null) media = new File(data, "media");
        for (int port = 8080; port <= 8090; port++) {
            KantahanServer s = new KantahanServer(port, path -> getAssets().open(path), data, media, msg -> Log.i("Kantahan", msg));
            s.setAppVersion(Updater.versionLabel(this));
            try {
                s.start();
                server = s;
                startError = null;
                List<String> urls = s.lanUrls();
                goForeground(urls.get(0));
                return;
            } catch (Exception e) {
                startError = e.getMessage();
                Log.w("Kantahan", "port " + port + " failed: " + e.getMessage());
            }
        }
        goForeground("Hindi mabuksan ang server: " + startError);
    }

    private void goForeground(String address) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Kantahan server", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Shows that Kantahan is running and the address to join");
            nm.createNotificationChannel(ch);
        }
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), piFlags);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, ServerService.class).setAction(ACTION_STOP), piFlags);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        Notification n = b.setContentTitle("🎤 Kantahan is running")
                .setContentText("Sumali: " + address)
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setContentIntent(open)
                .setOngoing(true)
                .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop", stop)
                .build();
        if (Build.VERSION.SDK_INT >= 34) startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(NOTIF_ID, n);
        holdLocks();
    }

    @SuppressWarnings("deprecation")
    private void holdLocks() {
        if (wakeLock == null) {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "kantahan:server");
            wakeLock.acquire();
        }
        if (wifiLock == null) {
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm != null) {
                wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "kantahan:wifi");
                wifiLock.acquire();
            }
        }
    }

    @Override
    public void onDestroy() {
        KantahanServer s = server;
        server = null;
        if (s != null) new Thread(s::stop).start();
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
