package de.leafypaw.squirrel;

import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.os.*;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import androidx.webkit.WebStorageCompat;
import androidx.webkit.WebViewFeature;
import java.io.ByteArrayInputStream;

public final class MainActivity extends Activity {
    private LinearLayout root;
    private SharedPreferences prefs;
    private WebView browser;
    private ServerOrigin server;
    private PermissionRequest pending;
    private AlertDialog cameraDialog;
    private int cameraRequestCode;
    private int nextCameraCode = 1;
    private boolean cameraApproved;
    private boolean foreground;
    private boolean switching;

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    public void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences("workspace", MODE_PRIVATE);
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.rgb(8,44,36));
        root.setOnApplyWindowInsetsListener((v,i) -> {
            v.setPadding(i.getSystemWindowInsetLeft(),i.getSystemWindowInsetTop(),
                         i.getSystemWindowInsetRight(),i.getSystemWindowInsetBottom());
            return i;
        });
        setContentView(root);
        WebView.setWebContentsDebuggingEnabled(false);
        if (Build.VERSION.SDK_INT >= 33) getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0,this::back);
        choose(false);
    }

    private TextView label(int id, int size) {
        TextView text = new TextView(this);
        text.setText(id);
        text.setTextSize(size);
        text.setTextColor(Color.WHITE);
        text.setGravity(Gravity.CENTER);
        text.setPadding(dp(12),dp(8),dp(12),dp(8));
        return text;
    }

    private void choose(boolean error) {
        closeBrowser();
        ScrollView scroll = new ScrollView(this);
        LinearLayout form = new LinearLayout(this);
        form.setOrientation(LinearLayout.VERTICAL);
        form.setGravity(Gravity.CENTER);
        form.setPadding(dp(24),dp(32),dp(24),dp(24));
        ImageView logo = new ImageView(this);
        logo.setImageResource(R.drawable.squirrel);
        form.addView(logo,dp(110),dp(110));
        form.addView(label(R.string.title,26));
        form.addView(label(error ? R.string.failed : R.string.hint,16));
        EditText address = new EditText(this);
        address.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI);
        address.setSingleLine();
        address.setHint(R.string.address);
        address.setHintTextColor(0xffabd3c5);
        address.setTextColor(Color.WHITE);
        String previous = prefs.getString("origin","");
        address.setText(previous);
        form.addView(address,-1,dp(68));
        Button connect = new Button(this);
        connect.setText(R.string.connect);
        connect.setOnClickListener(v -> {
            ServerOrigin next;
            try { next = ServerOrigin.parse(address.getText().toString()); }
            catch (IllegalArgumentException ex) { address.setError(getString(R.string.invalid)); return; }
            if (prefs.getBoolean("cleanup",false)) change(next);
            else if (previous.equals(next.url)) open(next);
            else if (previous.isEmpty()) change(next);
            else new AlertDialog.Builder(this).setTitle(R.string.change_title).setMessage(R.string.change_hint)
                .setNegativeButton(android.R.string.cancel,null)
                .setPositiveButton(R.string.change,(d,w) -> change(next)).show();
        });
        form.addView(connect,-1,dp(56));
        scroll.addView(form);
        scroll.setFillViewport(true);
        root.addView(scroll,-1,-1);
    }

    private void change(ServerOrigin next) {
        if (switching) return;
        switching = true;
        root.removeAllViews();
        if (prefs.getString("origin","").isEmpty() && !prefs.getBoolean("cleanup",false)) {
            finishChange(next);
            return;
        }
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)) {
            switching = false;
            choose(false);
            new AlertDialog.Builder(this).setMessage(R.string.update_webview)
                .setPositiveButton(android.R.string.ok,null).show();
            return;
        }
        // An interrupted switch must finish clearing the old profile before any navigation.
        if (!prefs.edit().putBoolean("cleanup",true).commit()) {
            switching = false;
            choose(true);
            return;
        }
        WebStorageCompat.deleteBrowsingData(WebStorage.getInstance(),() -> finishChange(next));
    }

    private void finishChange(ServerOrigin next) {
        CookieManager cookies = CookieManager.getInstance();
        cookies.flush();
        switching = false;
        if (isFinishing() || isDestroyed()) return;
        if (!cookies.hasCookies() && prefs.edit().putString("origin",next.url).remove("cleanup").commit()) open(next);
        else choose(true);
    }

    private void open(ServerOrigin origin) {
        server = origin;
        root.removeAllViews();
        TextView bar = label(R.string.back,14);
        bar.setText("‹   " + origin.url);
        bar.setContentDescription(getString(R.string.back) + " · " + origin.url);
        bar.setOnClickListener(v -> choose(false));
        root.addView(bar,-1,dp(48));
        browser = new WebView(this);
        WebSettings settings = browser.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setGeolocationEnabled(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(browser,false);
        browser.setWebViewClient(new WebViewClient() {
            @Override public void onPageStarted(WebView v,String url,android.graphics.Bitmap icon) {
                if (browser != v) return;
                resolve(pending,false);
                if (!origin.allows(url)) {
                    v.stopLoading();
                    v.post(() -> { if (browser == v) choose(true); });
                }
            }
            public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest r) {
                return !origin.allows(r.getUrl().toString());
            }
            public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest r) {
                if (origin.allows(r.getUrl().toString())) return null;
                return new WebResourceResponse("text/plain","UTF-8",403,"Blocked",null,new ByteArrayInputStream(new byte[0]));
            }
            public void onReceivedError(WebView v,WebResourceRequest r,WebResourceError e) {
                if (r.isForMainFrame()) v.post(() -> { if (browser == v) choose(true); });
            }
            @Override public void onReceivedSslError(WebView v,SslErrorHandler handler,SslError error) {
                handler.cancel();
                v.post(() -> { if (browser == v) choose(true); });
            }
        });
        browser.setWebChromeClient(new WebChromeClient() {
            public void onPermissionRequest(PermissionRequest request) {
                String[] types = request.getResources();
                if (server != origin || pending != null || !foreground || browser == null
                        || !origin.allows(browser.getUrl()) || !origin.allows(request.getOrigin().toString())
                        || types.length != 1 || !PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(types[0])) {
                    request.deny();
                    return;
                }
                pending = request;
                cameraDialog = new AlertDialog.Builder(MainActivity.this).setTitle(origin.url).setMessage(R.string.camera)
                    .setNegativeButton(android.R.string.cancel,(d,w) -> resolve(request,false))
                    .setOnCancelListener(d -> resolve(request,false))
                    .setPositiveButton(R.string.allow,(d,w) -> {
                        if (pending != request) return;
                        if (!foreground || server != origin) resolve(request,false);
                        else if (checkSelfPermission(android.Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
                            resolve(request,true);
                        else {
                            cameraRequestCode = nextCameraCode++;
                            if (nextCameraCode > 65535) nextCameraCode = 1;
                            requestPermissions(new String[]{android.Manifest.permission.CAMERA},cameraRequestCode);
                        }
                    }).show();
            }
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pending == request) clearCameraRequest();
            }
        });
        root.addView(browser,-1,0);
        ((LinearLayout.LayoutParams)browser.getLayoutParams()).weight = 1;
        browser.loadUrl(origin.url + getString(R.string.start_path));
    }

    private void clearCameraRequest() {
        pending = null;
        cameraRequestCode = 0;
        cameraApproved = false;
        if (cameraDialog != null) {
            cameraDialog.dismiss();
            cameraDialog = null;
        }
    }

    private void resolve(PermissionRequest request,boolean allowed) {
        if (request == null || pending != request) return;
        clearCameraRequest();
        if (allowed && foreground && !isFinishing() && !isDestroyed() && browser != null
                && checkSelfPermission(android.Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
                && server.allows(browser.getUrl()) && server.allows(request.getOrigin().toString()))
            request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
        else request.deny();
    }

    public void onRequestPermissionsResult(int code,String[] permissions,int[] results) {
        super.onRequestPermissionsResult(code,permissions,results);
        if (pending == null || cameraRequestCode == 0 || code != cameraRequestCode) return;
        cameraRequestCode = 0;
        if (permissions.length != 1 || !android.Manifest.permission.CAMERA.equals(permissions[0])
                || results.length != 1 || results[0] != PackageManager.PERMISSION_GRANTED) {
            resolve(pending,false);
            return;
        }
        // Android can report the result before the activity resumes.
        if (foreground) resolve(pending,true);
        else cameraApproved = true;
    }

    private void closeBrowser() {
        resolve(pending,false);
        root.removeAllViews();
        if (browser != null) {
            WebView old = browser;
            browser = null;
            server = null;
            old.destroy();
        }
    }

    private void back() {
        if (browser == null) finish();
        else if (browser.canGoBack()) browser.goBack();
        else choose(false);
    }

    public void onBackPressed() { back(); }
    protected void onPause() {
        foreground = false;
        if (browser != null) {
            // Android pauses the Activity for its own permission sheet. Pausing
            // WebView here hides the page and closes the scanner mid-request.
            if (cameraRequestCode == 0) browser.onPause();
            CookieManager.getInstance().flush();
        }
        super.onPause();
    }
    @Override protected void onStop() {
        if (browser != null && cameraRequestCode != 0) browser.onPause();
        resolve(pending,false);
        super.onStop();
    }
    protected void onResume() {
        super.onResume();
        foreground = true;
        if (browser != null) browser.onResume();
        if (cameraApproved) resolve(pending,true);
    }
    protected void onDestroy() { closeBrowser(); super.onDestroy(); }
}
