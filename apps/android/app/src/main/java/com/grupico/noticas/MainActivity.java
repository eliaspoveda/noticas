package com.grupico.noticas;

import android.util.Base64;
import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.Dialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.ContentObserver;
import android.graphics.Color;
import android.graphics.Insets;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.Settings;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsAnimation;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import android.window.OnBackInvokedDispatcher;

import androidx.core.content.FileProvider;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardOpenOption;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

public final class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final String ORIGIN = "https://" + HOST;
    private static final String ENTRY = ORIGIN + "/index.html";
    private static final int OPEN_BACKUP = 1;
    private static final int SAVE_BACKUP = 2;
    private static final int NOTIFICATIONS = 3;
    private static final int TAKE_PHOTO = 4;
    private static final int MAX_SHARES = 4;
    private static final int MAX_SHARE_CHARS = 10301;
    // As many pictures as a note or task can hold. The page shrinks each one, so only an absurd file is refused.
    private static final int MAX_SHARED_IMAGES = 10;
    private static final long MAX_SHARED_IMAGE_BYTES = 64L * 1024 * 1024;
    private static final int MAX_BACKUP_CHARS = 16 * 1024 * 1024;
    // The backup, an account's whole image quota, and the zip's own records.
    private static final long MAX_BACKUP_ZIP_BYTES = 128L * 1024 * 1024;
    // Controls Android draws itself follow the shown Noticas theme; see res/values/theme_accents.xml.
    private static final Map<String, Integer> THEME_OVERLAYS = Map.ofEntries(
            Map.entry("catppuccin-latte", R.style.ThemeOverlay_Noticas_CatppuccinLatte),
            Map.entry("rose-pine", R.style.ThemeOverlay_Noticas_RosePine),
            Map.entry("flexoki-light", R.style.ThemeOverlay_Noticas_FlexokiLight),
            Map.entry("tokyo-night", R.style.ThemeOverlay_Noticas_TokyoNight),
            Map.entry("gruvbox", R.style.ThemeOverlay_Noticas_Gruvbox),
            Map.entry("kanagawa", R.style.ThemeOverlay_Noticas_Kanagawa),
            Map.entry("lupine", R.style.ThemeOverlay_Noticas_Lupine),
            Map.entry("white", R.style.ThemeOverlay_Noticas_White),
            Map.entry("anduril-bluechip", R.style.ThemeOverlay_Noticas_AndurilBluechip),
            Map.entry("catppuccin", R.style.ThemeOverlay_Noticas_Catppuccin),
            Map.entry("ethereal", R.style.ThemeOverlay_Noticas_Ethereal),
            Map.entry("everforest", R.style.ThemeOverlay_Noticas_Everforest),
            Map.entry("hackerman", R.style.ThemeOverlay_Noticas_Hackerman),
            Map.entry("jade-horse", R.style.ThemeOverlay_Noticas_JadeHorse),
            Map.entry("last-horizon", R.style.ThemeOverlay_Noticas_LastHorizon),
            Map.entry("lumon", R.style.ThemeOverlay_Noticas_Lumon),
            Map.entry("matte-black", R.style.ThemeOverlay_Noticas_MatteBlack),
            Map.entry("miasma", R.style.ThemeOverlay_Noticas_Miasma),
            Map.entry("nord", R.style.ThemeOverlay_Noticas_Nord),
            Map.entry("retro-82", R.style.ThemeOverlay_Noticas_Retro82),
            Map.entry("ristretto", R.style.ThemeOverlay_Noticas_Ristretto),
            Map.entry("solitude", R.style.ThemeOverlay_Noticas_Solitude),
            Map.entry("starship", R.style.ThemeOverlay_Noticas_Starship),
            Map.entry("vantablack", R.style.ThemeOverlay_Noticas_Vantablack),
            Map.entry("miri-rosa", R.style.ThemeOverlay_Noticas_MiriRosa));

    // Noticas's sounds stop getting louder once media volume passes this share of its steps: past it, the page plays
    // them quieter by as much as the volume rose, so they never play at full volume.
    private static final float SOUND_CEILING = 0.6f;

    private final ArrayList<Bundle> shares = new ArrayList<>();
    private final Runnable reminderActionsListener = this::deliverReminderActions;
    // The task of a tapped reminder notification, shown once the board is ready.
    private String openTask;
    private float sentSoundLevel = -1;
    // Android has no public callback for volume changes; they are written to the system settings, which can be watched.
    private final ContentObserver volumeObserver = new ContentObserver(new Handler(Looper.getMainLooper())) {
        @Override
        public void onChange(boolean selfChange) {
            sendSoundLevel();
        }
    };
    private WebView web;
    private WorkspaceRefreshLayout refreshLayout;
    private WebMessagePort port;
    private boolean keyboardVisible;
    private int bottomSafeInset;
    private WorkspaceInsets insets;
    private boolean boardReady;
    private boolean resumed;
    private boolean exportPending;
    private String receivingBackup;
    private long receivedBackupBytes;
    private ValueCallback<Uri[]> fileChooser;
    private File pendingBackup;
    // Shared pictures are copied here, as the sharing app's permission to read them may end before the page does.
    private File sharedImages;
    private File photos;
    private File photo;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Reminders.actionsListener = reminderActionsListener;
        pendingBackup = new File(getCacheDir(), "pending-noticas-backup.json");
        sharedImages = new File(getCacheDir(), "shared");
        photos = new File(getCacheDir(), "photos");
        if (state == null) {
            pendingBackup.delete();
            clear(sharedImages);
            clear(photos);
            acceptShare(getIntent());
            acceptOpenTask(getIntent());
        } else {
            openTask = state.getString("openTask");
            ArrayList<Bundle> saved = state.getParcelableArrayList("shares");
            if (saved != null) shares.addAll(saved);
            exportPending = state.getBoolean("exportPending") && pendingBackup.isFile();
        }

        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        }
        try {
            showWorkspace();
        } catch (RuntimeException failure) {
            showWebViewWarning();
        }
    }

    private void showWebViewWarning() {
        Dialog warning = new Dialog(this);
        warning.requestWindowFeature(Window.FEATURE_NO_TITLE);
        warning.setTitle(R.string.webview_warning_title);
        warning.setContentView(R.layout.webview_warning);
        warning.setCanceledOnTouchOutside(true);
        warning.setOnDismissListener(dialog -> finish());
        warning.findViewById(R.id.close_webview_warning).setOnClickListener(view -> warning.dismiss());

        Window window = warning.getWindow();
        window.setBackgroundDrawableResource(android.R.color.transparent);
        window.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
        window.setDimAmount(0.44f);
        warning.show();
        int widthDp = Math.min(350, getResources().getConfiguration().screenWidthDp - 24);
        int width = Math.round(widthDp * getResources().getDisplayMetrics().density);
        window.setLayout(width, WindowManager.LayoutParams.WRAP_CONTENT);
    }

    // Scripts come from the installed bundle. Remote navigation opens in Android’s browser.
    @SuppressLint("SetJavaScriptEnabled")
    private void showWorkspace() {
        getWindow().setDecorFitsSystemWindows(false);
        getWindow().setStatusBarContrastEnforced(false);
        getWindow().setNavigationBarContrastEnforced(false);
        if (Build.VERSION.SDK_INT < 35) {
            getWindow().setStatusBarColor(Color.TRANSPARENT);
            getWindow().setNavigationBarColor(Color.TRANSPARENT);
        }
        FrameLayout frame = new FrameLayout(this);
        frame.setBackgroundColor(getColor(R.color.workspace_background));
        insets = new WorkspaceInsets(frame);
        frame.setOnApplyWindowInsetsListener(insets);
        frame.setWindowInsetsAnimationCallback(insets);

        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true);
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.workspace_background));
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setMixedContentMode(android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.getSettings().setTextZoom(getResources().getConfiguration().fontScale >= 1.0f
                ? Math.round(getResources().getConfiguration().fontScale * 100) : 100);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new WorkspaceClient());
        web.setWebChromeClient(new WorkspaceChrome());
        // The WebView vibrates on its own when it sees a long press, on top of the board's pickup
        // haptic. The board asks for every haptic itself, through the layout around the WebView.
        web.setHapticFeedbackEnabled(false);
        refreshLayout = new WorkspaceRefreshLayout(this, web);
        refreshLayout.setOnRefreshListener(this::refreshWorkspace);
        frame.addView(refreshLayout, new FrameLayout.LayoutParams(-1, -1));
        setContentView(frame);
        web.loadUrl(ENTRY);
    }

    // Normally the WebView ends at the keyboard's top. While the page asks for the keyboard to overlay it,
    // as the new-task sheet does, the WebView keeps its size and the page is told how far and how fast the
    // keyboard will slide, so it can move the sheet in one compositor animation instead of re-laying out
    // the whole page on every frame.
    private final class WorkspaceInsets extends WindowInsetsAnimation.Callback
            implements View.OnApplyWindowInsetsListener {
        private static final int EASING_SAMPLES = 24;
        private final View frame;
        private WindowInsets target;
        private WindowInsetsAnimation keyboard;
        private int keyboardBottom;
        private boolean overlay;
        private boolean overlayReleased;
        private boolean streaming;
        private float sentLift = -1;
        private final Runnable endOverlay = () -> {
            if (!overlayReleased || keyboard != null) return;
            overlay = false;
            overlayReleased = false;
            if (target != null) apply(target);
        };

        WorkspaceInsets(View frame) {
            super(DISPATCH_MODE_STOP);
            this.frame = frame;
        }

        void setOverlay(boolean enabled) {
            frame.removeCallbacks(endOverlay);
            if (enabled) {
                overlayReleased = false;
                if (overlay) return;
                overlay = true;
                sentLift = -1;
                if (target != null) apply(target);
                return;
            }
            if (!overlay) return;
            // Wait for the keyboard to slide away so the page isn't resized twice on the way out.
            overlayReleased = true;
            if (!keyboardVisible) endOverlay.run();
            else frame.postDelayed(endOverlay, 600);
        }

        void reset() {
            frame.removeCallbacks(endOverlay);
            overlay = false;
            overlayReleased = false;
            if (target != null) apply(target);
        }

        @Override
        public WindowInsets onApplyWindowInsets(View view, WindowInsets insets) {
            target = insets;
            // Android dispatches the final insets before it draws the first animation frame.
            if (keyboard == null) keyboardBottom = insets.getInsets(WindowInsets.Type.ime()).bottom;
            apply(insets);
            return WindowInsets.CONSUMED;
        }

        @Override
        public void onPrepare(WindowInsetsAnimation animation) {
            if ((animation.getTypeMask() & WindowInsets.Type.ime()) != 0) keyboard = animation;
        }

        @Override
        public WindowInsetsAnimation.Bounds onStart(WindowInsetsAnimation animation, WindowInsetsAnimation.Bounds bounds) {
            if (animation != keyboard || !overlay || target == null) return bounds;
            int bars = navigationBottom(target);
            float from = lift(keyboardBottom, bars);
            float to = lift(target.getInsets(WindowInsets.Type.ime()).bottom, bars);
            long duration = animation.getDurationMillis();
            // A keyboard following the finger has no set duration, so the page follows it frame by frame.
            streaming = duration <= 0;
            if (!streaming) sendKeyboardMove(from, to, duration, easing(animation.getInterpolator()));
            return bounds;
        }

        @Override
        public WindowInsets onProgress(WindowInsets insets, List<WindowInsetsAnimation> running) {
            if (keyboard != null && running.contains(keyboard)) {
                keyboardBottom = insets.getInsets(WindowInsets.Type.ime()).bottom;
                apply(insets);
                if (overlay && streaming) {
                    float now = lift(keyboardBottom, navigationBottom(insets));
                    sendKeyboardMove(now, now, 0, "linear");
                }
            }
            return insets;
        }

        @Override
        public void onEnd(WindowInsetsAnimation animation) {
            if (keyboard != animation) return;
            keyboard = null;
            streaming = false;
            if (target != null) onApplyWindowInsets(frame, target);
            if (overlayReleased && !keyboardVisible) endOverlay.run();
        }

        private void apply(WindowInsets insets) {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            setKeyboardVisible(keyboard != null || keyboardBottom > bars.bottom || insets.isVisible(WindowInsets.Type.ime()));
            frame.setPadding(bars.left, bars.top, bars.right, overlay ? 0 : keyboardBottom);
            // Let the WebView draw behind the navigation bar, and pass on the part the keyboard doesn't cover.
            // An overlaid keyboard leaves that inset to the page, which lifts its sheet above the keyboard.
            int safeInset = overlay ? bars.bottom : Math.max(0, bars.bottom - keyboardBottom);
            if (bottomSafeInset != safeInset) {
                bottomSafeInset = safeInset;
                sendBottomSafeInset();
            }
            if (overlay && keyboard == null) {
                float now = lift(keyboardBottom, bars.bottom);
                if (now != sentLift) sendKeyboardMove(now, now, 0, "linear");
            }
        }

        private int navigationBottom(WindowInsets insets) {
            return insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout()).bottom;
        }

        // How far above the navigation bar the keyboard reaches, in CSS pixels.
        private float lift(int keyboard, int bars) {
            return Math.max(0, keyboard - bars) / getResources().getDisplayMetrics().density;
        }

        // Android's keyboard curve as a CSS easing, so the page's animation matches the keyboard's frame for frame.
        private String easing(android.view.animation.Interpolator interpolator) {
            if (interpolator == null) return "linear";
            StringBuilder css = new StringBuilder("linear(");
            for (int i = 0; i <= EASING_SAMPLES; i++) {
                if (i > 0) css.append(',');
                css.append(String.format(Locale.ROOT, "%.4f", interpolator.getInterpolation(i / (float) EASING_SAMPLES)));
            }
            return css.append(')').toString();
        }

        private void sendKeyboardMove(float from, float to, long duration, String easing) {
            sentLift = to;
            if (port == null) return;
            port.postMessage(new WebMessage("{\"type\":\"keyboardMove\",\"from\":" + from + ",\"to\":" + to
                    + ",\"duration\":" + duration + ",\"easing\":\"" + easing + "\"}"));
        }
    }

    private void setKeyboardVisible(boolean visible) {
        if (keyboardVisible == visible) return;
        keyboardVisible = visible;
        sendKeyboardVisibility();
    }

    private void sendKeyboardVisibility() {
        if (port != null) port.postMessage(new WebMessage("{\"type\":\"keyboard\",\"visible\":" + keyboardVisible + "}"));
    }

    private void sendBottomSafeInset() {
        if (port == null) return;
        float cssPixels = bottomSafeInset / getResources().getDisplayMetrics().density;
        port.postMessage(new WebMessage("{\"type\":\"bottomSafeInset\",\"value\":" + cssPixels + "}"));
    }

    private void sendSoundLevel() {
        if (port == null) return;
        float level = Math.round(soundLevel() * 1000) / 1000f;
        if (level == sentSoundLevel) return;
        sentSoundLevel = level;
        port.postMessage(new WebMessage("{\"type\":\"soundLevel\",\"value\":" + level + "}"));
    }

    // The gain that brings media volume above the ceiling back down to the ceiling's loudness, from the device's own
    // volume curve for its speaker.
    private float soundLevel() {
        AudioManager audio = getSystemService(AudioManager.class);
        if (audio == null) return 1;
        int stream = AudioManager.STREAM_MUSIC;
        int max = audio.getStreamMaxVolume(stream);
        int index = audio.getStreamVolume(stream);
        int ceiling = Math.round(max * SOUND_CEILING);
        if (max <= 0 || index <= ceiling) return 1;
        float overDb;
        try {
            overDb = audio.getStreamVolumeDb(stream, index, AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)
                    - audio.getStreamVolumeDb(stream, ceiling, AudioDeviceInfo.TYPE_BUILTIN_SPEAKER);
        } catch (IllegalArgumentException unsupported) {
            overDb = Float.NaN;
        }
        // Without the curve, take the steps as spread evenly over about 45 dB, as typical phone curves are.
        if (Float.isNaN(overDb) || Float.isInfinite(overDb)) overDb = 45f * (index - ceiling) / max;
        return (float) Math.pow(10, -Math.max(0, overDb) / 20);
    }

    private static boolean localOrigin(Uri uri) {
        return "https".equals(uri.getScheme()) && HOST.equals(uri.getAuthority());
    }

    private class WorkspaceClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (!localOrigin(url)) return null; // The app CSP allows connections only to the configured Supabase origin.
            String path = url.getEncodedPath();
            if (path != null && path.startsWith("/shared/")) return sharedImage(path.substring("/shared/".length()));
            if (path != null && (path.equals("/index.html") || path.equals("/favicon.svg")
                    || path.matches("/src/[A-Za-z0-9.-]+"))) {
                try {
                    String mime = path.endsWith(".js") ? "text/javascript"
                            : path.endsWith(".css") ? "text/css"
                            : path.endsWith(".woff2") ? "font/woff2"
                            : path.endsWith(".svg") ? "image/svg+xml"
                            : path.endsWith(".jpg") ? "image/jpeg"
                            : path.endsWith(".html") ? "text/html" : "text/plain";
                    return new WebResourceResponse(mime, "UTF-8", 200, "OK",
                            Map.of("Cache-Control", "no-store", "X-Content-Type-Options", "nosniff",
                                    "Content-Security-Policy", "frame-ancestors 'none'",
                                    "Referrer-Policy", "no-referrer"),
                            getAssets().open(path.substring(1)));
                } catch (IOException missing) {
                    // A missing bundle resource must never be fetched from the network.
                }
            }
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", Map.of(),
                    new ByteArrayInputStream(new byte[0]));
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (request.isForMainFrame() && localOrigin(url) && "/index.html".equals(url.getPath())) return false;
            if (request.isForMainFrame() && request.hasGesture() && !localOrigin(url)) openLink(url);
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
            closePort();
            if (insets != null) insets.reset();
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (port != null || !localOrigin(Uri.parse(url))) return;
            WebMessagePort[] ports = view.createWebMessageChannel();
            port = ports[0];
            port.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
                @Override
                public void onMessage(WebMessagePort source, WebMessage message) {
                    if (source == port) onWorkspaceMessage(message.getData());
                }
            });
            view.postWebMessage(new WebMessage("noticas-android", new WebMessagePort[]{ports[1]}), Uri.parse(ORIGIN));
            sendKeyboardVisibility();
            sendBottomSafeInset();
            sentSoundLevel = -1;
            sendSoundLevel();
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            closePort();
            refreshLayout.removeView(view);
            view.destroy();
            web = null;
            recreate();
            return true;
        }
    }

    // A picture shared to Noticas, read by the page from the app's own origin.
    private WebResourceResponse sharedImage(String id) {
        File file = new File(sharedImages, id);
        if (id.matches("[0-9a-f-]{36}") && file.isFile()) {
            try {
                return new WebResourceResponse("application/octet-stream", null, 200, "OK",
                        Map.of("Cache-Control", "no-store", "X-Content-Type-Options", "nosniff"), new FileInputStream(file));
            } catch (IOException gone) {
                // Answered as missing below.
            }
        }
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", Map.of(),
                new ByteArrayInputStream(new byte[0]));
    }

    private class WorkspaceChrome extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> result, FileChooserParams params) {
            if (fileChooser != null) fileChooser.onReceiveValue(null);
            fileChooser = result;
            // Add image asks for pictures, several at once, or for a photo; restoring a backup asks for one file of any kind.
            boolean images = false;
            for (String type : params.getAcceptTypes()) images |= type != null && type.startsWith("image/");
            if (images && params.isCaptureEnabled()) {
                takePhoto();
                return true;
            }
            Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(images ? "image/*" : "*/*")
                    .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
            try {
                startActivityForResult(picker, OPEN_BACKUP);
            } catch (ActivityNotFoundException unavailable) {
                fileChooser = null;
                result.onReceiveValue(null);
                notice("Android Files is unavailable.");
            }
            return true;
        }
    }

    // The camera app saves the photo into a file of Noticas's own, so it needs no camera permission and the photo
    // stays out of the gallery.
    private void takePhoto() {
        try {
            if (!photos.isDirectory() && !photos.mkdirs()) throw new IOException("No photo folder");
            photo = new File(photos, UUID.randomUUID() + ".jpg");
            Uri output = FileProvider.getUriForFile(this, getPackageName() + ".photos", photo);
            Intent camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                    .putExtra(MediaStore.EXTRA_OUTPUT, output)
                    .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            // Some camera apps only find the output through the clip.
            camera.setClipData(ClipData.newRawUri("", output));
            startActivityForResult(camera, TAKE_PHOTO);
        } catch (ActivityNotFoundException | IOException | IllegalArgumentException | SecurityException unavailable) {
            photo = null;
            ValueCallback<Uri[]> callback = fileChooser;
            fileChooser = null;
            if (callback != null) callback.onReceiveValue(null);
            notice("No camera app is available to take a photo.");
        }
    }

    private void openLink(Uri url) {
        String scheme = url.getScheme();
        if (!"https".equals(scheme) && !"http".equals(scheme)) return;
        if (url.getHost() == null || url.getUserInfo() != null) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (ActivityNotFoundException unavailable) {
            notice("No browser is available to open this link.");
        }
    }

    private void onWorkspaceMessage(String data) {
        if (data == null) return;
        try {
            JSONObject message = new JSONObject(data);
            switch (message.optString("type")) {
                case "ready":
                    boardReady = true;
                    deliverOpenTask();
                    deliverReminderActions();
                    deliverShare();
                    break;
                case "refreshReady":
                    refreshLayout.setEnabled(true);
                    break;
                case "refreshFinished":
                    refreshLayout.setRefreshing(false);
                    break;
                case "shareFinished":
                    if (!shares.isEmpty() && shares.get(0).getString("id").equals(message.optString("id"))) {
                        Bundle finished = shares.remove(0);
                        deleteSharedImages(finished);
                        if (!shares.isEmpty()) deliverShare();
                        else if (finished.getBoolean("returnAfter")) {
                            // Shared from another app: go back to it once the task is saved or discarded.
                            String listName = message.optString("listName");
                            if (!listName.isEmpty()) notice("Added to " + listName + ".");
                            moveTaskToBack(true);
                        }
                    }
                    break;
                case "shareTargets":
                    JSONArray targets = message.optJSONArray("targets");
                    if (targets != null) ShareTargets.replace(this, targets);
                    break;
                case "exportBackup":
                    String backup = message.optString("backup");
                    String filename = message.optString("filename");
                    if (backup.length() <= MAX_BACKUP_CHARS
                            && filename.matches("noticas-backup-[0-9-]+(?:-(?:device|cloud|recovery))?\\.json")) {
                        exportBackup(backup, filename);
                    } else {
                        notice("This backup could not be exported.");
                    }
                    break;
                // A backup with pictures is a .zip, which arrives in pieces and is saved once the last one is in.
                case "exportBackupStart":
                    String zipName = message.optString("filename");
                    receivingBackup = null;
                    if (!exportPending && zipName.matches("noticas-backup-[0-9-]+\\.zip")) {
                        pendingBackup.delete();
                        receivingBackup = zipName;
                        receivedBackupBytes = 0;
                    } else {
                        notice("This backup could not be exported.");
                    }
                    break;
                case "exportBackupPiece":
                    if (receivingBackup != null && !appendBackup(message.optString("data"))) {
                        receivingBackup = null;
                        pendingBackup.delete();
                        notice("This backup could not be exported.");
                    }
                    break;
                case "exportBackupEnd":
                    if (receivingBackup != null) {
                        String received = receivingBackup;
                        receivingBackup = null;
                        saveBackup(received, "application/zip");
                    }
                    break;
                case "reminders":
                    JSONArray reminders = message.optJSONArray("reminders");
                    if (reminders != null) Reminders.replace(this, reminders);
                    break;
                case "reminderActionsApplied":
                    Reminders.applied(this, message.optJSONArray("keys"));
                    break;
                case "requestNotifications":
                    requestNotifications();
                    break;
                case "keyboardOverlay":
                    if (insets != null) insets.setOverlay(message.optBoolean("enabled"));
                    break;
                case "haptic":
                    refreshLayout.performHapticFeedback(hapticFeedback(message.optString("kind")));
                    break;
                case "appearance":
                    String background = message.optString("background");
                    if (background.matches("#[0-9a-fA-F]{6}")) {
                        updateAppearance(Color.parseColor(background), message.optBoolean("dark"),
                                THEME_OVERLAYS.get(message.optString("palette")));
                    }
                    break;
            }
        } catch (JSONException invalid) {
            // Only messages from the app's bundled board are part of this protocol.
        }
    }

    // The board names the moment; Android picks the matching system feedback, which follows the
    // system's touch feedback setting.
    private static int hapticFeedback(String kind) {
        switch (kind) {
            case "confirm":
                return HapticFeedbackConstants.CONFIRM;
            case "reject":
                return HapticFeedbackConstants.REJECT;
            case "pickup":
                return Build.VERSION.SDK_INT >= 34 ? HapticFeedbackConstants.DRAG_START : HapticFeedbackConstants.LONG_PRESS;
            case "slot":
                return Build.VERSION.SDK_INT >= 34 ? HapticFeedbackConstants.SEGMENT_FREQUENT_TICK : HapticFeedbackConstants.CLOCK_TICK;
            case "step":
                return Build.VERSION.SDK_INT >= 34 ? HapticFeedbackConstants.SEGMENT_TICK : HapticFeedbackConstants.CLOCK_TICK;
            case "threshold":
                return Build.VERSION.SDK_INT >= 34 ? HapticFeedbackConstants.GESTURE_THRESHOLD_ACTIVATE : HapticFeedbackConstants.CONTEXT_CLICK;
            default:
                return HapticFeedbackConstants.CLOCK_TICK;
        }
    }

    // Asked when someone sets a reminder, so the request explains itself.
    private void requestNotifications() {
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATIONS);
        } else if (!getSystemService(android.app.NotificationManager.class).areNotificationsEnabled()) {
            notice("Turn on notifications for Noticas in Android Settings to get reminders.");
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == NOTIFICATIONS && (results.length == 0 || results[0] != PackageManager.PERMISSION_GRANTED)) {
            notice("Turn on notifications for Noticas in Android Settings to get reminders.");
        }
    }

    private void refreshWorkspace() {
        if (port == null) {
            refreshLayout.setRefreshing(false);
            return;
        }
        port.postMessage(new WebMessage("{\"type\":\"refresh\"}"));
    }

    private void updateAppearance(int background, boolean dark, Integer overlay) {
        // Dialogs and selection handles created from now on read the activity's theme, so they pick this up.
        if (overlay != null) getTheme().applyStyle(overlay, true);
        web.setBackgroundColor(background);
        ((View) refreshLayout.getParent()).setBackgroundColor(background);
        refreshLayout.setColorSchemeColors(dark ? Color.WHITE : Color.BLACK);
        refreshLayout.setProgressBackgroundColorSchemeColor(dark ? 0xff333333 : Color.WHITE);
        WindowInsetsController controller = getWindow().getInsetsController();
        if (controller == null) return;
        int lightBars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
        controller.setSystemBarsAppearance(dark ? 0 : lightBars, lightBars);
    }

    private void exportBackup(String backup, String filename) {
        if (exportPending) return;
        try {
            Files.write(pendingBackup.toPath(), backup.getBytes(StandardCharsets.UTF_8));
        } catch (IOException error) {
            pendingBackup.delete();
            notice("Couldn’t open Android Files to save the backup.");
            return;
        }
        saveBackup(filename, "application/json");
    }

    // Adds one piece of a .zip backup to the file waiting to be saved; false when it can't be kept.
    private boolean appendBackup(String base64) {
        try {
            byte[] piece = Base64.decode(base64, Base64.DEFAULT);
            receivedBackupBytes += piece.length;
            if (piece.length == 0 || receivedBackupBytes > MAX_BACKUP_ZIP_BYTES) return false;
            Files.write(pendingBackup.toPath(), piece, StandardOpenOption.CREATE, StandardOpenOption.APPEND);
            return true;
        } catch (IOException | IllegalArgumentException error) {
            return false;
        }
    }

    // Asks where to save the backup that is waiting in pendingBackup.
    private void saveBackup(String filename, String type) {
        if (exportPending) return;
        exportPending = true;
        try {
            Intent picker = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(type)
                    .putExtra(Intent.EXTRA_TITLE, filename);
            startActivityForResult(picker, SAVE_BACKUP);
        } catch (ActivityNotFoundException | SecurityException error) {
            pendingBackup.delete();
            exportPending = false;
            notice("Couldn’t open Android Files to save the backup.");
        }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        Uri file = result == RESULT_OK && data != null ? data.getData() : null;
        if (file != null && !"content".equals(file.getScheme())) file = null;
        if (code == TAKE_PHOTO) {
            File taken = photo;
            photo = null;
            ValueCallback<Uri[]> callback = fileChooser;
            fileChooser = null;
            boolean kept = result == RESULT_OK && taken != null && taken.length() > 0;
            if (!kept && taken != null) taken.delete();
            if (callback != null) {
                callback.onReceiveValue(kept ? new Uri[]{FileProvider.getUriForFile(this, getPackageName() + ".photos", taken)} : null);
            }
        } else if (code == OPEN_BACKUP && fileChooser != null) {
            ValueCallback<Uri[]> callback = fileChooser;
            fileChooser = null;
            callback.onReceiveValue(chosenFiles(result, data, file));
        } else if (code == SAVE_BACKUP) {
            if (file != null && exportPending) {
                Uri destination = file;
                new Thread(() -> writeBackup(destination), "noticas-backup").start();
            } else {
                pendingBackup.delete();
                exportPending = false;
            }
        }
    }

    // The files chosen in Android Files: one arrives as the intent's data, several as its clip.
    private static Uri[] chosenFiles(int result, Intent data, Uri file) {
        ClipData clip = result == RESULT_OK && data != null ? data.getClipData() : null;
        if (clip == null) return file == null ? null : new Uri[]{file};
        List<Uri> files = new ArrayList<>();
        for (int i = 0; i < clip.getItemCount(); i++) {
            Uri uri = clip.getItemAt(i).getUri();
            if (uri != null && "content".equals(uri.getScheme())) files.add(uri);
        }
        return files.isEmpty() ? null : files.toArray(new Uri[0]);
    }

    private void writeBackup(Uri file) {
        boolean saved;
        try (OutputStream target = getContentResolver().openOutputStream(file, "wt")) {
            if (target == null) throw new IOException("Couldn’t open destination");
            Files.copy(pendingBackup.toPath(), target);
            saved = true;
        } catch (IOException | SecurityException error) {
            saved = false;
        } finally {
            pendingBackup.delete();
        }
        boolean backupSaved = saved;
        String message = saved ? "Noticas backup saved." : "Couldn’t save this backup. Try a different location.";
        runOnUiThread(() -> {
            exportPending = false;
            if (backupSaved && port != null) port.postMessage(new WebMessage("{\"type\":\"backupSaved\"}"));
            if (!isDestroyed()) notice(message);
        });
    }

    private void acceptShare(Intent intent) {
        String action = intent.getAction();
        if (ShareTargets.ADD_TASK.equals(action)) {
            // A list shortcut opened from the launcher starts an empty task in that list.
            String listId = intent.getStringExtra(ShareTargets.EXTRA_LIST);
            intent.removeExtra(ShareTargets.EXTRA_LIST);
            if (listId != null) queueShare("", listId, false);
            return;
        }
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) return;
        String type = intent.getType();
        boolean images = type != null && type.startsWith("image/");
        if (type == null || !type.startsWith("text/") && !images) return;
        String listId = ShareTargets.listId(intent.getStringExtra(Intent.EXTRA_SHORTCUT_ID));
        if (listId != null) ShareTargets.reportUsed(this, listId);
        boolean returnAfter = !resumed;
        String text = sharedText(intent);
        ArrayList<Uri> files = sharedFiles(intent);
        for (String extra : new String[] {Intent.EXTRA_TEXT, Intent.EXTRA_SUBJECT, Intent.EXTRA_STREAM, Intent.EXTRA_SHORTCUT_ID}) {
            intent.removeExtra(extra);
        }
        if (images) {
            // Pictures are copied away from the main thread, as they may come from a slow provider. A caption shared
            // with them fills the new task or note.
            ArrayList<Uri> pictures = new ArrayList<>(files.subList(0, Math.min(files.size(), MAX_SHARED_IMAGES)));
            if (files.size() > MAX_SHARED_IMAGES) notice("A note or task holds up to " + MAX_SHARED_IMAGES + " images.");
            new Thread(() -> {
                Bundle copied = copyImages(pictures);
                runOnUiThread(() -> {
                    ArrayList<String> ids = copied.getStringArrayList("ids");
                    if (isDestroyed()) {
                        deleteSharedImages(copied);
                    } else if (ids == null || ids.isEmpty()) {
                        notice(pictures.size() == 1 ? "This image couldn’t be added to Noticas." : "These images couldn’t be added to Noticas.");
                    } else {
                        if (ids.size() < pictures.size()) notice("Some of these images couldn’t be added to Noticas.");
                        queueShare(text, listId, returnAfter, copied);
                        deliverShare();
                    }
                });
            }, "noticas-share").start();
        } else if (!text.isEmpty()) {
            queueShare(text, listId, returnAfter);
        } else if (!files.isEmpty()) {
            // Text files are read away from the main thread, as they may come from a slow provider.
            new Thread(() -> {
                String contents = readFiles(files);
                runOnUiThread(() -> {
                    if (isDestroyed()) return;
                    if (contents.isEmpty()) notice("This file couldn’t be added to Noticas.");
                    else {
                        queueShare(contents, listId, returnAfter);
                        deliverShare();
                    }
                });
            }).start();
        }
    }

    private static String sharedText(Intent intent) {
        StringBuilder text = new StringBuilder();
        if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
            ArrayList<CharSequence> items = intent.getCharSequenceArrayListExtra(Intent.EXTRA_TEXT);
            if (items != null) for (CharSequence item : items) {
                if (item != null && !item.toString().trim().isEmpty()) text.append(text.length() > 0 ? "\n" : "").append(item.toString().trim());
            }
            return text.toString();
        }
        CharSequence body = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        if (body == null || body.toString().trim().isEmpty()) return "";
        // Browsers share a page's link as the text and its title as the subject.
        CharSequence subject = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT);
        String title = subject == null ? "" : subject.toString().trim();
        return title.isEmpty() || body.toString().contains(title) ? body.toString().trim() : title + "\n" + body.toString().trim();
    }

    @SuppressWarnings("deprecation") // The typed getters need Android 13.
    private static ArrayList<Uri> sharedFiles(Intent intent) {
        ArrayList<Uri> files = new ArrayList<>();
        if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
            ArrayList<Uri> streams = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (streams != null) for (Uri stream : streams) if (stream != null) files.add(stream);
        } else {
            Uri stream = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (stream != null) files.add(stream);
        }
        return files;
    }

    private String readFiles(List<Uri> files) {
        StringBuilder text = new StringBuilder();
        for (Uri file : files) {
            if (text.length() >= MAX_SHARE_CHARS) break;
            if (!"content".equals(file.getScheme())) continue;
            try (InputStream input = getContentResolver().openInputStream(file)) {
                if (input == null) continue;
                // Four bytes per character covers the longest UTF-8 text a task can hold.
                byte[] bytes = new byte[MAX_SHARE_CHARS * 4];
                int length = 0;
                for (int read; length < bytes.length && (read = input.read(bytes, length, bytes.length - length)) > 0; ) length += read;
                String contents = new String(bytes, 0, length, StandardCharsets.UTF_8).replace("\0", "").trim();
                if (!contents.isEmpty()) text.append(text.length() > 0 ? "\n\n" : "").append(contents);
            } catch (IOException | SecurityException | IllegalArgumentException unreadable) {
                // Skip a file the sharing app no longer lets Noticas read.
            }
        }
        return text.toString();
    }

    // Copies shared pictures into the app's cache, under new names the page asks for them by.
    private Bundle copyImages(List<Uri> pictures) {
        ArrayList<String> ids = new ArrayList<>();
        ArrayList<String> types = new ArrayList<>();
        if (!sharedImages.isDirectory()) sharedImages.mkdirs();
        for (Uri picture : pictures) {
            if (!"content".equals(picture.getScheme())) continue;
            String id = UUID.randomUUID().toString();
            File copy = new File(sharedImages, id);
            boolean copied = false;
            try (InputStream input = getContentResolver().openInputStream(picture);
                 OutputStream output = Files.newOutputStream(copy.toPath())) {
                if (input == null) throw new IOException("Unreadable");
                byte[] buffer = new byte[64 * 1024];
                long total = 0;
                for (int read; (read = input.read(buffer)) > 0; ) {
                    total += read;
                    if (total > MAX_SHARED_IMAGE_BYTES) throw new IOException("Too large");
                    output.write(buffer, 0, read);
                }
                copied = total > 0;
            } catch (IOException | SecurityException | IllegalArgumentException unreadable) {
                // Skip a picture the sharing app no longer lets Noticas read.
            }
            if (!copied) {
                copy.delete();
                continue;
            }
            String type = getContentResolver().getType(picture);
            ids.add(id);
            types.add(type != null && type.matches("image/[A-Za-z0-9.+-]+") ? type : "image/jpeg");
        }
        Bundle images = new Bundle();
        images.putStringArrayList("ids", ids);
        images.putStringArrayList("types", types);
        return images;
    }

    private void deleteSharedImages(Bundle share) {
        ArrayList<String> ids = share.getStringArrayList("ids");
        if (ids != null) for (String id : ids) new File(sharedImages, id).delete();
    }

    private static void clear(File folder) {
        File[] files = folder.listFiles();
        if (files != null) for (File file : files) file.delete();
    }

    private void queueShare(String text, String listId, boolean returnAfter) {
        queueShare(text, listId, returnAfter, null);
    }

    private void queueShare(String text, String listId, boolean returnAfter, Bundle images) {
        if (shares.size() == MAX_SHARES) {
            if (images != null) deleteSharedImages(images);
            notice("Finish the open tasks before sharing more to Noticas.");
            return;
        }
        Bundle share = new Bundle();
        if (images != null) share.putAll(images);
        share.putString("id", UUID.randomUUID().toString());
        share.putString("text", text.substring(0, Math.min(text.length(), MAX_SHARE_CHARS)));
        if (listId != null) share.putString("listId", listId);
        share.putBoolean("returnAfter", returnAfter);
        shares.add(share);
    }

    private void deliverShare() {
        if (!boardReady || port == null || shares.isEmpty()) return;
        Bundle share = shares.get(0);
        try {
            JSONObject payload = new JSONObject()
                    .put("type", "share")
                    .put("id", share.getString("id"))
                    .put("text", share.getString("text"));
            if (share.getString("listId") != null) payload.put("listId", share.getString("listId"));
            ArrayList<String> ids = share.getStringArrayList("ids");
            ArrayList<String> types = share.getStringArrayList("types");
            if (ids != null && types != null) {
                JSONArray images = new JSONArray();
                for (int i = 0; i < ids.size(); i++) images.put(new JSONObject().put("id", ids.get(i)).put("type", types.get(i)));
                payload.put("images", images);
            }
            port.postMessage(new WebMessage(payload.toString()));
        } catch (JSONException invalid) {
            throw new IllegalStateException(invalid);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        acceptShare(intent);
        acceptOpenTask(intent);
        deliverOpenTask();
        deliverShare();
    }

    private void acceptOpenTask(Intent intent) {
        if (!Reminders.ACTION_OPEN_TASK.equals(intent.getAction())) return;
        String id = intent.getStringExtra(Reminders.EXTRA_TASK);
        intent.removeExtra(Reminders.EXTRA_TASK);
        if (id != null && id.matches("[a-zA-Z0-9-]{1,80}")) openTask = id;
    }

    private void deliverOpenTask() {
        if (!boardReady || port == null || openTask == null) return;
        try {
            port.postMessage(new WebMessage(new JSONObject().put("type", "openTask").put("id", openTask).toString()));
        } catch (JSONException invalid) {
            throw new IllegalStateException(invalid);
        }
        openTask = null;
    }

    // Done and Later pressed on reminders' notifications, sent until the board says it has dealt with them.
    private void deliverReminderActions() {
        if (!boardReady || port == null) return;
        JSONArray actions = Reminders.actions(this);
        if (actions.length() == 0) return;
        try {
            port.postMessage(new WebMessage(new JSONObject().put("type", "reminderActions").put("actions", actions).toString()));
        } catch (JSONException invalid) {
            throw new IllegalStateException(invalid);
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        state.putParcelableArrayList("shares", shares);
        state.putString("openTask", openTask);
        state.putBoolean("exportPending", exportPending);
        super.onSaveInstanceState(state);
    }

    private void back() {
        if (web == null) {
            moveTaskToBack(true);
            return;
        }
        web.evaluateJavascript("window.noticasBack?.() === true", handled -> {
            if (!"true".equals(handled)) moveTaskToBack(true);
        });
    }

    @Override
    @SuppressWarnings("deprecation")
    @SuppressLint("GestureBackNavigation") // Android 13+ uses the platform dispatcher registered in onCreate.
    public void onBackPressed() {
        if (Build.VERSION.SDK_INT < 33) back();
        else super.onBackPressed();
    }

    @Override
    protected void onPause() {
        resumed = false;
        getContentResolver().unregisterContentObserver(volumeObserver);
        if (web != null) web.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        if (web != null) web.onResume();
        deliverReminderActions();
        getContentResolver().registerContentObserver(Settings.System.CONTENT_URI, true, volumeObserver);
        sendSoundLevel();
    }

    private void closePort() {
        boardReady = false;
        if (refreshLayout != null) {
            refreshLayout.setRefreshing(false);
            refreshLayout.setEnabled(false);
        }
        if (port != null) {
            port.close();
            port = null;
        }
    }

    @Override
    protected void onDestroy() {
        if (Reminders.actionsListener == reminderActionsListener) Reminders.actionsListener = null;
        closePort();
        if (web != null) {
            refreshLayout.removeView(web);
            web.destroy();
        }
        super.onDestroy();
    }

    private void notice(String message) {
        Toast.makeText(this, message, Toast.LENGTH_LONG).show();
    }
}
