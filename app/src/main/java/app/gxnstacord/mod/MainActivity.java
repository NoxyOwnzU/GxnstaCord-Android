package app.gxnstacord.mod;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayDeque;
import java.util.Collections;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * GxnstaCord for Android: Discord web in a WebView with the GxnstaCord scripts injected like the browser extension does.
 * Order: bypass-core.js (document start, before Discord) -> apo-engine.js -> content.js -> stereo-engine.js -> god.js (after DOMContentLoaded).
 * Has a visible loading/error screen, a diagnostics log and a SAFE MODE (no injection) so a blank screen can always be diagnosed.
 */
public class MainActivity extends Activity {
    private static final String START_URL = "https://discord.com/app";
    private static final String ORIGIN = "https://discord.com";
    private static final String ASSET_PREFIX = ORIGIN + "/__gxnstacord/";
    private static final int REQ_MIC = 7;
    private static final int BG = Color.parseColor("#0b0e16");

    private WebView web;
    private PermissionRequest pendingPerm;
    private FrameLayout root;
    private LinearLayout splash;
    private TextView splashStatus;
    private Button splashRetry, splashSafe;
    private SharedPreferences prefs;
    private int mode = 2;   // 0 = Safe (no scripts), 1 = Lite (bypass-core only, fast), 2 = Full (all engines + panel)
    private String modeName() { return mode == 0 ? "Safe" : mode == 1 ? "Lite" : "Full"; }
    private boolean pageDone;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ArrayDeque<String> log = new ArrayDeque<>();

    private void addLog(String s) { synchronized (log) { log.add(s); while (log.size() > 250) log.poll(); } }
    private int dp(int v) { return (int) (v * getResources().getDisplayMetrics().density + 0.5f); }

    private String asset(String name) {
        try (InputStream in = getAssets().open("gxnstacord/" + name)) {
            ByteArrayOutputStream o = new ByteArrayOutputStream(); byte[] b = new byte[16384]; int n;
            while ((n = in.read(b)) > 0) o.write(b, 0, n);
            return o.toString("UTF-8");
        } catch (Exception e) { addLog("asset " + name + ": " + e); return ""; }
    }
    private static String afterDom(String src) {
        return "(function(){var go=function(){try{\n" + src + "\n}catch(e){console.warn('GxnstaCord inject: '+e)}};"
             + "if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',go);else go();})();";
    }
    private String css() {
        return "(function(){var go=function(){if(document.getElementById('dc-css'))return;var s=document.createElement('style');s.id='dc-css';s.textContent="
             + org.json.JSONObject.quote(asset("content.css")) + ";document.head.appendChild(s)};"
             + "if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',go);else go();})();";
    }

    /** A desktop Chrome UA that uses THIS phone's real WebView/Chrome version. A fixed old version makes Discord say "unsupported browser". */
    private String desktopUa() {
        String ver = "143.0.0.0";
        try {
            Matcher m = Pattern.compile("Chrome/(\\d+\\.\\d+\\.\\d+\\.\\d+)").matcher(WebSettings.getDefaultUserAgent(this));
            if (m.find()) ver = m.group(1);
        } catch (Exception ignored) {}
        return "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/" + ver + " Safari/537.36";
    }

    private void showSplash(String status, boolean buttons) {
        ui.post(() -> {
            splash.setVisibility(View.VISIBLE);
            splashStatus.setText(status);
            splashRetry.setVisibility(buttons ? View.VISIBLE : View.GONE);
            splashSafe.setVisibility(buttons ? View.VISIBLE : View.GONE);
            splashSafe.setText("Change mode (now: " + modeName() + ")");
        });
    }
    private void hideSplash() { ui.post(() -> splash.setVisibility(View.GONE)); }

    private Button btn(String t, boolean primary) {
        Button b = new Button(this); b.setText(t); b.setAllCaps(false); b.setTextColor(Color.WHITE); b.setTypeface(Typeface.DEFAULT_BOLD);
        GradientDrawable g = new GradientDrawable(); g.setCornerRadius(dp(14));
        if (primary) { g.setColors(new int[]{Color.parseColor("#ff3b4e"), Color.parseColor("#ff7a45")}); g.setOrientation(GradientDrawable.Orientation.LEFT_RIGHT); }
        else { g.setColor(Color.parseColor("#151b29")); g.setStroke(dp(1), Color.parseColor("#2b3345")); }
        b.setBackground(g);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, dp(48)); lp.topMargin = dp(10); b.setLayoutParams(lp);
        return b;
    }

    private void buildUi() {
        root = new FrameLayout(this); root.setBackgroundColor(BG);
        web = new WebView(this); web.setBackgroundColor(BG);
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));

        splash = new LinearLayout(this); splash.setOrientation(LinearLayout.VERTICAL); splash.setGravity(Gravity.CENTER); splash.setBackgroundColor(BG);
        splash.setPadding(dp(28), dp(28), dp(28), dp(28)); splash.setClickable(true);
        TextView t = new TextView(this); t.setText("GXNSTACORD"); t.setTextColor(Color.WHITE); t.setTextSize(26); t.setTypeface(Typeface.DEFAULT_BOLD); t.setLetterSpacing(0.25f); t.setGravity(Gravity.CENTER);
        splash.addView(t);
        splashStatus = new TextView(this); splashStatus.setTextColor(Color.parseColor("#9aa3b2")); splashStatus.setTextSize(14); splashStatus.setGravity(Gravity.CENTER);
        splashStatus.setPadding(0, dp(14), 0, dp(10)); splash.addView(splashStatus);
        splashRetry = btn("Reload", true); splashRetry.setOnClickListener(v -> reload());
        splashSafe = btn("Change mode", false); splashSafe.setOnClickListener(v -> chooseMode());
        splash.addView(splashRetry); splash.addView(splashSafe);
        root.addView(splash, new FrameLayout.LayoutParams(-1, -1));

        TextView menu = new TextView(this); menu.setText("⋯"); menu.setTextColor(Color.WHITE); menu.setTextSize(20); menu.setGravity(Gravity.CENTER); menu.setAlpha(0.55f);
        GradientDrawable mg = new GradientDrawable(); mg.setShape(GradientDrawable.OVAL); mg.setColor(Color.parseColor("#cc10131b")); menu.setBackground(mg);
        FrameLayout.LayoutParams mp = new FrameLayout.LayoutParams(dp(38), dp(38), Gravity.BOTTOM | Gravity.END); mp.setMargins(0, 0, dp(8), dp(70));
        menu.setOnClickListener(v -> showMenu());
        root.addView(menu, mp);
        setContentView(root);
    }

    private void showMenu() {
        new AlertDialog.Builder(this).setTitle("GxnstaCord")
            .setItems(new CharSequence[]{ "Reload", "Mode: " + modeName() + "  (tap to change)", "Desktop site (PC sign): " + (prefs.getBoolean("desk", true) ? "ON" : "OFF") + "  (tap to switch)", "Clear cache + reload", "Show log" }, (d, i) -> {
                if (i == 0) reload(); else if (i == 1) chooseMode();
                else if (i == 2) { prefs.edit().putBoolean("desk", !prefs.getBoolean("desk", true)).apply(); recreate(); }
                else if (i == 3) { web.clearCache(true); reload(); } else showLog();
            }).show();
    }
    private void showLog() {
        StringBuilder sb = new StringBuilder("UA: " + web.getSettings().getUserAgentString() + "\nMode: " + modeName() + "\nWebView: ");
        try { sb.append(WebViewCompat.getCurrentWebViewPackage(this) != null ? WebViewCompat.getCurrentWebViewPackage(this).versionName : "?"); } catch (Exception e) { sb.append("?"); }
        sb.append("\nDoc-start scripts: ").append(WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)).append("\n\n");
        synchronized (log) { for (String s : log) sb.append(s).append('\n'); }
        TextView tv = new TextView(this); tv.setText(sb.toString()); tv.setTextSize(11); tv.setTextIsSelectable(true); tv.setPadding(dp(14), dp(10), dp(14), dp(10));
        ScrollView sv = new ScrollView(this); sv.addView(tv);
        new AlertDialog.Builder(this).setTitle("Log").setView(sv).setPositiveButton("Close", null).show();
    }
    private void chooseMode() {
        new AlertDialog.Builder(this).setTitle("Mode")
            .setSingleChoiceItems(new CharSequence[]{
                "Safe — plain Discord, no GxnstaCord scripts",
                "Lite — fast. Mic fixes + anti-cut + region-change guard (no panel)",
                "Full — everything: panel, loud engine, bypass button (heavier)" }, mode, (d, i) -> {
                prefs.edit().putInt("mode", i).putInt("fails", 0).apply(); d.dismiss(); recreate();
            }).show();
    }
    private void reload() { pageDone = false; showSplash("Loading Discord…", false); web.loadUrl(START_URL); armWatchdog(); }

    private void armWatchdog() {
        ui.postDelayed(() -> { if (!pageDone) showSplash("Still loading…\nCheck your internet. If this stays, try safe mode.", true); }, 15000);
    }

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        prefs = getSharedPreferences("gxnstacord", MODE_PRIVATE);
        int fails = prefs.getInt("fails", 0);
        mode = prefs.getInt("mode", 2);
        boolean autoSafe = false;
        if (mode > 0 && fails >= 2) { mode = 0; autoSafe = true; }   // two starts in a row never finished loading -> start without injection
        prefs.edit().putInt("fails", fails + 1).apply();

        buildUi();
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true); s.setDomStorageEnabled(true); s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setLoadWithOverviewMode(false); s.setUseWideViewPort(true); s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setSupportMultipleWindows(false);
        s.setUserAgentString(prefs.getBoolean("desk", true) ? desktopUa() : null);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);

        final String ab = "window.__DC_ASSET_BASE='" + ASSET_PREFIX + "';window.__DC_DESKTOP_DEFAULT=" + prefs.getBoolean("desk", true) + ";";
        final String core = ab + asset("bypass-core.js");
        final String[] engines = { "apo-engine.js", "content.js", "stereo-engine.js", "god.js" };
        final boolean docStart = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT);
        final boolean inject = mode > 0;
        if (inject && docStart) {
            try {
                Set<String> rules = Collections.singleton(ORIGIN);
                WebViewCompat.addDocumentStartJavaScript(web, core, rules);
                if (mode >= 2) {
                    WebViewCompat.addDocumentStartJavaScript(web, ab + css(), rules);
                    for (String e : engines) WebViewCompat.addDocumentStartJavaScript(web, ab + afterDom(asset(e)), rules);
                }
            } catch (Throwable t) { addLog("addDocumentStartJavaScript failed: " + t); }
        }
        final boolean fallback = inject && !docStart;
        addLog("start mode=" + modeName() + " docStart=" + docStart + " fallback=" + fallback);

        web.setWebViewClient(new WebViewClient() {
            @Override public void onPageStarted(WebView v, String url, android.graphics.Bitmap f) {
                addLog("page started " + url);
                if (fallback && url.startsWith(ORIGIN)) v.evaluateJavascript(core, null);
            }
            @Override public void onPageCommitVisible(WebView v, String url) { addLog("visible " + url); hideSplash(); }
            @Override public void onPageFinished(WebView v, String url) {
                addLog("page finished " + url);
                pageDone = true; hideSplash();
                prefs.edit().putInt("fails", 0).apply();
                if (fallback && url.startsWith(ORIGIN)) {
                    if (mode >= 2) {
                        v.evaluateJavascript(ab + css(), null);
                        for (String e : engines) v.evaluateJavascript(ab + afterDom(asset(e)), null);
                    }
                }
            }
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                addLog("error " + r.getUrl() + " : " + e.getDescription());
                if (r.isForMainFrame()) showSplash("Could not load Discord:\n" + e.getDescription(), true);
            }
            @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
                addLog("render process gone, crash=" + d.didCrash());
                showSplash("The WebView crashed. Tap Reload (or try safe mode).", true);
                ui.post(() -> recreate());
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                String u = r.getUrl().toString();
                if (u.startsWith(ASSET_PREFIX)) {
                    String name = u.substring(ASSET_PREFIX.length()).replaceAll("[^A-Za-z0-9._-]", "");
                    try {
                        String mime = name.endsWith(".gif") ? "image/gif" : name.endsWith(".jpg") ? "image/jpeg" : "application/octet-stream";
                        return new WebResourceResponse(mime, null, getAssets().open("gxnstacord/" + name));
                    } catch (Exception ex) { return null; }
                }
                return null;
            }
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                String h = r.getUrl().getHost() == null ? "" : r.getUrl().getHost();
                if (h.endsWith("discord.com") || h.endsWith("discordapp.com") || h.endsWith("discord.gg") || h.endsWith("hcaptcha.com")) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, r.getUrl())); } catch (Exception ignored) {}
                return true;
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onConsoleMessage(ConsoleMessage m) {
                String lv = m.messageLevel().toString();
                if (!"LOG".equals(lv) && !"DEBUG".equals(lv)) addLog("[" + lv + "] " + m.message() + " (" + m.sourceId() + ":" + m.lineNumber() + ")");
                return true;
            }
            @Override public void onPermissionRequest(final PermissionRequest req) {
                runOnUiThread(() -> {
                    boolean wantsMic = false;
                    for (String r : req.getResources()) if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) wantsMic = true;
                    if (!req.getOrigin().toString().startsWith(ORIGIN)) { req.deny(); return; }
                    if (wantsMic && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                        pendingPerm = req; requestPermissions(new String[]{ Manifest.permission.RECORD_AUDIO }, REQ_MIC); return;
                    }
                    grant(req);
                });
            }
        });

        if (Build.VERSION.SDK_INT >= 33) requestPermissions(new String[]{ Manifest.permission.POST_NOTIFICATIONS }, 8);
        showSplash(autoSafe ? "Safe mode (the last two starts did not finish loading).\nLoading plain Discord…" : "Loading Discord (" + modeName() + " mode)…", false);
        web.loadUrl(START_URL);
        armWatchdog();
        if (autoSafe) Toast.makeText(this, "Safe mode on — use ⋯ > Mode to change it", Toast.LENGTH_LONG).show();
    }

    private void grant(PermissionRequest req) {
        req.grant(req.getResources());
        try { Intent i = new Intent(this, VoiceService.class); if (Build.VERSION.SDK_INT >= 26) startForegroundService(i); else startService(i); } catch (Exception ignored) {}
    }

    @Override public void onRequestPermissionsResult(int code, String[] p, int[] g) {
        if (code == REQ_MIC && pendingPerm != null) {
            if (g.length > 0 && g[0] == PackageManager.PERMISSION_GRANTED) grant(pendingPerm); else pendingPerm.deny();
            pendingPerm = null;
        }
    }

    @Override public void onBackPressed() { if (web.canGoBack()) web.goBack(); else super.onBackPressed(); }
    @Override protected void onDestroy() { stopService(new Intent(this, VoiceService.class)); if (web != null) web.destroy(); super.onDestroy(); }
}
