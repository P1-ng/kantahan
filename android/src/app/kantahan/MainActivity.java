package app.kantahan;

import android.Manifest;
import android.app.Activity;
import android.app.UiModeManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.TextView;

/** Shows the Kantahan pages served by the phone's own server: the remote, the TV screen, or the lyrics view. */
public class MainActivity extends Activity {
    private WebView web;
    private TextView status;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private boolean loaded = false;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().getDecorView().setBackgroundColor(Color.parseColor("#140b26"));

        status = new TextView(this);
        status.setText("🎤 Sinisimulan ang Kantahan…");
        status.setTextColor(Color.WHITE);
        status.setTextSize(20);
        status.setGravity(Gravity.CENTER);
        setContentView(status);
        Updater.checkOnOpen(this, false); // first thing on every launch: newer version online or on the PC? (see Updater)

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#140b26"));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false); // let the TV screen play the next song on its own
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        // a normal Chrome user agent (without the WebView "wv" marker) so YouTube embeds behave like in Chrome
        s.setUserAgentString(s.getUserAgentString().replace("; wv", "") + " KantahanApp");
        web.addJavascriptInterface(new Bridge(), "KantahanNative"); // used by the About popup
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                Uri u = req.getUrl();
                String host = u.getHost() == null ? "" : u.getHost();
                if (host.equals("127.0.0.1") || host.equals("localhost")) return false; // our own pages stay in the app
                if (!req.isForMainFrame()) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignore) { }
                return true;
            }

            @Override
            public void doUpdateVisitedHistory(WebView v, String url, boolean isReload) {
                applyMode(url);
            }
        });

        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
        }
        Intent svc = new Intent(this, ServerService.class);
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(svc); else startService(svc);
        waitForServer(0);
    }

    /** Lets the About popup (remote.js) show the app version and run "Check for updates". */
    private final class Bridge {
        @JavascriptInterface
        public String version() { return Updater.versionLabel(MainActivity.this); }

        @JavascriptInterface
        public void checkForUpdates() {
            ui.post(() -> Updater.checkNow(MainActivity.this, msg -> ui.post(() -> {
                if (web != null) web.evaluateJavascript("window.kantahanUpdateStatus && window.kantahanUpdateStatus(" + Json.stringify(msg) + ")", null);
            })));
        }
    }

    private boolean isTvDevice() {
        UiModeManager m = (UiModeManager) getSystemService(Context.UI_MODE_SERVICE);
        return m != null && m.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION;
    }

    private void waitForServer(int tries) {
        KantahanServer srv = ServerService.server;
        if (srv != null && srv.isRunning()) {
            if (!loaded) {
                loaded = true;
                setContentView(web);
                // TV boxes open straight to the stage; phones open the song picker
                web.loadUrl("http://127.0.0.1:" + srv.getPort() + (isTvDevice() ? "/tv" : "/"));
            }
            return;
        }
        if (tries > 600) { // a minute: a slow TV box needs a while to load the whole songbook
            status.setText("Hindi masimulan ang Kantahan.\n" + (ServerService.startError == null ? "" : ServerService.startError));
            return;
        }
        ui.postDelayed(() -> waitForServer(tries + 1), 100);
    }

    /** TV page: fullscreen landscape, screen stays on. Lyrics page: fullscreen, any rotation. Remote: normal. */
    private void applyMode(String url) {
        Uri u = Uri.parse(url);
        String path = u.getPath() == null ? "/" : u.getPath();
        boolean stage = path.startsWith("/tv");
        boolean mirror = stage && "1".equals(u.getQueryParameter("mirror"));
        View decor = getWindow().getDecorView();
        if (stage) {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
            if (!isTvDevice()) setRequestedOrientation(mirror ? ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED : ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        } else {
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (loaded) Updater.checkOnOpen(this, true); // reopened from the background: check again
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        String url = web == null ? null : web.getUrl();
        if (loaded && url != null && Uri.parse(url).getPath() != null && Uri.parse(url).getPath().startsWith("/tv")) {
            // TV screen: Back opens/closes the song picker; leaving the page would stop the song
            web.evaluateJavascript("(window.kantahanBack && window.kantahanBack()) ? '1' : '0'", v -> {
                if (!"\"1\"".equals(v)) defaultBack();
            });
            return;
        }
        defaultBack();
    }

    private void defaultBack() {
        if (web != null && loaded && web.canGoBack()) { web.goBack(); return; }
        moveTaskToBack(true); // keep Kantahan running for the other phones; stop it from the notification
    }

    @Override
    protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
