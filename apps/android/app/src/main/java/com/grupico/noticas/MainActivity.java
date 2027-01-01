package com.grupico.noticas;

import android.Manifest;
import android.app.Activity;
import android.app.Dialog;
import android.content.ClipData;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Insets;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.text.TextUtils;
import android.text.format.DateFormat;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.core.content.FileProvider;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.PagerSnapHelper;
import androidx.recyclerview.widget.RecyclerView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

/**
 * Native Android Activity for Noticas — zero WebView, zero Chromium runtime overhead.
 * Faithfully matches Noticas's Omarchy phone & tablet UX (`packages/board/`):
 * - Phone mode: active category heading top-left, Search/Settings icons top-right, horizontal list tab bar
 *   with live sliding 3dp accent indicator, horizontal swipe paging between lists, sharp 56dp square plus FAB,
 *   and thumb-friendly bottom category icon bar (hidden when there is only 1 category).
 * - Tablet mode: solid 68dp topbar with horizontal category icon+name tabs, list tab bar, and side-by-side
 *   316dp list columns.
 */
public class MainActivity extends Activity
        implements BoardAdapter.Listener, SharingDialogs.Host,
        ListTabBarView.Listener, CategoryBarView.Listener,
        TaskAndNoteScreens.Host, SettingsAndScreens.Host, SyncConflictDialog.Host {
    private static final int REQ_OPEN_BACKUP = 1;
    private static final int REQ_SAVE_BACKUP = 2;
    private static final int REQ_NOTIFICATIONS = 3;
    private static final int REQ_PICK_IMAGE = 4;
    private static final int REQ_TAKE_PHOTO = 5;
    private static final int REQ_OPEN_GOOGLE_TASKS = 6;
    private static final int REQ_OPEN_GOOGLE_KEEP = 7;

    // Controls Android draws itself follow the shown Noticas theme; see res/values/theme_accents.xml.
    // @generated:theme-overlays:start
    private static final Map<String, Integer> THEME_OVERLAYS = Map.ofEntries(
            Map.entry("noticas-light", R.style.ThemeOverlay_Noticas_NoticasLight),
            Map.entry("catppuccin-latte", R.style.ThemeOverlay_Noticas_CatppuccinLatte),
            Map.entry("rose-pine", R.style.ThemeOverlay_Noticas_RosePine),
            Map.entry("flexoki-light", R.style.ThemeOverlay_Noticas_FlexokiLight),
            Map.entry("lupine", R.style.ThemeOverlay_Noticas_Lupine),
            Map.entry("white", R.style.ThemeOverlay_Noticas_White),
            Map.entry("miri-rosa", R.style.ThemeOverlay_Noticas_MiriRosa),
            Map.entry("violet-light", R.style.ThemeOverlay_Noticas_VioletLight),
            Map.entry("poppy-light", R.style.ThemeOverlay_Noticas_PoppyLight),
            Map.entry("noticas-dark", R.style.ThemeOverlay_Noticas_NoticasDark),
            Map.entry("violet-dark", R.style.ThemeOverlay_Noticas_VioletDark),
            Map.entry("poppy-dark", R.style.ThemeOverlay_Noticas_PoppyDark),
            Map.entry("tokyo-night", R.style.ThemeOverlay_Noticas_TokyoNight),
            Map.entry("gruvbox", R.style.ThemeOverlay_Noticas_Gruvbox),
            Map.entry("kanagawa", R.style.ThemeOverlay_Noticas_Kanagawa),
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
            Map.entry("vantablack", R.style.ThemeOverlay_Noticas_Vantablack));
    // @generated:theme-overlays:end

    // Edits and other work on this device's copy run on ioPool; syncing, sharing and anything else that waits on the
    // server runs on netPool, so a slow server never holds up a tick or a picture (the core keeps the two apart).
    private final ExecutorService ioPool = Executors.newSingleThreadExecutor();
    private final ExecutorService netPool = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper()) {
        @Override public void dispatchMessage(@NonNull android.os.Message msg) {
            if (!isDestroyed() && !isFinishing()) super.dispatchMessage(msg);
        }
    };
    private final ImageRepository imageRepo = new ImageRepository(mainHandler);
    private String lastWindowThemeKey;
    private ThemePalette lastBoardPalette;
    private final Runnable reminderListener = this::drainReminderActions;
    private final Map<String, String> activeListByCategory = new HashMap<>();
    private final LinkedHashMap<Dialog, Runnable> openDialogs = new LinkedHashMap<>();
    private final Map<Dialog, Runnable> openPageKindSyncs = new HashMap<>();

    private FrameLayout rootContainer;
    private final ScreenBackdrop screenBackdrop = new ScreenBackdrop();
    private FrameLayout boardOverlay;
    private LinearLayout boardColumn;
    private CategoryFade categoryFade;
    private SyncLineView syncBar;
    private LinearLayout topBar;
    /** The phone top bar's title: the category's name, and the people icon after it when the category is shared. */
    private final List<View> categoryTitle = new ArrayList<>();
    private ListTabBarView listTabBar;
    private FrameLayout boardArea;
    private RecyclerView boardRecycler;
    private LinearLayout emptyCategoryView;
    private LinearLayout noticeBanner;
    private ToastStack toasts;
    private String noticeKey = "";
    private FrameLayout fabView;
    private FrameLayout fabButton;
    private NoticasIcons.IconView fabIcon;
    private android.animation.ValueAnimator fabPulse;
    private boolean fabPressed;
    private boolean fabDipRunning;
    private float fabScale = 1f;
    // The 56dp floating + button, wrapped in a transparent 24dp hit margin on every side so near-misses don't tap under it.
    private static final int ADD_FAB_SIZE = 56;
    private static final int ADD_FAB_HIT_PAD = 24;
    private CategoryBarView categoryBar;

    private BoardAdapter boardAdapter;
    private LinearLayoutManager boardLayoutManager;
    private ListSnapHelper snapHelper;
    private boolean snapAttached = false;
    private boolean lastTabletMode = false;

    private SharedPreferences uiPrefs;
    private Typeface monoFont;
    private Typeface sansFont;
    private UiStyle.Fonts monoFonts;
    private UiStyle.Fonts sansFonts;
    private UiStyle.Fonts fonts;
    private int insetLeft, insetTop, insetRight, insetBottom;

    private String storageDir;
    private boolean signedIn;
    private boolean localMode;
    /** Non-null ("create" or "sign-in") while showing AuthViews from local mode. */
    private String localAuthView;
    private int localOwnItemCount;
    private boolean hasLocalUserContent;
    private long authSessionGen;
    // Back on the screens before signing in: a code screen steps back to Sign in, Sign in to the landing page.
    private java.util.function.BooleanSupplier authBack;
    private volatile String accountEmail = "";
    private String accountName = "";
    private String accountId = "";
    private String syncStatus = "local";
    private boolean sessionEnded;
    private long boardStamp;
    private long boardRenderGen = 0;
    private String lastTopBarSignature;
    private String lastAppliedShareTargetsJson;
    private boolean hasPendingSync = false;
    // What keeps sync from going on until the person acts (sync.js attention), said in the notice at the top.
    private String syncError = "";
    private int pendingOffersCount = 0;
    private InviteBanner inviteBanner;
    // recovery-reminder.js: a week in, an account without a recovery code is reminded once until it dismisses it.
    private boolean showingRecoveryReminder;
    private boolean recoveryReminderChecked;
    // welcome.js: a new account's first board greets them once with theme + Google Tasks / Keep import.
    private boolean importPromptEligible;
    private Dialog welcomeDialog;
    private ApkUpdateChecker apkUpdateChecker;
    private int syncInFlightCount = 0;
    private final Runnable showSyncBarRunnable = () -> {
        if (syncInFlightCount > 0 && syncBar != null) syncBar.setShowing(true);
    };
    private boolean hapticsEnabled = true;
    private boolean soundsEnabled = true;
    private boolean weekStartsMonday = true;
    private boolean use24Hour = false;
    private String themeMode = "auto";
    private String lightTheme = "noticas-light";
    private String darkTheme = "noticas-dark";
    private String themeCorners = "theme";
    private String themeFont = "theme";
    private ThemePalette palette = ThemePalette.byId("noticas-light");
    private JSONObject board;
    private JSONObject currentCategory;
    private JSONArray recoveryCopies = new JSONArray();
    private JSONObject syncConflict;
    private int currentListIndex = 0;
    private String lastRenderedCategoryId = "";
    private String openArchivedListId;
    private String pendingOpenArchivedListId;
    private Consumer<List<ImageShrinker.Shrunk>> pendingEditorImageCallback;
    private java.util.function.IntConsumer pendingEditorImagePreparing;
    private int pendingEditorImageMaxCount = 4;
    private String pendingExportFormat = "backup";
    private File pendingPhotoFile;
    private Intent pendingIntent;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Back with nothing open sends the app to the background instead of closing it, as the WebView app did, so it
        // comes back where it was. Callbacks registered later (a list's rename) take Back first.
        if (android.os.Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, () -> {
                        if (cancelDragForBack()) return;
                        if (boardOverlay == null && authBack != null && authBack.getAsBoolean()) return;
                        moveTaskToBack(true);
                    });
        }
        storageDir = getFilesDir().getAbsolutePath();
        if (savedInstanceState != null) {
            String photoPath = savedInstanceState.getString("pendingPhotoFile");
            if (photoPath != null && !photoPath.isEmpty()) pendingPhotoFile = new File(photoPath);
            String exportFmt = savedInstanceState.getString("pendingExportFormat");
            if (exportFmt != null && !exportFmt.isEmpty()) pendingExportFormat = exportFmt;
        }
        sweepPhotoCache();
        uiPrefs = getSharedPreferences("noticas_ui", MODE_PRIVATE);
        if (BuildConfig.ALLOW_APK_UPDATES && BuildConfig.AUTHENTICATED) {
            apkUpdateChecker = new ApkUpdateChecker(uiPrefs, BuildConfig.VERSION_CODE);
            apkUpdateChecker.recordCurrentVersion(System.currentTimeMillis());
        }
        // Sound stays off until the person turns it on; with no choice yet the board asks once (sounds.js).
        soundsEnabled = uiPrefs.getBoolean("sounds_enabled", false);
        Sounds.init(this);
        Sounds.setEnabled(soundsEnabled);
        weekStartsMonday = uiPrefs.getBoolean("week_starts_monday", true);
        use24Hour = uiPrefs.contains("time_format_24h")
                ? uiPrefs.getBoolean("time_format_24h", false)
                : DateFormat.is24HourFormat(this);
        monoFont = UiStyle.loadMonoFont(this);
        sansFont = UiStyle.loadSansFont(this);
        monoFonts = new UiStyle.Fonts(monoFont);
        sansFonts = new UiStyle.Fonts(sansFont);
        fonts = monoFonts;

        Reminders.actionsListener = reminderListener;
        rootContainer = new FrameLayout(this);
        rootContainer.setFitsSystemWindows(false);
        rootContainer.setBackground(screenBackdrop);
        rootContainer.setOnApplyWindowInsetsListener((v, insets) -> {
            lastInsets = insets;
            v.post(this::applyTypingState);
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars()
                    | (keyboardOverlay ? 0 : WindowInsets.Type.ime()));
            insetLeft = bars.left;
            insetTop = bars.top;
            insetRight = bars.right;
            insetBottom = bars.bottom;
            applyCurrentInsets();
            return insets;
        });
        setContentView(rootContainer);
        UiStyle.exactText(getWindow().getDecorView());
        rootContainer.getViewTreeObserver().addOnGlobalFocusChangeListener((was, now) -> applyTypingState());

        boolean fromHistory = getIntent() != null
                && (getIntent().getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0;
        if (savedInstanceState == null && !fromHistory) {
            pendingIntent = getIntent();
            intentWhileAway = true;
        }
        loadLocalAndRender(true);
    }

    // The old app's overlay: while the new-task sheet is open the keyboard lies over the board, which keeps its
    // size; once the sheet goes, the board waits for the keyboard to slide away so it isn't resized twice.
    private boolean keyboardOverlay;
    private WindowInsets lastInsets;
    private final Runnable endKeyboardOverlay = () -> {
        keyboardOverlay = false;
        if (rootContainer != null) rootContainer.requestApplyInsets();
    };

    // styles.css: while a field on the board has the focus (a list being renamed), the category bar goes and Add task
    // fades 8px down, out of the way, so the keyboard leaves the most room for the field.
    private boolean typingOnBoard;

    private void applyTypingState() {
        if (rootContainer == null) return;
        View f = rootContainer.findFocus();
        boolean typing = f instanceof android.widget.EditText;
        if (categoryBar != null && typing && categoryBar.getVisibility() == View.VISIBLE) {
            categoryBar.setVisibility(View.GONE);
            categoryBarHiddenForTyping = true;
            if (boardAdapter != null) boardAdapter.setHasBottomBar(false);
            applyCurrentInsets();
        } else if (categoryBar != null && !typing && categoryBarHiddenForTyping) {
            categoryBarHiddenForTyping = false;
            categoryBar.setVisibility(View.VISIBLE);
            if (boardAdapter != null) boardAdapter.setHasBottomBar(true);
            applyCurrentInsets();
            // Focus can move in the middle of a layout pass, which drops the request made here.
            rootContainer.post(() -> {
                categoryBar.requestLayout();
                rootContainer.requestLayout();
            });
        }
        if (typing == typingOnBoard) return;
        typingOnBoard = typing;
        if (fabView == null) return;
        fabView.animate().cancel();
        fabView.setClickable(!typing);
        fabView.animate().alpha(typing ? 0f : 1f).translationY(typing ? UiStyle.dp(this, 8) : 0f)
                .setDuration(150).setInterpolator(UiStyle.EASE).start();
    }

    private boolean categoryBarHiddenForTyping;

    @Override
    public void setKeyboardOverlay(boolean on) {
        if (rootContainer == null) return;
        rootContainer.removeCallbacks(endKeyboardOverlay);
        if (on) {
            keyboardOverlay = true;
            rootContainer.requestApplyInsets();
        } else {
            rootContainer.postDelayed(endKeyboardOverlay, 600);
        }
    }

    // Notifications are asked for when a reminder is first set, as the web board's reminderSaved does, not at launch.
    private void requestNotificationsForReminder(JSONObject action) {
        String type = action.optString("type");
        boolean setsReminder = ("task.reminder".equals(type) || "task.add".equals(type))
                && action.optJSONObject("reminder") != null;
        if (!setsReminder) return;
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFICATIONS);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        pendingIntent = intent;
        intentWhileAway = !inView;
        if (board != null) handlePendingIntent();
    }

    @Override
    protected void onResume() {
        super.onResume();
        inView = true;
        drainReminderActions();
        if (toasts != null) toasts.resume();
        boolean fromBackground = returnedFromStop;
        returnedFromStop = false;
        if (fromBackground) {
            // Android pauses CLOCK_MONOTONIC during sleep and drops idle sockets on network/VPN switches,
            // so discard any pooled HTTP connections before resuming sync.
            NoticasCore.nativeResetNetworkPool();
            resumeOfflineRetryUsed = false;
            if (("offline".equals(syncStatus) || "unavailable".equals(syncStatus)) && hasActiveNetwork()) {
                syncStatus = hasPendingSync ? "pending" : "local";
                refreshNotices();
            }
        }
        if (BuildConfig.AUTHENTICATED && signedIn) {
            boolean stale = fromBackground
                    || lastSyncCompletedAt == 0L
                    || android.os.SystemClock.elapsedRealtime() - lastSyncCompletedAt >= RESUME_SYNC_COOLDOWN_MS;
            if (hasPendingSync || stale) requestSync(false);
        }
        watchNetwork(true);
        if (BuildConfig.ALLOW_APK_UPDATES && BuildConfig.AUTHENTICATED && apkUpdateChecker != null) {
            apkUpdateChecker.checkIfDue(System.currentTimeMillis(), () -> mainHandler.post(() -> {
                if (!isFinishing() && !isDestroyed()) refreshNotices();
            }));
            refreshNotices();
        }
        // While in view, poll adaptively so the cellular radio can settle into idle when the user isn't interacting.
        schedulePeriodicSync();
    }

    private long nextPeriodicSyncDelayMs() {
        long now = android.os.SystemClock.uptimeMillis();
        long idle = lastTouchAt == 0L ? 0L : Math.max(0L, now - lastTouchAt);
        if (idle >= 300_000L) return 120_000L;
        if (idle >= 120_000L) return 60_000L;
        return 30_000L;
    }

    private void schedulePeriodicSync() {
        mainHandler.removeCallbacks(periodicSync);
        if (inView) mainHandler.postDelayed(periodicSync, nextPeriodicSyncDelayMs());
    }

    private final Runnable periodicSync = new Runnable() {
        @Override public void run() {
            if (!inView) return;
            if (BuildConfig.AUTHENTICATED && signedIn && !networkLost && syncInFlightCount == 0 && carry == null) {
                requestSync();
            }
            mainHandler.postDelayed(this, nextPeriodicSyncDelayMs());
        }
    };

    private boolean started;
    private boolean returnedFromStop;
    // Whether Noticas was out of view when the latest intent came: something shared from another app then goes back
    // to that app once it is saved or discarded (shareFinished's returnAfter).
    private boolean intentWhileAway;
    private boolean inView;

    @Override
    protected void onPause() {
        inView = false;
        mainHandler.removeCallbacks(periodicSync);
        mainHandler.removeCallbacks(resumeOfflineRetry);
        Sounds.release();
        flushPendingEditsNow();
        drainIoPool(500L);
        super.onPause();
    }

    @Override
    protected void onStart() {
        super.onStart();
        started = true;
    }

    @Override
    protected void onStop() {
        started = false;
        returnedFromStop = true;
        // Out of view, nothing is in the way of what a sync brought.
        if (heldSync != null) {
            JSONObject held = heldSync;
            heldSync = null;
            heldSyncStamp = -1;
            mainHandler.removeCallbacks(showHeldSync);
            applyCoreResponse(held);
        }
        // The audio device is released at once while Noticas is out of view, as the web app did when hidden.
        Sounds.release();
        mainHandler.removeCallbacks(periodicSync);
        if (toasts != null) toasts.pause();
        watchNetwork(false);
        // Flush any open editor, active subtask, inline rename, or held toggle before syncing and stopping.
        flushPendingEditsNow();
        drainIoPool(1000L);
        // Leaving Noticas sends what was changed here, the category chosen included, before Android may close it.
        if (BuildConfig.AUTHENTICATED && signedIn && board != null && hasPendingSync) {
            mainHandler.removeCallbacks(editSync);
            requestSync();
        }
        if (LauncherIcons.applyPending(this) && board != null && !isOnAuthScreen()) {
            ShareTargets.replace(this, orderedShareTargets(board, null));
        }
        super.onStop();
    }

    @Override
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        if (level >= TRIM_MEMORY_MODERATE) {
            imageRepo.clearAll();
            if (boardAdapter != null) boardAdapter.clearImageCache();
        } else if (level >= TRIM_MEMORY_RUNNING_LOW) {
            imageRepo.trimBytesHalf();
            if (boardAdapter != null) boardAdapter.clearImageCache();
        }
    }

    @Override
    public void onLowMemory() {
        super.onLowMemory();
        imageRepo.clearAll();
        if (boardAdapter != null) boardAdapter.clearImageCache();
    }

    // Wakes the audio as a press begins, so the sound for the tap that follows starts on time (primeSounds).
    @Override
    public boolean dispatchTouchEvent(android.view.MotionEvent event) {
        lastRawX = event.getRawX();
        lastRawY = event.getRawY();
        int touchAction = event.getActionMasked();
        touching = touchAction != android.view.MotionEvent.ACTION_UP && touchAction != android.view.MotionEvent.ACTION_CANCEL;
        lastTouchAt = android.os.SystemClock.uptimeMillis();
        if (!touching && heldSync != null) {
            mainHandler.removeCallbacks(showHeldSync);
            mainHandler.postDelayed(showHeldSync, 470L);
        }
        if (carry != null) {
            carryTouch(event);
            return true;
        }
        if (event.getActionMasked() == android.view.MotionEvent.ACTION_DOWN) {
            edgeArmed = false;
            edgeDir = 0;
        }
        return super.dispatchTouchEvent(event);
    }

    private boolean isOnAuthScreen() {
        return BuildConfig.AUTHENTICATED && !signedIn && (!localMode || localAuthView != null);
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        palette = ThemePalette.resolve(themeMode, lightTheme, darkTheme, isSystemDark(), themeCorners, themeFont);
        syncActiveFonts();
        boolean onAuth = isOnAuthScreen();
        applyWindowTheme(onAuth);
        if (board != null && !onAuth) {
            renderBoard();
        } else if (onAuth) {
            renderAuthScreen();
        }
    }

    @Override
    protected void onSaveInstanceState(@NonNull Bundle outState) {
        super.onSaveInstanceState(outState);
        if (pendingPhotoFile != null) outState.putString("pendingPhotoFile", pendingPhotoFile.getAbsolutePath());
        if (pendingExportFormat != null) outState.putString("pendingExportFormat", pendingExportFormat);
    }

    @Override
    protected void onDestroy() {
        cancelFabPulse();
        stopBoardGlide();
        if (carry != null) finishCarry(true);
        if (rootContainer != null) rootContainer.removeCallbacks(endKeyboardOverlay);
        if (noticeBanner != null) noticeBanner.animate().cancel();
        if (fabView != null) fabView.animate().cancel();
        if (Reminders.actionsListener == reminderListener) Reminders.actionsListener = null;
        mainHandler.removeCallbacksAndMessages(null);
        // Flush and close open editors before shutting down ioPool so pending disk writes finish cleanly.
        flushPendingEditsNow();
        for (Dialog d : new ArrayList<>(openDialogs.keySet())) {
            try {
                if (d.isShowing()) d.dismiss();
            } catch (Exception ignored) {}
        }
        openDialogs.clear();
        openPageKindSyncs.clear();
        if (welcomeDialog != null) {
            try {
                if (welcomeDialog.isShowing()) welcomeDialog.dismiss();
            } catch (Exception ignored) {}
            welcomeDialog = null;
        }
        UiStyle.dismissAllDialogsFor(this);
        drainAndShutdown(ioPool, 1500L);
        netPool.shutdownNow();
        imageRepo.shutdown();
        super.onDestroy();
    }

    @Override
    public void registerOpenDialog(Dialog dialog, Runnable flushBeforeClose) {
        if (dialog != null) {
            openDialogs.put(dialog, flushBeforeClose);
        }
    }

    @Override
    public void registerPageKindSync(Dialog dialog, Runnable onKindChanged) {
        if (dialog != null && onKindChanged != null) {
            openPageKindSyncs.put(dialog, onKindChanged);
        }
    }

    @Override
    public void unregisterOpenDialog(Dialog dialog) {
        if (dialog != null) {
            openDialogs.remove(dialog);
            openPageKindSyncs.remove(dialog);
            // Toasts shown over the page go on over what it uncovers.
            if (dialog == toastPage) showToastsOverPage();
        }
    }

    // The open page the toasts are shown over, or null while they are on the board.
    private Dialog toastPage;

    private void showToastsOverPage() {
        if (toasts == null) return;
        toastPage = null;
        for (Dialog d : openDialogs.keySet()) if (d.isShowing() && !UiStyle.isClosing(d)) toastPage = d;
        android.view.Window w = toastPage != null ? toastPage.getWindow() : null;
        toasts.showIn(w != null ? w.getDecorView().findViewById(android.R.id.content) : null);
    }

    private void runIo(Runnable task) {
        if (task == null || ioPool.isShutdown()) return;
        try {
            ioPool.execute(task);
        } catch (RejectedExecutionException ignored) {}
    }

    private void flushPendingEditsNow() {
        for (Runnable flusher : new ArrayList<>(openDialogs.values())) {
            if (flusher != null) {
                flusher.run();
            }
        }
        mainHandler.removeCallbacks(flushToggles);
        flushToggles.run();
    }

    private void drainIoPool(long timeoutMs) {
        if (ioPool.isShutdown()) return;
        CountDownLatch latch = new CountDownLatch(1);
        try {
            ioPool.execute(latch::countDown);
            latch.await(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (RejectedExecutionException | InterruptedException ignored) {}
    }

    /** Waits for a pool's work to end. What is still queued after that runs on, so no write is lost. */
    static boolean drainAndShutdown(ExecutorService pool, long timeoutMs) {
        if (pool == null) return true;
        pool.shutdown();
        try {
            return pool.awaitTermination(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        }
    }

    private boolean isSystemDark() {
        int mask = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return mask == Configuration.UI_MODE_NIGHT_YES;
    }

    private void applyCurrentInsets() {
        if (boardOverlay != null && boardOverlay.getParent() == rootContainer) {
            boolean catVisible = categoryBar != null && categoryBar.getVisibility() == View.VISIBLE;
            rootContainer.setPadding(insetLeft, insetTop, insetRight, catVisible ? 0 : insetBottom);
            if (categoryBar != null) {
                categoryBar.setBottomInset(catVisible ? insetBottom : 0);
            }
            positionFloatingControls();
            placeTopBarBackdrop();
        } else {
            rootContainer.setPadding(insetLeft, insetTop, insetRight, insetBottom);
        }
    }

    private static JSONObject parseCoreJson(String raw) {
        if (raw == null) return null;
        try {
            return new JSONObject(raw);
        } catch (JSONException e) {
            return null;
        }
    }

    /** Reads what the core answered, away from the main thread, and sets its reminders even if the activity is gone. */
    private JSONObject coreResult(String raw) {
        JSONObject obj = parseCoreJson(raw);
        if (obj != null) Reminders.update(getApplicationContext(), obj);
        return obj;
    }

    private void loadLocalAndRender(boolean triggerSync) {
        final long gen = authSessionGen;
        runIo(() -> {
            JSONObject obj = coreResult(NoticasCore.nativeOpenLocal(storageDir, !BuildConfig.AUTHENTICATED));
            mainHandler.post(() -> {
                if (gen != authSessionGen) return;
                applyCoreResponse(obj);
                if (triggerSync && BuildConfig.AUTHENTICATED && signedIn) {
                    requestSync(false);
                }
            });
        });
    }

    private static String taskSyncSignature(JSONObject t) {
        JSONObject rem = t.optJSONObject("reminder");
        return t.optString("title", "") + '\0' + t.optString("details", "") + '\0'
                + t.optBoolean("done") + '\0' + t.optString("kind", "") + '\0'
                + (rem != null ? rem.toString() : "");
    }

    /** Returns task/note IDs added or changed between two board snapshots for the remote sync cue. */
    private static List<String> diffSyncedTaskIds(JSONObject before, JSONObject after) {
        if (before == null || after == null) return Collections.emptyList();
        Map<String, String> prev = new HashMap<>();
        JSONArray beforeCats = before.optJSONArray("categories");
        if (beforeCats != null) {
            for (int c = 0; c < beforeCats.length(); c++) {
                JSONObject cat = beforeCats.optJSONObject(c);
                JSONArray lists = cat != null ? cat.optJSONArray("lists") : null;
                if (lists == null) continue;
                for (int l = 0; l < lists.length(); l++) {
                    JSONObject list = lists.optJSONObject(l);
                    JSONArray tasks = list != null ? list.optJSONArray("tasks") : null;
                    if (tasks == null) continue;
                    for (int i = 0; i < tasks.length(); i++) {
                        JSONObject t = tasks.optJSONObject(i);
                        if (t == null) continue;
                        String id = t.optString("id", "");
                        if (!id.isEmpty()) prev.put(id, taskSyncSignature(t));
                    }
                }
            }
        }
        List<String> changed = new ArrayList<>();
        JSONArray afterCats = after.optJSONArray("categories");
        if (afterCats != null) {
            for (int c = 0; c < afterCats.length(); c++) {
                JSONObject cat = afterCats.optJSONObject(c);
                JSONArray lists = cat != null ? cat.optJSONArray("lists") : null;
                if (lists == null) continue;
                for (int l = 0; l < lists.length(); l++) {
                    JSONObject list = lists.optJSONObject(l);
                    JSONArray tasks = list != null ? list.optJSONArray("tasks") : null;
                    if (tasks == null) continue;
                    for (int i = 0; i < tasks.length(); i++) {
                        JSONObject t = tasks.optJSONObject(i);
                        if (t == null) continue;
                        String id = t.optString("id", "");
                        if (id.isEmpty()) continue;
                        String oldSig = prev.get(id);
                        if (oldSig == null || !oldSig.equals(taskSyncSignature(t))) {
                            changed.add(id);
                        }
                    }
                }
            }
        }
        return changed;
    }

    private void applyCoreResponse(JSONObject obj) {
        if (obj == null) {
            Toast.makeText(this, "Invalid state response", Toast.LENGTH_SHORT).show();
            return;
        }
        if (!obj.optBoolean("ok")) {
            String error = obj.optString("error", "Operation failed");
            if (toasts != null && boardOverlay != null && boardOverlay.isAttachedToWindow()) toasts.showError(error);
            else Toast.makeText(this, error, Toast.LENGTH_LONG).show();
            if (boardAdapter != null) boardAdapter.stopAllRefreshIndicators();
            return;
        }
        if (toasts != null) toasts.clearError();
        // Drop a held sync board only when this response carries a board at least as new as the held one.
        long incomingStamp = obj.optLong("stamp", -1);
        if (heldSync != null && obj != heldSync && obj.has("board")
                && (heldSyncStamp < 0 || incomingStamp < 0 || incomingStamp >= heldSyncStamp)) {
            dropHeldBoard();
        }
        JSONObject th = obj.optJSONObject("theme");
        if (th != null && !themeLoaded) {
            themeLoaded = true;
            String nextMode = th.optString("mode", themeMode);
            themeMode = ("auto".equals(nextMode) || "light".equals(nextMode) || "dark".equals(nextMode))
                    ? nextMode : "auto";
            String nextLight = th.optString("light", lightTheme);
            lightTheme = ThemePalette.all().containsKey(nextLight) && !ThemePalette.byId(nextLight).dark
                    ? nextLight : "noticas-light";
            String nextDark = th.optString("dark", darkTheme);
            darkTheme = ThemePalette.all().containsKey(nextDark) && ThemePalette.byId(nextDark).dark
                    ? nextDark : "noticas-dark";
            themeCorners = ThemePalette.normalizeCorners(th.optString("corners", themeCorners));
            String nextFont = th.optString("font", themeFont);
            themeFont = ("mono".equals(nextFont) || "sans".equals(nextFont)) ? nextFont : "theme";
        }
        palette = ThemePalette.resolve(themeMode, lightTheme, darkTheme, isSystemDark(), themeCorners, themeFont);
        syncActiveFonts();

        boolean wasLocalMode = localMode;
        signedIn = obj.optBoolean("signedIn", !BuildConfig.AUTHENTICATED);
        localMode = !signedIn && obj.optBoolean("localMode", false);
        if (obj.has("localOwnItemCount")) localOwnItemCount = obj.optInt("localOwnItemCount", 0);
        if (obj.has("hasLocalUserContent")) hasLocalUserContent = obj.optBoolean("hasLocalUserContent", false);
        if (signedIn) {
            localAuthView = null;
            localOwnItemCount = 0;
            hasLocalUserContent = false;
        }
        accountEmail = obj.optString("email", accountEmail);
        accountName = obj.optString("accountName", accountName);
        accountId = obj.optString("accountId", accountId);
        if (localMode && !signedIn && obj.has("localImageBytes") && uiPrefs != null) {
            uiPrefs.edit().putLong("local_image_bytes", obj.optLong("localImageBytes", 0L)).apply();
        }
        if (wasLocalMode && signedIn && uiPrefs != null) {
            SharedPreferences.Editor ed = uiPrefs.edit();
            if (accountId != null && !accountId.isEmpty() && uiPrefs.contains("welcome_seen_local")) {
                ed.putLong("welcome_seen_" + accountId, uiPrefs.getLong("welcome_seen_local", System.currentTimeMillis()));
            }
            ed.remove("welcome_seen_local")
                    .remove("local_backup_dismissed")
                    .remove("local_last_export_ms")
                    .remove("local_image_bytes")
                    .apply();
        }
        String prevSyncStatus = syncStatus;
        boolean prevPending = hasPendingSync;
        String prevSyncError = syncError;
        boolean prevSessionEnded = sessionEnded;
        // "unchanged": a change only this device keeps, which says nothing about sync.
        String status = obj.optString("syncStatus", syncStatus);
        if (!"unchanged".equals(status)) syncStatus = status;
        hasPendingSync = obj.optBoolean("hasPendingSync", hasPendingSync);
        if (!hasPendingSync || (!"offline".equals(syncStatus) && !"unavailable".equals(syncStatus))) {
            offlineNoticeDismissed = false;
        }
        if (obj.has("syncError")) syncError = obj.optString("syncError", "");
        if (obj.has("sessionEnded")) sessionEnded = obj.optBoolean("sessionEnded");

        if (obj.optBoolean("unchanged", false) && board != null) {
            if (boardAdapter != null) boardAdapter.stopAllRefreshIndicators();
            boolean statusChanged = !java.util.Objects.equals(prevSyncStatus, syncStatus)
                    || prevPending != hasPendingSync
                    || !java.util.Objects.equals(prevSyncError, syncError)
                    || prevSessionEnded != sessionEnded;
            if (statusChanged) renderBoard();
            return;
        }

        if (obj.has("confirmEmail") && obj.optBoolean("confirmEmail")) {
            Toast.makeText(this, obj.optString("message", "Confirm your email."), Toast.LENGTH_LONG).show();
        }

        if (BuildConfig.AUTHENTICATED && !signedIn && !localMode) {
            localAuthView = null;
            mainHandler.removeCallbacks(flushToggles);
            heldToggles.clear();
            openDialogs.clear();
            openPageKindSyncs.clear();
            welcomeDialog = null;
            UiStyle.dismissAllDialogsFor(this);
            clearSignedOutState();
            boardRenderGen++;
            applyWindowTheme(true);
            renderAuthScreen();
            return;
        }
        if (BuildConfig.AUTHENTICATED && !signedIn && localMode && localAuthView == null && AuthViews.hasPendingCode(this)) {
            localAuthView = "sign-in";
            applyWindowTheme(true);
            renderAuthScreen();
            return;
        }
        if (BuildConfig.AUTHENTICATED && !signedIn && localMode && localAuthView != null) {
            applyWindowTheme(true);
            renderAuthScreen();
            return;
        }

        applyWindowTheme(false);
        // A board from an older save of this device's copy than the one shown, as a sync that started before an
        // edit, is never shown over it; the rest of what it says still counts.
        long stamp = obj.optLong("stamp", -1);
        if (obj.has("board") && stamp >= 0 && stamp < boardStamp) obj.remove("board");
        if (obj.has("board") && stamp >= 0) boardStamp = stamp;
        else if (stamp >= 0 && stamp > boardStamp) boardStamp = stamp;
        if (obj.has("board")) {
            boardRenderGen++;
            board = obj.optJSONObject("board");
            importPromptEligible = obj.optBoolean("importPromptEligible", false);
            if (board != null && selectingCategoryId != null) {
                try {
                    board.put("selectedId", selectingCategoryId);
                } catch (JSONException ignored) {}
            }
            hapticsEnabled = board == null || board.optBoolean("haptics", true);
            UiStyle.hapticsOn = hapticsEnabled;
        } else if (board != null) {
            // Lightweight preference-only response (`category.select`, `theme`, `haptics`).
            if (obj.has("selectedId") && selectingCategoryId == null) {
                String sel = obj.optString("selectedId", "");
                if (!sel.isEmpty()) {
                    try { board.put("selectedId", sel); } catch (JSONException ignored) {}
                }
            }
            if (obj.has("haptics")) {
                hapticsEnabled = obj.optBoolean("haptics", true);
                UiStyle.hapticsOn = hapticsEnabled;
                try { board.put("haptics", hapticsEnabled); } catch (JSONException ignored) {}
            }
        }
        syncConflict = obj.optJSONObject("conflict");
        JSONArray copies = obj.optJSONArray("recoveries");
        recoveryCopies = copies != null ? copies : new JSONArray();
        JSONArray targets = obj.optJSONArray("shareTargets");
        if (targets != null) {
            JSONArray ordered = orderedShareTargets(obj.optJSONObject("board"), targets);
            String targetsKey = ordered.toString();
            if (!targetsKey.equals(lastAppliedShareTargetsJson)) {
                lastAppliedShareTargetsJson = targetsKey;
                ShareTargets.replace(this, ordered);
            }
        }

        renderBoard();
        if (boardAdapter != null) boardAdapter.stopAllRefreshIndicators();
        // A shared list that went from the board says why, as the web's sharedListNotice does.
        JSONArray notices = obj.optJSONArray("notices");
        for (int i = 0; notices != null && i < notices.length(); i++) {
            JSONObject n = notices.optJSONObject(i);
            String message = n != null ? n.optString("message") : notices.optString(i);
            if (message.isEmpty() || toasts == null) continue;
            // One that kept a recovery copy leads to it, and stays until acted on, as on the web.
            if (n != null && n.optBoolean("copies")) {
                toasts.showKept(message, "Show", () -> SettingsAndScreens.showRecoveryCopies(this, this));
            } else if (n != null && n.optJSONArray("review") != null) {
                // Clashes found here are asked about (the web's shared.review).
                JSONArray review = n.optJSONArray("review");
                toasts.showKept(message, "Review", () -> SyncConflictDialog.showClashes(this, this, review));
            } else if (n != null && !n.optString("replaced").isEmpty()) {
                toasts.showKept(message, "Show", () -> SettingsAndScreens.showRecentlyDeleted(this, this));
            } else {
                notice(message);
            }
        }
        handlePendingIntent();
    }

    private void applyWindowTheme(boolean authScreen) {
        // On a tablet, the status bar continues the top bar, which can have its own colours.
        ThemePalette bar = !authScreen && isTabletMode() ? palette.forTopBar() : palette;
        String key = palette.id + "|" + authScreen + "|" + (bar != palette);
        if (key.equals(lastWindowThemeKey)) return;
        lastWindowThemeKey = key;
        Integer overlay = THEME_OVERLAYS.get(palette.id);
        if (overlay != null) {
            getTheme().applyStyle(overlay, true);
        }
        int screenColor = authScreen ? palette.surface : palette.page;
        getWindow().setStatusBarColor(authScreen ? screenColor : bar.page);
        getWindow().setNavigationBarColor(screenColor);
        WindowInsetsController ctrl = getWindow().getInsetsController();
        if (ctrl != null) {
            int lightFlags = (bar.dark ? 0 : WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS)
                    | (palette.dark ? 0 : WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
            ctrl.setSystemBarsAppearance(lightFlags,
                    WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                            | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
        }
        screenBackdrop.setColors(screenColor, authScreen ? screenColor : bar.page);
    }

    /** Continues the top bar's colour behind the status bar and any side insets, which Android draws edge to edge. */
    private void placeTopBarBackdrop() {
        screenBackdrop.setBarHeight(topBar != null ? insetTop + topBar.getBottom() : 0);
    }

    /** The page's colour, with the top bar's across the top. */
    private static final class ScreenBackdrop extends android.graphics.drawable.Drawable {
        private final android.graphics.Paint paint = new android.graphics.Paint();
        private int page;
        private int bar;
        private int barHeight;

        void setColors(int page, int bar) {
            this.page = page;
            this.bar = bar;
            invalidateSelf();
        }

        void setBarHeight(int height) {
            if (barHeight == height) return;
            barHeight = height;
            invalidateSelf();
        }

        @Override public void draw(@NonNull android.graphics.Canvas canvas) {
            android.graphics.Rect b = getBounds();
            paint.setColor(page);
            canvas.drawRect(b, paint);
            if (bar == page) return;
            paint.setColor(bar);
            canvas.drawRect(b.left, b.top, b.right, b.top + barHeight, paint);
        }

        @Override public void setAlpha(int alpha) {}
        @Override public void setColorFilter(android.graphics.ColorFilter filter) {}
        @Override public int getOpacity() { return android.graphics.PixelFormat.OPAQUE; }
    }

    private void renderAuthScreen() {
        boardOverlay = null;
        lastTopBarSignature = null;
        lastBoardPalette = null;
        rootContainer.removeAllViews();
        boolean accountDeleted = showAccountDeletedOnAuth;
        showAccountDeletedOnAuth = false;
        boolean fromLocal = localMode && localAuthView != null;
        String initialView = fromLocal ? localAuthView : "landing";
        View authView = AuthViews.build(this, palette, fonts, new AuthViews.Listener() {
            @Override
            public void call(String kind, JSONObject args, java.util.function.Consumer<JSONObject> result) {
                final long gen = authSessionGen;
                runOnPool(netPool, () -> {
                    String url = BuildConfig.SUPABASE_URL, key = BuildConfig.SUPABASE_PUBLISHABLE_KEY;
                    String raw;
                    if ("signIn".equals(kind)) {
                        raw = NoticasCore.nativeSignIn(storageDir, url, key, args.optString("email"), args.optString("password"));
                    } else if ("signUp".equals(kind)) {
                        raw = NoticasCore.nativeSignUp(storageDir, url, key, args.optString("email"), args.optString("password"));
                    } else {
                        raw = NoticasCore.nativeAuthStep(storageDir, url, key, args.toString());
                    }
                    JSONObject parsed = coreResult(raw);
                    if (parsed == null) {
                        parsed = new JSONObject();
                        try { parsed.put("ok", false).put("error", "Something went wrong. Try again."); }
                        catch (JSONException ignored) { /* Literal keys. */ }
                    }
                    final JSONObject obj = parsed;
                    mainHandler.post(() -> {
                        if (gen != authSessionGen) return;
                        result.accept(obj);
                        if (obj.optBoolean("ok") && obj.optBoolean("signedIn")) {
                            authSessionGen++;
                            authBack = null;
                            localAuthView = null;
                            applyCoreResponse(obj);
                        }
                    });
                });
            }

            @Override
            public void onUseWithoutAccount() {
                final long gen = ++authSessionGen;
                authBack = null;
                localAuthView = null;
                runIo(() -> {
                    JSONObject obj = coreResult(NoticasCore.nativeEnableLocalMode(storageDir));
                    mainHandler.post(() -> {
                        if (gen != authSessionGen) return;
                        applyCoreResponse(obj);
                    });
                });
            }

            @Override
            public void onBackToLocalBoard() {
                authBack = null;
                localAuthView = null;
                loadLocalAndRender(false);
            }

            @Override
            public void setBack(java.util.function.BooleanSupplier back) {
                authBack = back;
            }

            @Override
            public void onOpenAppearance() {
                SettingsAndScreens.showAppearanceModal(MainActivity.this, MainActivity.this);
            }

            @Override
            public void onOpenAbout() {
                SettingsAndScreens.showAboutModal(MainActivity.this, MainActivity.this);
            }
        }, initialView, fromLocal, hasLocalUserContent, accountDeleted);
        rootContainer.addView(authView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        applyCurrentInsets();
    }

    private void ensureBoardShell() {
        if (boardOverlay != null) return;
        rootContainer.removeAllViews();

        boardOverlay = new FrameLayout(this);

        boardColumn = new LinearLayout(this);
        boardColumn.setOrientation(LinearLayout.VERTICAL);
        categoryFade = new CategoryFade(boardOverlay);

        // Top bar (rebuilt cleanly for phone vs tablet mode)
        topBar = new LinearLayout(this);
        topBar.setOrientation(LinearLayout.HORIZONTAL);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        boardColumn.addView(topBar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // List tab navigation bar (.list-navigation)
        listTabBar = new ListTabBarView(this, palette, fonts, this);
        // 8dp under the title row, as .list-navigation's 4px margin below the 52px top bar puts it.
        LinearLayout.LayoutParams tblp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        tblp.topMargin = UiStyle.dp(this, 4);
        boardColumn.addView(listTabBar, tblp);

        // Main board area: horizontal list pager (phone) or side-by-side columns (tablet) + empty state
        boardArea = new FrameLayout(this);
        boardRecycler = new RecyclerView(this) {
            // A swipe between lists and a scroll of one list are told apart by SwipeIntent. Until it is settled the list
            // under the finger isn't told of the movement, so it can't start scrolling first; once settled, the
            // gesture keeps its direction however it drifts.
            private final int slop = android.view.ViewConfiguration.get(getContext()).getScaledTouchSlop();
            private float downX, downY;
            private int intent;

            @Override
            public boolean dispatchTouchEvent(MotionEvent e) {
                if (e.getActionMasked() == MotionEvent.ACTION_DOWN) {
                    downX = e.getX();
                    downY = e.getY();
                    // A finger landing on lists still sliding catches them.
                    intent = getScrollState() == SCROLL_STATE_SETTLING ? SwipeIntent.SIDEWAYS : SwipeIntent.UNDECIDED;
                } else if (e.getActionMasked() == MotionEvent.ACTION_MOVE && intent == SwipeIntent.UNDECIDED) {
                    float dx = Math.abs(e.getX() - downX), dy = Math.abs(e.getY() - downY);
                    intent = SwipeIntent.of(dx, dy, slop);
                    if (intent == SwipeIntent.UNDECIDED && Math.hypot(dx, dy) >= slop) return true;
                }
                return super.dispatchTouchEvent(e);
            }

            @Override
            public boolean onInterceptTouchEvent(MotionEvent e) {
                if (e.getActionMasked() != MotionEvent.ACTION_MOVE) return super.onInterceptTouchEvent(e);
                if (intent != SwipeIntent.SIDEWAYS) return false;
                super.onInterceptTouchEvent(e);
                return true;
            }

            @Override
            public void requestDisallowInterceptTouchEvent(boolean disallow) {
                // A card picked up, or a list already scrolling, has the gesture.
                if (disallow) intent = SwipeIntent.UPRIGHT;
                super.requestDisallowInterceptTouchEvent(disallow);
            }
        };
        boardLayoutManager = new LinearLayoutManager(this, LinearLayoutManager.HORIZONTAL, false) {
            @Override
            protected void calculateExtraLayoutSpace(@NonNull RecyclerView.State state, @NonNull int[] extraLayoutSpace) {
                // Keep one adjacent list page laid out on each side in phone mode so swiping doesn't bind a new page mid-gesture.
                int w = !isTabletMode() && boardRecycler != null ? boardRecycler.getWidth() : 0;
                if (w > 0) {
                    extraLayoutSpace[0] = w;
                    extraLayoutSpace[1] = w;
                } else {
                    super.calculateExtraLayoutSpace(state, extraLayoutSpace);
                }
            }
        };
        boardRecycler.setLayoutManager(boardLayoutManager);
        boardRecycler.setItemViewCacheSize(4);
        boardRecycler.setOverScrollMode(View.OVER_SCROLL_NEVER);
        RecyclerView.ItemAnimator pageAnim = boardRecycler.getItemAnimator();
        if (pageAnim != null) {
            pageAnim.setRemoveDuration(CategoryFade.OUT_MS);
            pageAnim.setAddDuration(CategoryFade.IN_MS);
        }
        if (pageAnim instanceof androidx.recyclerview.widget.SimpleItemAnimator) {
            ((androidx.recyclerview.widget.SimpleItemAnimator) pageAnim).setSupportsChangeAnimations(false);
        }
        boardAdapter = new BoardAdapter(palette, fonts, this);
        boardRecycler.setAdapter(boardAdapter);
        snapHelper = new ListSnapHelper(this);

        boardRecycler.addOnScrollListener(new RecyclerView.OnScrollListener() {
            @Override
            public void onScrolled(@NonNull RecyclerView rv, int dx, int dy) {
                if (isTabletMode() || boardAdapter.getItemCount() == 0) return;
                int first = boardLayoutManager.findFirstVisibleItemPosition();
                if (first == RecyclerView.NO_POSITION) return;
                View firstView = boardLayoutManager.findViewByPosition(first);
                if (firstView == null || firstView.getWidth() <= 0) return;
                float offset = Math.max(0f, Math.min(1f, -firstView.getLeft() / (float) firstView.getWidth()));
                listTabBar.setScrollPosition(first, offset);
            }

            @Override
            public void onScrollStateChanged(@NonNull RecyclerView rv, int newState) {
                if (newState == RecyclerView.SCROLL_STATE_DRAGGING) {
                    stopBoardGlide();
                    listTabBar.stopScrolling();
                    snapHelper.startDrag(currentListIndex);
                }
                if (newState == RecyclerView.SCROLL_STATE_IDLE && rv.getScrollState() == RecyclerView.SCROLL_STATE_IDLE
                        && !isTabletMode() && snapAttached) {
                    View snapped = snapHelper.findSnapView(boardLayoutManager);
                    if (snapped != null && snapped.getLeft() == 0) {
                        int pos = boardLayoutManager.getPosition(snapped);
                        if (pos >= 0 && pos < boardAdapter.getItemCount()) {
                            if (pos != currentListIndex && hapticsEnabled) {
                                rv.performHapticFeedback(UiStyle.haptic("list"));
                            }
                            currentListIndex = pos;
                            saveActiveListForCurrentCategory();
                            listTabBar.setScrollPosition(pos, 0f);
                        }
                        snapHelper.clearDrag();
                    }
                }
            }
        });
        boardArea.addView(boardRecycler, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        emptyCategoryView = new LinearLayout(this);
        emptyCategoryView.setOrientation(LinearLayout.VERTICAL);
        emptyCategoryView.setGravity(Gravity.CENTER);
        emptyCategoryView.setPadding(UiStyle.dp(this, 24), UiStyle.dp(this, 24), UiStyle.dp(this, 24), UiStyle.dp(this, 24));
        emptyCategoryView.setVisibility(View.GONE);
        boardArea.addView(emptyCategoryView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        boardColumn.addView(boardArea, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        // Bottom category icon bar (phone mode, >= 2 categories)
        categoryBar = new CategoryBarView(this, palette, this);
        boardColumn.addView(categoryBar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        boardOverlay.addView(boardColumn, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // Thin 2dp top sync progress bar
        syncBar = new SyncLineView(this);
        syncBar.setVisibility(View.GONE);
        boardOverlay.addView(syncBar, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(this, 2), Gravity.TOP));

        // Floating notice banner (#board-notices: one notice at a time, in order of importance)
        noticeBanner = new LinearLayout(this);
        noticeBanner.setOrientation(LinearLayout.HORIZONTAL);
        noticeBanner.setVisibility(View.GONE);
        boardOverlay.addView(noticeBanner, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM));

        // #share-invite: an invite floats on its own 8px under the list tabs, its halo drawn outside it.
        inviteBanner = new InviteBanner(this, palette, fonts, new InviteBanner.Host() {
            @Override public JSONObject currentBoard() { return board; }
            @Override public void runShareAction(JSONObject action, Consumer<JSONObject> onResult) {
                MainActivity.this.runShareAction(action, onResult);
            }
            @Override public void showList(String categoryId, String listId) {
                if (listId != null && !listId.isEmpty()) {
                    activeListByCategory.put(categoryId, listId);
                    uiPrefs.edit().putString("active_list_" + categoryId, listId).apply();
                }
                if (board != null && categoryId.equals(board.optString("selectedId"))) {
                    renderBoard();
                } else {
                    selectCategory(categoryId, false);
                }
            }
            @Override public void actionError(String message) { if (toasts != null) toasts.showError(message); }
            @Override public boolean haptics() { return hapticsEnabled; }
            @Override public void recheck() { refreshOffersCount(); }
            @Override public void offerAccountName() {
                // Once on each device, for an account without a name: the people it shares with see only its address.
                String key = "name_offered_" + accountId;
                if (accountId.isEmpty() || !accountName.isEmpty() || uiPrefs.contains(key)) return;
                uiPrefs.edit().putBoolean(key, true).apply();
                ShareListDialog.offerName(MainActivity.this, MainActivity.this, name -> accountName = name);
            }
        });
        FrameLayout.LayoutParams iblp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP);
        iblp.leftMargin = iblp.rightMargin = UiStyle.dp(this, 12);
        boardOverlay.addView(inviteBanner, iblp);
        boardOverlay.setClipChildren(false);
        listTabBar.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> placeInviteBanner());
        topBar.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {
            placeInviteBanner();
            placeTopBarBackdrop();
        });

        // The sharp 56dp square floating plus (.add-task-fab): 0dp corners, 0 elevation, for the list on screen.
        fabView = buildAddFab();
        toasts = new ToastStack(this, boardOverlay);
        toasts.setTheme(palette, fonts);

        rootContainer.addView(boardOverlay, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private FrameLayout buildAddFab() {
        FrameLayout hitArea = new FrameLayout(this);
        hitArea.setClickable(true);
        hitArea.setFocusable(true);
        hitArea.setElevation(0f);
        hitArea.setClipChildren(false);
        hitArea.setClipToPadding(false);
        hitArea.setContentDescription("Add task or note");

        fabButton = new FrameLayout(this);
        fabButton.setDuplicateParentStateEnabled(true);
        fabIcon = new NoticasIcons.IconView(this, "plus", 24f, palette.primaryInk);
        fabButton.addView(fabIcon, new FrameLayout.LayoutParams(UiStyle.dp(this, 24), UiStyle.dp(this, 24), Gravity.CENTER));
        hitArea.addView(fabButton, new FrameLayout.LayoutParams(
                UiStyle.dp(this, ADD_FAB_SIZE), UiStyle.dp(this, ADD_FAB_SIZE), Gravity.CENTER));

        hitArea.setOnTouchListener((v, ev) -> {
            switch (ev.getActionMasked()) {
                case android.view.MotionEvent.ACTION_DOWN:
                    pressFabDown();
                    break;
                case android.view.MotionEvent.ACTION_UP:
                    fabPressed = false;
                    if (!fabDipRunning) releaseFab();
                    break;
                case android.view.MotionEvent.ACTION_CANCEL:
                    fabPressed = false;
                    releaseFab();
                    break;
            }
            return false;
        });
        hitArea.setOnClickListener(v -> {
            if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
            if (toasts != null) toasts.clearUndo();
            Sounds.play("addOpen");
            pulseFab();
            JSONObject activeList = getCurrentVisibleList();
            if (activeList != null) onQuickAdd(activeList.optString("id"));
        });
        int hitSize = UiStyle.dp(this, ADD_FAB_SIZE + ADD_FAB_HIT_PAD * 2);
        boardOverlay.addView(hitArea, new FrameLayout.LayoutParams(hitSize, hitSize, Gravity.BOTTOM | Gravity.END));
        return hitArea;
    }

    private void setFabScale(float scale) {
        fabScale = scale;
        if (fabButton != null) {
            fabButton.setScaleX(scale);
            fabButton.setScaleY(scale);
        }
    }

    private void cancelFabPulse() {
        if (fabPulse != null) {
            android.animation.ValueAnimator prev = fabPulse;
            fabPulse = null;
            prev.cancel();
        }
        fabDipRunning = false;
    }

    // Clicky press-down pulse matching web pressElement (motion.js): dips quickly to 0.88x (65ms), stays depressed
    // while held, and snaps back through 1.02x to 1.0x (155ms) on release.
    private void pressFabDown() {
        if (fabView == null) return;
        fabPressed = true;
        cancelFabPulse();
        fabDipRunning = true;
        final android.animation.ValueAnimator anim = android.animation.ValueAnimator.ofFloat(fabScale, .88f);
        anim.setDuration(65);
        anim.setInterpolator(new android.view.animation.PathInterpolator(.2f, .7f, .3f, 1f));
        anim.addUpdateListener(a -> setFabScale((float) a.getAnimatedValue()));
        anim.addListener(new android.animation.AnimatorListenerAdapter() {
            @Override public void onAnimationEnd(android.animation.Animator a) {
                if (fabPulse != a) return;
                fabPulse = null;
                fabDipRunning = false;
                setFabScale(.88f);
                if (!fabPressed) releaseFab();
            }
        });
        fabPulse = anim;
        anim.start();
    }

    private void releaseFab() {
        if (fabView == null) return;
        cancelFabPulse();
        final float from = fabScale;
        final float overshoot = 1.02f;
        final float peak = .55f;
        final android.view.animation.Interpolator ease = new android.view.animation.PathInterpolator(.2f, .8f, .2f, 1f);
        final android.view.animation.Interpolator easeMove = new android.view.animation.PathInterpolator(.4f, 0f, .2f, 1f);
        final android.animation.ValueAnimator anim = android.animation.ValueAnimator.ofFloat(0f, 1f);
        anim.setDuration(155);
        anim.setInterpolator(new android.view.animation.LinearInterpolator());
        anim.addUpdateListener(a -> {
            float t = (float) a.getAnimatedValue();
            float scale = t < peak
                    ? from + (overshoot - from) * ease.getInterpolation(t / peak)
                    : overshoot + (1f - overshoot) * easeMove.getInterpolation((t - peak) / (1f - peak));
            setFabScale(scale);
        });
        anim.addListener(new android.animation.AnimatorListenerAdapter() {
            @Override public void onAnimationEnd(android.animation.Animator a) {
                if (fabPulse != a) return;
                fabPulse = null;
                setFabScale(1f);
            }
        });
        fabPulse = anim;
        anim.start();
    }

    private void pulseFab() {
        if (fabView == null || fabDipRunning || fabPulse != null) return;
        fabPressed = false;
        pressFabDown();
    }

    private void renderBoard() {
        ensureBoardShell();
        for (Runnable r : new ArrayList<>(boardWatchers)) r.run();
        boolean tabletMode = isTabletMode();
        long nowMs = System.currentTimeMillis();

        boolean paletteChanged = palette != lastBoardPalette;
        if (paletteChanged) {
            lastBoardPalette = palette;
            if (toasts != null) toasts.setTheme(palette, fonts);
            if (inviteBanner != null) inviteBanner.setTheme(palette, fonts);
            boardRecycler.setBackgroundColor(palette.page);
            syncBar.setColor(palette.accent);
        }

        // Resolve active category
        JSONArray cats = board != null ? board.optJSONArray("categories") : null;
        String selectedCatId = board != null ? board.optString("selectedId", "") : "";
        JSONObject activeCat = null;
        if (cats != null) {
            for (int i = 0; i < cats.length(); i++) {
                JSONObject c = cats.optJSONObject(i);
                if (c != null && selectedCatId.equals(c.optString("id"))) {
                    activeCat = c;
                    break;
                }
            }
            if (activeCat == null) {
                JSONArray inUse = ArchivedCategories.destinations(cats, null);
                activeCat = inUse.length() > 0 ? inUse.optJSONObject(0) : cats.optJSONObject(0);
            }
        }
        currentCategory = activeCat;
        // The bar and the top bar show the categories in use, and an archived one only while it is open.
        JSONArray shownCats = cats != null ? ArchivedCategories.shown(cats, activeCat != null ? activeCat.optString("id") : "") : null;
        String activeCatId = activeCat != null ? activeCat.optString("id") : "";
        String activeCatName = activeCat != null ? activeCat.optString("name", "Noticas") : "Noticas";

        // On a phone, the title and the list tabs fade out and in along with the lists when the category changes.
        // On a tablet, empty-category transitions fade boardArea as well so they don't snap.
        boolean switchingSameMode = tabletMode == lastTabletMode && !lastRenderedCategoryId.isEmpty()
                && !activeCatId.equals(lastRenderedCategoryId);
        boolean categoryFades = switchingSameMode && !tabletMode;
        if (categoryFades) for (View v : categoryTitle) categoryFade.out(v);

        // Rebuild top bar for phone vs tablet
        buildTopBar(tabletMode, shownCats, activeCatId, activeCatName);

        // Attach/detach PagerSnapHelper based on phone vs tablet mode
        if (!tabletMode && !snapAttached) {
            snapHelper.attachToRecyclerView(boardRecycler);
            snapAttached = true;
        } else if (tabletMode && snapAttached) {
            snapHelper.attachToRecyclerView(null);
            snapAttached = false;
        }
        lastTabletMode = tabletMode;

        boolean categoryChanged = !activeCatId.equals(lastRenderedCategoryId);
        lastRenderedCategoryId = activeCatId;

        if (pendingOpenArchivedListId != null) {
            openArchivedListId = pendingOpenArchivedListId;
            pendingOpenArchivedListId = null;
        } else if (categoryChanged) {
            openArchivedListId = null;
        }
        if (openArchivedListId != null && activeCat != null) {
            boolean stillArchived = false;
            JSONArray rawLists = activeCat.optJSONArray("lists");
            for (int i = 0; rawLists != null && i < rawLists.length(); i++) {
                JSONObject l = rawLists.optJSONObject(i);
                if (l != null && openArchivedListId.equals(l.optString("id")) && ArchivedCategories.isArchivedList(l)) {
                    stillArchived = true;
                    break;
                }
            }
            if (!stillArchived) openArchivedListId = null;
        }

        JSONArray lists = ArchivedCategories.shownLists(activeCat, openArchivedListId);
        int listCount = lists.length();

        boolean showingNewList = false;
        boolean listMoved = false;
        if (listCount > 0 && pendingShowListId != null && indexOfListOrMinus(lists, pendingShowListId) >= 0) {
            // A list just made on the New list page is shown, as the web's showList does.
            currentListIndex = indexOfListOrMinus(lists, pendingShowListId);
            activeListByCategory.put(activeCatId, pendingShowListId);
            uiPrefs.edit().putString("active_list_" + activeCatId, pendingShowListId).apply();
            pendingShowListId = null;
            showingNewList = true;
        } else if (listCount > 0) {
            String savedListId = getSavedActiveListId(activeCatId);
            int savedAt = indexOfListOrMinus(lists, savedListId);
            if (categoryChanged) {
                currentListIndex = indexOfList(lists, savedListId);
            } else if (savedAt >= 0 && savedAt != currentListIndex) {
                // The open list moved, as when the lists are reordered: it stays open, as the web's showList keeps it.
                currentListIndex = savedAt;
                listMoved = true;
            } else {
                currentListIndex = Math.max(0, Math.min(currentListIndex, listCount - 1));
            }
        } else {
            currentListIndex = 0;
        }

        // The pager fades its own pages. To or from a category with no lists there are none on one side, so the whole
        // tab row and board area fade instead (on tablets too, where boardArea otherwise snaps to/from empty).
        boolean areaFades = (categoryFades && (listCount == 0 || listTabBar.getVisibility() != View.VISIBLE))
                || (switchingSameMode && tabletMode && (listCount == 0 || boardRecycler.getVisibility() != View.VISIBLE));
        View fadingTabs = areaFades ? listTabBar : listTabBar.tabs();
        if (categoryFades && !tabletMode) categoryFade.out(fadingTabs);
        if (areaFades) categoryFade.out(boardArea);

        boolean activeListUnavailable = false;
        if (!tabletMode && listCount > 0 && currentListIndex >= 0 && currentListIndex < lists.length()) {
            JSONObject activeL = lists.optJSONObject(currentListIndex);
            activeListUnavailable = activeL != null && !activeL.optString("unavailable").isEmpty();
        }
        boolean fabWasVisible = fabView.getVisibility() == View.VISIBLE;
        boolean fabWillShow = !tabletMode && listCount > 0 && !activeListUnavailable;
        if (categoryFades && fabWasVisible && !fabWillShow) categoryFade.out(fabView);

        // Update list tabs (.list-navigation) on phones; tablets show list titles directly on each column.
        if (tabletMode) {
            listTabBar.setVisibility(View.GONE);
        } else {
            listTabBar.update(lists, currentListIndex, palette, fonts, hapticsEnabled, nowMs);
            if (categoryChanged) listTabBar.jumpTo(currentListIndex);
        }

        // Update board pages / columns
        boolean anyTasks = workspaceHasAnyTasks();
        boardAdapter.update(lists, tabletMode, "wide".equals(listWidthForCategory(activeCatId)), use24Hour, anyTasks, palette, fonts, hapticsEnabled);
        if (categoryChanged && boardRecycler.getItemAnimator() != null) {
            boardRecycler.getItemAnimator().endAnimations();
        }
        // Another category's open list is in place on the first frame, not after a frame of the old page's position.
        if (categoryChanged && !tabletMode && listCount > 0) {
            boardLayoutManager.scrollToPositionWithOffset(currentListIndex, 0);
        }

        if (listCount == 0) {
            boardRecycler.setVisibility(View.GONE);
            emptyCategoryView.setVisibility(View.VISIBLE);
            bindEmptyCategoryState(activeCatId, activeCatName);
        } else {
            emptyCategoryView.setVisibility(View.GONE);
            boardRecycler.setVisibility(View.VISIBLE);
            if (!tabletMode && (categoryChanged || showingNewList || listMoved)) {
                final int target = currentListIndex;
                boardRecycler.post(() -> {
                    boardLayoutManager.scrollToPositionWithOffset(target, 0);
                    listTabBar.setScrollPosition(target, 0f);
                });
            } else if (tabletMode && showingNewList) {
                final int target = currentListIndex;
                boardRecycler.post(() -> boardRecycler.scrollToPosition(target));
            }
        }

        // Update the 56dp FAB (phone mode with >= 1 list)
        if (paletteChanged) {
            fabButton.setBackground(UiStyle.pressedFillBox(
                    this, palette.primaryFill, palette.foreground, palette.surfaceStyle.radiusControlDp));
            fabIcon.setTint(palette.primaryInk);
        }
        fabView.setVisibility(fabWillShow ? View.VISIBLE : View.GONE);

        if (categoryFades || areaFades) {
            List<View> arriving = new ArrayList<>();
            if (categoryFades) {
                arriving.addAll(categoryTitle);
                arriving.add(fadingTabs);
                if (!fabWasVisible && fabWillShow) arriving.add(fabView);
            }
            if (areaFades) {
                arriving.add(boardArea);
                // The pager only places its pages then: hidden while there were no lists, it still holds older ones.
                RecyclerView.ItemAnimator pageFade = boardRecycler.getItemAnimator();
                if (pageFade != null && listCount > 0) {
                    boardRecycler.setItemAnimator(null);
                    androidx.core.view.OneShotPreDrawListener.add(boardRecycler, () -> boardRecycler.setItemAnimator(pageFade));
                }
            }
            categoryFade.in(arriving);
        }

        // Update bottom category bar (phone mode, >= 2 categories)
        int widthDp = getResources().getConfiguration().screenWidthDp;
        categoryBar.update(shownCats, activeCatId, widthDp, tabletMode, palette, hapticsEnabled, nowMs);
        categoryBarHiddenForTyping = false;
        applyTypingState();
        if (boardAdapter != null) boardAdapter.setHasBottomBar(categoryBar.getVisibility() == View.VISIBLE);
        // A field removed by this render takes its focus away without a focus-change callback.
        rootContainer.post(this::applyTypingState);

        // Update notice banner (sound question, pending sharing offers or offline status)
        refreshNotices();

        applyCurrentInsets();
    }

    private void buildTopBar(boolean tabletMode, JSONArray cats, String activeCatId, String activeCatName) {
        long nowMs = System.currentTimeMillis();
        JSONArray allCats = board != null ? board.optJSONArray("categories") : cats;
        int archivedCount = ArchivedCategories.totalCount(allCats != null ? allCats : cats);
        StringBuilder sig = new StringBuilder();
        boolean sharedCat = currentCategory != null && !currentCategory.optString("sharedCategoryId").isEmpty();
        sig.append(tabletMode).append('|').append(palette.id).append('|').append(activeCatId).append('|').append(activeCatName)
                .append('|').append(!tabletMode && sharedCat).append('|').append(archivedCount > 0);
        if (tabletMode && cats != null) {
            for (int i = 0; i < cats.length(); i++) {
                JSONObject c = cats.optJSONObject(i);
                if (c == null) continue;
                sig.append('|').append(c.optString("id")).append(':').append(c.optString("name", "Category"))
                        .append(':').append(NoticasIcons.resolveCategoryIcon(c))
                        .append(ArchivedCategories.isArchived(c) ? ":archived" : "")
                        .append(ReminderFormatter.categoryHasOverdue(c, nowMs) ? ":overdue" : "");
            }
        }
        String nextSig = sig.toString();
        if (nextSig.equals(lastTopBarSignature) && topBar.getChildCount() > 0) return;
        lastTopBarSignature = nextSig;

        // Everything in the bar is drawn in its colours, which on a tablet can differ from the page's.
        ThemePalette bar = tabletMode ? palette.forTopBar() : palette;
        topBar.setTag(bar); // a menu opened from the bar lights its button in the same colours
        topBar.removeAllViews();
        categoryTitle.clear();
        if (tabletMode) {
            topBar.setBackgroundColor(bar.page);
            topBar.setMinimumHeight(UiStyle.dp(this, 68));
            topBar.setPadding(UiStyle.dp(this, 18), UiStyle.dp(this, 10), UiStyle.dp(this, 12), UiStyle.dp(this, 10));

            HorizontalScrollView catScroll = new HorizontalScrollView(this);
            catScroll.setHorizontalScrollBarEnabled(false);
            LinearLayout catRow = new LinearLayout(this);
            catRow.setOrientation(LinearLayout.HORIZONTAL);
            catRow.setGravity(Gravity.CENTER_VERTICAL);
            catScroll.addView(catRow);

            if (cats != null) {
                for (int i = 0; i < cats.length(); i++) {
                    JSONObject c = cats.optJSONObject(i);
                    if (c == null) continue;
                    String cid = c.optString("id");
                    String cname = c.optString("name", "Category");
                    boolean active = cid.equals(activeCatId);

                    FrameLayout tabWrap = new FrameLayout(this);
                    LinearLayout tab = new LinearLayout(this);
                    tab.setOrientation(LinearLayout.HORIZONTAL);
                    tab.setGravity(Gravity.CENTER_VERTICAL);
                    tab.setMinimumHeight(UiStyle.dp(this, 44));
                    tab.setPadding(UiStyle.dp(this, 12), UiStyle.dp(this, 6), UiStyle.dp(this, 12), UiStyle.dp(this, 6));
                    if (active) {
                        tabWrap.setBackground(UiStyle.controlBox(this, bar, bar.openCategory, 0, 0f));
                    } else {
                        tabWrap.setBackground(UiStyle.pressedControl(this, bar));
                    }
                    boolean isArch = ArchivedCategories.isArchived(c);
                    if (isArch) tabWrap.setContentDescription(cname + ", Archived");

                    NoticasIcons.IconView ic = new NoticasIcons.IconView(
                            this, NoticasIcons.resolveCategoryIcon(c), 18f,
                            active ? bar.openCategoryIcon(isArch) : bar.muted);
                    if (isArch) ic.setAlpha(.8f);
                    LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(this, 18), UiStyle.dp(this, 18));
                    ilp.rightMargin = UiStyle.dp(this, 8);
                    tab.addView(ic, ilp);

                    TextView lbl = new TextView(this);
                    lbl.setText(cname);
                    lbl.setTypeface(active ? fonts.bold : fonts.regular);
                    lbl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
                    lbl.setTextColor(active ? bar.foreground : bar.muted);
                    lbl.setSingleLine(true);
                    lbl.setEllipsize(TextUtils.TruncateAt.END);
                    lbl.setMaxWidth(UiStyle.dp(this, 220));
                    tab.addView(lbl);

                    if (active) {
                        NoticasIcons.IconView catMenu = new NoticasIcons.IconView(this, "chevron-down", 18f, bar.quietIcon);
                        catMenu.setContentDescription("Category options");
                        catMenu.setBackground(UiStyle.pressedToolbarSquare(this, bar));
                        catMenu.setOnClickListener(v -> {
                            if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                            showCategoryOptionsMenu(v, cid);
                        });
                        LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(UiStyle.dp(this, 36), UiStyle.dp(this, 36));
                        mlp.leftMargin = UiStyle.dp(this, 4);
                        tab.addView(catMenu, mlp);
                    }

                    tabWrap.addView(tab, new FrameLayout.LayoutParams(
                            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
                    if (ReminderFormatter.categoryHasOverdue(c, nowMs)) {
                        View dot = new View(this);
                        dot.setBackground(UiStyle.overdueDot(this, bar));
                        FrameLayout.LayoutParams dlp = new FrameLayout.LayoutParams(UiStyle.dp(this, 6), UiStyle.dp(this, 6));
                        dlp.gravity = Gravity.TOP | Gravity.START;
                        dlp.setMarginStart(UiStyle.dp(this, 6));
                        dlp.topMargin = UiStyle.dp(this, 6);
                        tabWrap.addView(dot, dlp);
                    }

                    if (active) {
                        tabWrap.setOnClickListener(v -> {
                            if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                            showCategoryOptionsMenu(v, cid);
                        });
                    } else {
                        tabWrap.setOnClickListener(v -> onSelectCategory(cid));
                    }
                    tabWrap.setOnLongClickListener(v -> {
                        if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
                        showCategoryOptionsMenu(v, cid);
                        return true;
                    });
                    LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                    tlp.rightMargin = UiStyle.dp(this, 6);
                    catRow.addView(tabWrap, tlp);
                }
            }

            NoticasIcons.IconView addCat = new NoticasIcons.IconView(this, "plus", 18f, bar.subtle);
            addCat.setContentDescription("New category");
            addCat.setOnClickListener(v -> SettingsAndScreens.showCategoryEditorDialog(
                    this, this, null, null, null));
            catRow.addView(addCat, new LinearLayout.LayoutParams(UiStyle.dp(this, 44), UiStyle.dp(this, 44)));

            NoticasIcons.IconView editCats = new NoticasIcons.IconView(this, "edit", 18f, bar.subtle);
            editCats.setContentDescription("Manage categories");
            editCats.setOnClickListener(v -> onManageCategories());
            catRow.addView(editCats, new LinearLayout.LayoutParams(UiStyle.dp(this, 44), UiStyle.dp(this, 44)));

            if (archivedCount > 0) {
                NoticasIcons.IconView archBtn = new NoticasIcons.IconView(this, "archive", 18f, bar.subtle);
                archBtn.setContentDescription("Archived categories");
                archBtn.setOnClickListener(v -> SettingsAndScreens.showArchivedCategories(this, this, null));
                catRow.addView(archBtn, new LinearLayout.LayoutParams(UiStyle.dp(this, 44), UiStyle.dp(this, 44)));
            }

            topBar.addView(catScroll, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        } else {
            // Phone top bar: transparent on --paper, active category heading top-left, Search + Settings top-right
            topBar.setBackgroundColor(bar.page);
            topBar.setMinimumHeight(UiStyle.dp(this, 52));
            topBar.setPadding(UiStyle.dp(this, 12), 0, UiStyle.dp(this, 12), 0);

            boolean hasCategory = activeCatId != null && !activeCatId.isEmpty();
            LinearLayout titleArea = new LinearLayout(this) {
                @Override protected void onMeasure(int widthSpec, int heightSpec) {
                    if (getChildCount() == 2 && MeasureSpec.getMode(widthSpec) != MeasureSpec.UNSPECIFIED) {
                        int maxW = Math.max(0, MeasureSpec.getSize(widthSpec) - getPaddingLeft() - getPaddingRight());
                        View second = getChildAt(1);
                        LayoutParams slp = (LayoutParams) second.getLayoutParams();
                        int reserve = slp.width + slp.leftMargin + slp.rightMargin;
                        View first = getChildAt(0);
                        first.measure(MeasureSpec.makeMeasureSpec(Math.max(0, maxW - reserve), MeasureSpec.AT_MOST), heightSpec);
                        second.measure(MeasureSpec.makeMeasureSpec(slp.width, MeasureSpec.EXACTLY), heightSpec);
                        setMeasuredDimension(MeasureSpec.getSize(widthSpec), MeasureSpec.getSize(heightSpec));
                        return;
                    }
                    super.onMeasure(widthSpec, heightSpec);
                }
            };
            titleArea.setOrientation(LinearLayout.HORIZONTAL);
            titleArea.setGravity(Gravity.CENTER_VERTICAL);

            LinearLayout titleTrigger = new LinearLayout(this);
            titleTrigger.setOrientation(LinearLayout.HORIZONTAL);
            titleTrigger.setGravity(Gravity.CENTER_VERTICAL);
            if (hasCategory) {
                titleTrigger.setBackground(UiStyle.pressedControl(this, bar));
                titleTrigger.setContentDescription(activeCatName + ", Category options");
                titleTrigger.setOnClickListener(v -> {
                    if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                    showCategoryOptionsMenu(v, activeCatId);
                });
                titleTrigger.setOnLongClickListener(v -> {
                    if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
                    onManageCategories();
                    return true;
                });
            }

            TextView heading = new TextView(this);
            heading.setText(activeCatName);
            heading.setTypeface(fonts.bold);
            heading.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
            heading.setTextColor(bar.foreground);
            heading.setSingleLine(true);
            heading.setEllipsize(TextUtils.TruncateAt.END);
            heading.setGravity(Gravity.CENTER_VERTICAL);
            heading.setPadding(UiStyle.dp(this, 12), 0, UiStyle.dp(this, hasCategory ? 4 : 8), 0);
            titleTrigger.addView(heading, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.MATCH_PARENT, 1f));
            if (hasCategory) {
                NoticasIcons.IconView chevron = new NoticasIcons.IconView(this, "chevron-down", 16f, bar.quietIcon);
                LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(UiStyle.dp(this, 16), UiStyle.dp(this, 16));
                clp.rightMargin = UiStyle.dp(this, 8);
                titleTrigger.addView(chevron, clp);
            }

            titleArea.addView(titleTrigger, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, UiStyle.dp(this, 44)));
            categoryTitle.add(titleTrigger);

            // A shared category says so with the people icon after its name, which opens who it is shared with.
            if (sharedCat) {
                JSONObject sharedCategory = currentCategory;
                NoticasIcons.IconView people = new NoticasIcons.IconView(this, "people", 18f, bar.quietIcon);
                people.setContentDescription("Shared category");
                people.setBackground(UiStyle.pressedToolbarSquare(this, bar));
                people.setOnClickListener(v -> {
                    if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                    openCategorySharing(sharedCategory);
                });
                LinearLayout.LayoutParams plp = new LinearLayout.LayoutParams(UiStyle.dp(this, 36), UiStyle.dp(this, 44));
                plp.leftMargin = UiStyle.dp(this, 4);
                titleArea.addView(people, plp);
                categoryTitle.add(people);
            }

            topBar.addView(titleArea, new LinearLayout.LayoutParams(0, UiStyle.dp(this, 44), 1f));
        }

        if (isTabletMode() && activeCatId != null && !activeCatId.isEmpty()) {
            NoticasIcons.IconView addListBtn = new NoticasIcons.IconView(this, "plus", 20f, bar.quietIcon);
            addListBtn.setContentDescription("Add list");
            addListBtn.setBackground(UiStyle.pressedToolbarSquare(this, bar));
            addListBtn.setOnClickListener(v -> {
                if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                onAddList();
            });
            LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(UiStyle.dp(this, 48), UiStyle.dp(this, 48));
            alp.rightMargin = UiStyle.dp(this, 4);
            topBar.addView(addListBtn, alp);
        }

        NoticasIcons.IconView searchBtn = new NoticasIcons.IconView(this, "search", 20f, bar.quietIcon);
        searchBtn.setContentDescription("Search");
        searchBtn.setBackground(UiStyle.pressedToolbarSquare(this, bar));
        searchBtn.setOnClickListener(v -> {
            if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
            SettingsAndScreens.showSearchScreen(this, this);
        });
        topBar.addView(searchBtn, new LinearLayout.LayoutParams(UiStyle.dp(this, 48), UiStyle.dp(this, 48)));

        NoticasIcons.IconView settingsBtn = new NoticasIcons.IconView(this, "gear", 20f, bar.quietIcon);
        settingsBtn.setContentDescription("Settings");
        settingsBtn.setBackground(UiStyle.pressedToolbarSquare(this, bar));
        settingsBtn.setOnClickListener(v -> {
            if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
            SettingsAndScreens.showSettingsPanel(this, this);
        });
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(UiStyle.dp(this, 48), UiStyle.dp(this, 48));
        slp.leftMargin = UiStyle.dp(this, 8);
        topBar.addView(settingsBtn, slp);
    }

    // A category with no lists shows a dashed slot where its first list will appear (.empty-list-slot): 12dp in,
    // 8dp under the title, 120dp tall, "+ Add list" in ink at 500. It opens the New list page.
    private void bindEmptyCategoryState(String catId, String catName) {
        emptyCategoryView.removeAllViews();
        if (catId == null || catId.isEmpty()) {
            // 0 categories in workspace: outlined primary "+ New category" CTA (matching web view.js .empty-board-button)
            emptyCategoryView.setGravity(Gravity.CENTER);
            emptyCategoryView.setPadding(UiStyle.dp(this, 24), UiStyle.dp(this, 24), UiStyle.dp(this, 24), UiStyle.dp(this, 24));
            LinearLayout newCatBtn = new LinearLayout(this);
            newCatBtn.setOrientation(LinearLayout.HORIZONTAL);
            newCatBtn.setGravity(Gravity.CENTER);
            newCatBtn.setMinimumHeight(UiStyle.dp(this, 56));
            newCatBtn.setPadding(UiStyle.dp(this, 28), UiStyle.dp(this, 14), UiStyle.dp(this, 28), UiStyle.dp(this, 14));
            newCatBtn.setBackground(UiStyle.pressedBox(this, palette, palette.buttonFill, palette.buttonLine, 1f, palette.buttonFillPressed,
                    palette.surfaceStyle.radiusControlDp));
            newCatBtn.setContentDescription("New category");
            NoticasIcons.IconView plusIcon = new NoticasIcons.IconView(this, "plus", 22f, palette.buttonInk);
            LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(this, 22), UiStyle.dp(this, 22));
            ilp.rightMargin = UiStyle.dp(this, 10);
            newCatBtn.addView(plusIcon, ilp);
            TextView newCatLabel = new TextView(this);
            newCatLabel.setText("New category");
            newCatLabel.setTypeface(fonts.bold);
            newCatLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            newCatLabel.setTextColor(palette.buttonInk);
            newCatBtn.addView(newCatLabel);
            newCatBtn.setOnClickListener(v -> {
                if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                SettingsAndScreens.showCategoryEditorDialog(this, this, null, null, null);
            });
            emptyCategoryView.addView(newCatBtn, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            return;
        }
        boolean tablet = isTabletMode();
        emptyCategoryView.setGravity(Gravity.TOP | Gravity.START);
        emptyCategoryView.setPadding(
                UiStyle.dp(this, tablet ? 18 : 12), UiStyle.dp(this, tablet ? 10 : 8),
                UiStyle.dp(this, tablet ? 18 : 12), 0);
        LinearLayout slot = new LinearLayout(this);
        slot.setOrientation(LinearLayout.HORIZONTAL);
        slot.setGravity(Gravity.CENTER);
        float slotR = UiStyle.dp(this, palette.surfaceStyle.radiusCardDp);
        android.graphics.drawable.GradientDrawable dash = new android.graphics.drawable.GradientDrawable();
        dash.setColor(0x00000000);
        dash.setCornerRadius(slotR);
        dash.setStroke(Math.round(UiStyle.dp(this, 1) * 1.5f), palette.line, UiStyle.dp(this, 4.5f), UiStyle.dp(this, 3));
        android.graphics.drawable.StateListDrawable bg = new android.graphics.drawable.StateListDrawable();
        bg.setExitFadeDuration(120);
        android.graphics.drawable.GradientDrawable pressed = new android.graphics.drawable.GradientDrawable();
        pressed.setColor(palette.hoverHighlight);
        pressed.setCornerRadius(slotR);
        pressed.setStroke(Math.round(UiStyle.dp(this, 1) * 1.5f), palette.line, UiStyle.dp(this, 4.5f), UiStyle.dp(this, 3));
        bg.addState(new int[]{android.R.attr.state_pressed}, pressed);
        bg.addState(new int[]{}, dash);
        slot.setBackground(bg);
        slot.setContentDescription("Add list");
        NoticasIcons.IconView plus = new NoticasIcons.IconView(this, "plus", 22f, palette.foreground);
        LinearLayout.LayoutParams plp = new LinearLayout.LayoutParams(UiStyle.dp(this, 22), UiStyle.dp(this, 22));
        plp.rightMargin = UiStyle.dp(this, 10);
        slot.addView(plus, plp);
        TextView label = new TextView(this);
        label.setText("Add list");
        label.setTypeface(fonts.medium);
        label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        label.setTextColor(palette.foreground);
        slot.addView(label);
        slot.setOnClickListener(v -> {
            if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
            SettingsAndScreens.showNewListScreen(this, this, catId);
        });
        int slotW = tablet
                ? UiStyle.dp(this, "wide".equals(listWidthForCategory(catId)) ? 420 : 316)
                : ViewGroup.LayoutParams.MATCH_PARENT;
        emptyCategoryView.addView(slot, new LinearLayout.LayoutParams(slotW, UiStyle.dp(this, 120)));

    }


    private void refreshNotices() {
        if (noticeBanner == null) return;
        // The sync notice comes first, as on the web's board (#board-notices: sync, recovery reminder, sound).
        if (!syncError.isEmpty()) {
            if (sessionEnded) {
                bindNotice("error", null, null, syncError, null,
                        new String[]{"Sign in again"}, new Runnable[]{this::requestSignOut}, null);
            } else {
                bindNotice("error", null, null, syncError, null, new String[0], new Runnable[0], null);
            }
            // #sync-notice asking for attention: .banner-warning, surface card with a crisp yellow left bar.
            styleWarningNotice();
        } else if (BuildConfig.AUTHENTICATED && signedIn && "conflict".equals(syncStatus) && syncConflict != null) {
            bindNotice("conflict", null, null, syncConflict.optBoolean("older")
                            ? "The cloud has an older copy of your workspace." : "Edits from another device need review.", null,
                    new String[]{"Review changes"}, new Runnable[]{() -> SyncConflictDialog.show(this, this)}, null);
            styleWarningNotice();
        } else if (BuildConfig.AUTHENTICATED && signedIn && hasPendingSync && !offlineNoticeDismissed && "offline".equals(syncStatus)) {
            // Only while something here is waiting to be sent, as on the web: with nothing to save there is nothing to say.
            bindNotice("offline", null, null, "Saved on this device. Changes will sync when you reconnect.", null,
                    new String[0], new Runnable[0], this::requestSync);
            addNoticeDismiss("Dismiss offline notice", () -> {
                offlineNoticeDismissed = true;
                refreshNotices();
            });
        } else if (BuildConfig.AUTHENTICATED && signedIn && hasPendingSync && !offlineNoticeDismissed && "unavailable".equals(syncStatus)) {
            // Connected, but the server isn't answering: not the person's connection (text.js loadingListsRetry).
            bindNotice("offline", null, null, "Can’t reach Noticas right now. Changes are saved on this device and will sync when it’s back.", null,
                    new String[0], new Runnable[0], this::requestSync);
            addNoticeDismiss("Dismiss offline notice", () -> {
                offlineNoticeDismissed = true;
                refreshNotices();
            });
        } else if (showingRecoveryReminder) {
            bindNotice("recovery", null, null,
                    "Your tasks and notes are encrypted with your password. If you forget it, a recovery code is the only way to get them back.", null,
                    new String[]{"Create recovery code"}, new Runnable[]{() -> {
                        // Opening the code's page counts as acting on it; it comes back next start if no code was saved.
                        showingRecoveryReminder = false;
                        refreshNotices();
                        SettingsAndScreens.showRecoveryCodeSettings(this, this);
                    }}, null);
            addNoticeDismiss("Dismiss recovery code reminder", () -> {
                uiPrefs.edit().putLong("recovery_reminder_dismissed_" + accountId, System.currentTimeMillis()).apply();
                showingRecoveryReminder = false;
                refreshNotices();
            });
        } else if (inviteBanner != null && inviteBanner.getVisibility() == View.VISIBLE) {
            hideNotice();
        } else if (BuildConfig.ALLOW_APK_UPDATES && apkUpdateChecker != null
                && apkUpdateChecker.shouldShowBanner(System.currentTimeMillis())) {
            ApkUpdateChecker.Release rel = apkUpdateChecker.available();
            if (rel != null) {
                bindNotice("apk-update", "download", null,
                        "Noticas " + rel.version + " is available.", null,
                        new String[]{"Download"},
                        new Runnable[]{() -> {
                            apkUpdateChecker.dismiss(rel.code, System.currentTimeMillis());
                            refreshNotices();
                            try {
                                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(rel.url)));
                            } catch (RuntimeException ignored) { /* No browser. */ }
                        }}, null);
                addNoticeDismiss("Dismiss update notice", () -> {
                    apkUpdateChecker.dismiss(rel.code, System.currentTimeMillis());
                    refreshNotices();
                });
            } else {
                hideNotice();
            }
        } else if (BuildConfig.AUTHENTICATED && localMode && !signedIn
                && uiPrefs != null && !uiPrefs.getBoolean("local_backup_dismissed", false)
                && lastExportMillis() == 0L && localOwnItemCount >= 3) {
            bindNotice("local-backup", null, null,
                    "Your notes are saved only on this device. Export a backup or create an account to keep them safe.", null,
                    new String[]{"Back up", "Create account"},
                    new Runnable[]{
                            () -> SettingsAndScreens.showSettingsAt(this, this, "data"),
                            () -> openAuthFromLocal("create")
                    }, null);
            addNoticeDismiss("Dismiss local storage reminder", () -> {
                uiPrefs.edit().putBoolean("local_backup_dismissed", true).apply();
                refreshNotices();
            });
        } else if (ArchivedCategories.isArchived(currentCategory)) {
            // An archived category says so in the last of the notices that take turns, with Unarchive (#archived-banner).
            String id = currentCategory.optString("id");
            bindNotice("archived", "archive", "Archived", "Reminders here won’t go off until you unarchive it.", null,
                    new String[]{"Unarchive"}, new Runnable[]{() -> {
                        try {
                            dispatch(new JSONObject().put("type", "category.unarchive").put("id", id));
                        } catch (JSONException ignored) {}
                    }}, null);
        } else if (openArchivedListId != null && currentCategory != null && !ArchivedCategories.isArchived(currentCategory)) {
            JSONObject archivedList = findListObj(openArchivedListId);
            if (archivedList != null && ArchivedCategories.isArchivedList(archivedList)) {
                String lid = archivedList.optString("id");
                String lname = archivedList.optString("name");
                bindNotice("archived-list", "archive", lname + " · Archived", "Reminders here won’t go off until you unarchive it.", null,
                        new String[]{"Unarchive"}, new Runnable[]{() -> {
                            openArchivedListId = null;
                            try {
                                dispatch(new JSONObject().put("type", "list.unarchive").put("id", lid));
                            } catch (JSONException ignored) {}
                        }}, null);
            } else {
                hideNotice();
            }
        } else {
            hideNotice();
        }
        maybeShowWelcome();
    }

    private void maybeShowWelcome() {
        if (welcomeDialog != null && welcomeDialog.isShowing()) return;
        if (!BuildConfig.AUTHENTICATED) return;
        String owner = signedIn ? accountId : (localMode && localAuthView == null ? "local" : "");
        if (owner == null || owner.isEmpty()) return;
        if (!importPromptEligible || board == null || syncConflict != null || sessionEnded || !syncError.isEmpty()) return;
        if (uiPrefs.contains("welcome_seen_" + owner)) return;
        final String id = owner;
        welcomeDialog = WelcomeScreen.show(this, this, () -> {
            uiPrefs.edit().putLong("welcome_seen_" + id, System.currentTimeMillis()).apply();
            welcomeDialog = null;
        });
    }

    private void styleWarningNotice() {
        float panelR = UiStyle.dp(this, palette.surfaceStyle.radiusPanelDp);
        android.graphics.drawable.Drawable base = UiStyle.surfaceBox(
                palette.background, 0, palette.selection, UiStyle.dp(this, 1), panelR);
        android.graphics.drawable.ColorDrawable bar = new android.graphics.drawable.ColorDrawable(palette.yellow);
        android.graphics.drawable.LayerDrawable bg = new android.graphics.drawable.LayerDrawable(new android.graphics.drawable.Drawable[]{base, bar});
        bg.setLayerGravity(1, Gravity.START | Gravity.FILL_VERTICAL);
        bg.setLayerWidth(1, UiStyle.dp(this, 3));
        noticeBanner.setBackground(bg);
        noticeBanner.setClipToOutline(panelR > 0f);
        int fill = androidx.core.graphics.ColorUtils.setAlphaComponent(palette.accent, 22);
        int pressedFill = androidx.core.graphics.ColorUtils.setAlphaComponent(palette.accent, 42);
        for (int i = 0; i < noticeBanner.getChildCount(); i++) {
            View child = noticeBanner.getChildAt(i);
            if (!(child instanceof LinearLayout)) continue;
            LinearLayout col = (LinearLayout) child;
            for (int j = 0; j < col.getChildCount(); j++) {
                View row = col.getChildAt(j);
                if (!(row instanceof LinearLayout) || row.getTag() == null) continue;
                LinearLayout actionRow = (LinearLayout) row;
                for (int k = 0; k < actionRow.getChildCount(); k++) {
                    View btn = actionRow.getChildAt(k);
                    if (btn instanceof TextView) {
                        ((TextView) btn).setTextColor(palette.accentText);
                        btn.setBackground(UiStyle.pressedBox(MainActivity.this, palette, fill, palette.accentText, 1f,
                                pressedFill, palette.surfaceStyle.radiusControlDp));
                    }
                }
            }
        }
    }

    /** The banner's close button (.banner>.icon-button): flush with its edge, the height of the banner. */
    private void addNoticeDismiss(String label, Runnable onDismiss) {
        NoticasIcons.IconView close = new NoticasIcons.IconView(this, "close", 20f, palette.muted);
        close.setContentDescription(label);
        close.setBackground(UiStyle.pressedToolbarSquare(this, palette));
        close.setOnClickListener(v -> onDismiss.run());
        noticeBanner.setPadding(UiStyle.dp(this, 16), 0, 0, 0);
        noticeBanner.addView(close, new LinearLayout.LayoutParams(UiStyle.dp(this, 48), UiStyle.dp(this, 48)));
    }

    private void checkRecoveryReminder() {
        if (recoveryReminderChecked || !BuildConfig.AUTHENTICATED || !signedIn || accountId == null || accountId.isEmpty()) return;
        if (uiPrefs.contains("recovery_reminder_dismissed_" + accountId)) return;
        recoveryReminderChecked = true;
        try {
            runShareAction(new JSONObject().put("type", "account_recovery_status"), r -> {
                if (!r.optBoolean("ok") || !r.optBoolean("known") || r.optBoolean("hasRecoveryCode")) return;
                long created;
                try {
                    created = java.time.OffsetDateTime.parse(r.optString("createdAt")).toInstant().toEpochMilli();
                } catch (Exception e) {
                    return;
                }
                if (System.currentTimeMillis() - created < 7L * 24 * 60 * 60 * 1000) return;
                showingRecoveryReminder = true;
                refreshNotices();
            });
        } catch (JSONException ignored) {}
    }

    private void hideNotice() {
        if (noticeBanner.getVisibility() != View.VISIBLE) {
            noticeKey = "";
            return;
        }
        noticeKey = "";
        // A notice slides back out toward its edge once it is dealt with (banner-exit, --duration-medium).
        noticeBanner.animate().cancel();
        noticeBanner.animate().alpha(0f).translationY(UiStyle.dp(this, 12)).setDuration(200)
                .setInterpolator(new android.view.animation.PathInterpolator(0.4f, 0f, 1f, 1f))
                .withEndAction(() -> {
                    noticeBanner.setVisibility(View.GONE);
                    noticeBanner.setAlpha(1f);
                    noticeBanner.setTranslationY(0f);
                    positionFloatingControls();
                }).start();
    }

    // One banner look for every notice (.banner in styles.css, phone layout): an icon beside the words, a title on its
    // own line above quieter text, and outlined answers below where the thumb finds them.
    private void bindNotice(String key, String icon, String title, String text, String line,
                            String[] actions, Runnable[] handlers, Runnable onTap) {
        boolean entering = noticeBanner.getVisibility() != View.VISIBLE || !key.equals(noticeKey);
        noticeKey = key;
        noticeBanner.removeAllViews();
        noticeBanner.setBackground(UiStyle.surfaceBox(
                palette.background, 0, palette.fieldLine, UiStyle.dp(this, 1), UiStyle.dp(this, palette.surfaceStyle.radiusPanelDp)));
        noticeBanner.setElevation(UiStyle.dp(this, 8));
        noticeBanner.setPadding(UiStyle.dp(this, 16), UiStyle.dp(this, 2), UiStyle.dp(this, 16), UiStyle.dp(this, 2));
        // A titled banner's icon leads its title; what it means starts below the icon, at the banner's edge.
        if (icon != null && title == null) {
            NoticasIcons.IconView iv = new NoticasIcons.IconView(this, icon, 20f, palette.accentText);
            LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(this, 20), UiStyle.dp(this, 20));
            ilp.topMargin = UiStyle.dp(this, 12);
            ilp.rightMargin = UiStyle.dp(this, 12);
            noticeBanner.addView(iv, ilp);
        }
        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        LinearLayout words = new LinearLayout(this);
        words.setOrientation(LinearLayout.VERTICAL);
        words.setPadding(0, UiStyle.dp(this, 10), 0, UiStyle.dp(this, actions.length > 0 ? 8 : 10));
        if (title != null) {
            TextView tv = new TextView(this);
            tv.setText(title);
            tv.setTypeface(fonts.semiBold);
            tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            tv.setTextColor(palette.foreground);
            tv.setLineSpacing(0f, 1.3f * 15f / 15f);
            LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            tlp.bottomMargin = UiStyle.dp(this, 4);
            if (icon != null) {
                LinearLayout titleRow = new LinearLayout(this);
                titleRow.setOrientation(LinearLayout.HORIZONTAL);
                titleRow.setGravity(Gravity.CENTER_VERTICAL);
                NoticasIcons.IconView iv = new NoticasIcons.IconView(this, icon, 20f, palette.accentText);
                LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(this, 20), UiStyle.dp(this, 20));
                ilp.rightMargin = UiStyle.dp(this, 8);
                titleRow.addView(iv, ilp);
                titleRow.addView(tv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                words.addView(titleRow, tlp);
            } else {
                words.addView(tv, tlp);
            }
        }
        TextView body = new TextView(this);
        body.setText(line != null ? text + "\n" + line : text);
        body.setTypeface(fonts.regular);
        body.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        body.setTextColor((title != null || "offline".equals(key)) ? palette.muted : palette.foreground);
        UiStyle.cssLines(body, 13 * 1.4f);
        words.addView(body);
        column.addView(words);
        if (actions.length > 0) {
            LinearLayout row = new LinearLayout(this);
            row.setTag("notice-actions");
            row.setOrientation(LinearLayout.HORIZONTAL);
            int btnFill = androidx.core.graphics.ColorUtils.setAlphaComponent(palette.accent, 22);
            int btnPressedFill = androidx.core.graphics.ColorUtils.setAlphaComponent(palette.accent, 42);
            int btnBorder = androidx.core.graphics.ColorUtils.setAlphaComponent(palette.accentText, 115);
            for (int i = 0; i < actions.length; i++) {
                TextView b = new TextView(this);
                b.setText(actions[i]);
                b.setTypeface(fonts.semiBold);
                b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                b.setTextColor(palette.accentText);
                b.setGravity(Gravity.CENTER);
                b.setPadding(UiStyle.dp(this, 14), 0, UiStyle.dp(this, 14), 0);
                b.setBackground(UiStyle.pressedBox(this, palette, btnFill, btnBorder, 1f,
                        btnPressedFill, palette.surfaceStyle.radiusControlDp));
                Runnable h = handlers[i];
                b.setOnClickListener(v -> {
                    if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                    h.run();
                });
                LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT, UiStyle.dp(this, 38));
                if (i > 0) blp.leftMargin = UiStyle.dp(this, 12);
                row.addView(b, blp);
            }
            LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            rlp.topMargin = UiStyle.dp(this, 2);
            rlp.bottomMargin = UiStyle.dp(this, 12);
            column.addView(row, rlp);
        }
        noticeBanner.addView(column, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        if (onTap != null) noticeBanner.setOnClickListener(v -> onTap.run());
        else {
            noticeBanner.setOnClickListener(null);
            noticeBanner.setClickable(true);
        }
        noticeBanner.setVisibility(View.VISIBLE);
        if (entering) {
            // It slides in from its edge once when it comes on screen (banner-enter, --duration-slow, --ease).
            noticeBanner.animate().cancel();
            noticeBanner.setAlpha(0f);
            noticeBanner.setTranslationY(UiStyle.dp(this, 12));
            noticeBanner.animate().alpha(1f).translationY(0f).setDuration(260)
                    .setInterpolator(new android.view.animation.PathInterpolator(0.2f, 0.8f, 0.2f, 1f)).start();
        }
        noticeBanner.addOnLayoutChangeListener(new View.OnLayoutChangeListener() {
            @Override
            public void onLayoutChange(View v, int l, int t, int r, int b, int ol, int ot, int or, int ob) {
                v.removeOnLayoutChangeListener(this);
                positionFloatingControls();
            }
        });
    }

    private void placeInviteBanner() {
        if (inviteBanner == null || listTabBar == null || boardOverlay == null) return;
        View anchor = listTabBar.getVisibility() == View.VISIBLE ? listTabBar : topBar;
        if (anchor == null) return;
        int[] anchorPos = new int[2], overlay = new int[2];
        anchor.getLocationInWindow(anchorPos);
        boardOverlay.getLocationInWindow(overlay);
        int top = anchorPos[1] - overlay[1] + anchor.getHeight() + UiStyle.dp(this, 12);
        FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) inviteBanner.getLayoutParams();
        if (lp.topMargin == top) return;
        lp.topMargin = top;
        inviteBanner.setLayoutParams(lp);
    }

    private void positionFloatingControls() {
        if (fabView == null || noticeBanner == null) return;
        boolean catVisible = categoryBar != null && categoryBar.getVisibility() == View.VISIBLE;
        int baseBottom = catVisible ? (UiStyle.dp(this, 56) + insetBottom) : 0;

        FrameLayout.LayoutParams flp = (FrameLayout.LayoutParams) fabView.getLayoutParams();
        // The 24dp hit margin inside fabView keeps the visible 56dp button 24dp from the right edge and category bar.
        flp.rightMargin = 0;
        flp.bottomMargin = baseBottom;
        fabView.setLayoutParams(flp);

        boolean fabVisible = fabView.getVisibility() == View.VISIBLE;
        int fabTop = fabVisible ? (baseBottom + UiStyle.dp(this, ADD_FAB_HIT_PAD + ADD_FAB_SIZE + 12))
                : (baseBottom + UiStyle.dp(this, catVisible ? 16 : 24));

        boolean bannerVisible = noticeBanner.getVisibility() == View.VISIBLE;
        int toastBottom = fabTop;
        if (bannerVisible) {
            FrameLayout.LayoutParams blp = (FrameLayout.LayoutParams) noticeBanner.getLayoutParams();
            if (isTabletMode()) {
                blp.width = Math.min(UiStyle.dp(this, 460),
                        Math.max(UiStyle.dp(this, 240), getResources().getDisplayMetrics().widthPixels - UiStyle.dp(this, 36)));
                blp.gravity = Gravity.BOTTOM | Gravity.START;
                blp.leftMargin = UiStyle.dp(this, 18);
                blp.rightMargin = UiStyle.dp(this, 18);
            } else {
                blp.width = Math.min(UiStyle.dp(this, 420),
                        Math.max(UiStyle.dp(this, 240), getResources().getDisplayMetrics().widthPixels - UiStyle.dp(this, 48)));
                blp.gravity = Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL;
                blp.leftMargin = UiStyle.dp(this, 24);
                blp.rightMargin = UiStyle.dp(this, 24);
            }
            blp.bottomMargin = fabTop;
            noticeBanner.setLayoutParams(blp);
            toastBottom = fabTop + noticeBanner.getHeight() + UiStyle.dp(this, 12);
        }

        // Toasts float 12dp above the banner if visible, otherwise 12dp above the + button.
        if (toasts != null) {
            toasts.place(toastBottom, getResources().getDisplayMetrics().widthPixels);
        }
    }

    private JSONObject getCurrentVisibleList() {
        return boardAdapter != null ? boardAdapter.getListAt(currentListIndex) : null;
    }

    private String getSavedActiveListId(String catId) {
        if (catId == null || catId.isEmpty()) return "";
        String mem = activeListByCategory.get(catId);
        if (mem != null) return mem;
        return uiPrefs.getString("active_list_" + catId, "");
    }

    private void saveActiveListForCurrentCategory() {
        if (currentCategory == null) return;
        JSONObject activeList = getCurrentVisibleList();
        if (activeList == null) return;
        String catId = currentCategory.optString("id");
        String listId = activeList.optString("id");
        if (!catId.isEmpty() && !listId.isEmpty()) {
            activeListByCategory.put(catId, listId);
            uiPrefs.edit().putString("active_list_" + catId, listId).apply();
        }
    }

    private String pendingShowListId;

    @Override
    public long lastExportMillis() {
        return uiPrefs.getLong(localMode && !signedIn ? "local_last_export_ms" : "last_export_ms", 0);
    }

    @Override
    public void showListWhenAdded(String listId) {
        pendingShowListId = listId;
    }

    private static int indexOfListOrMinus(JSONArray lists, String listId) {
        for (int i = 0; lists != null && i < lists.length(); i++) {
            JSONObject l = lists.optJSONObject(i);
            if (l != null && listId.equals(l.optString("id"))) return i;
        }
        return -1;
    }

    private static int indexOfList(JSONArray lists, String listId) {
        if (lists == null || listId == null || listId.isEmpty()) return 0;
        for (int i = 0; i < lists.length(); i++) {
            JSONObject l = lists.optJSONObject(i);
            if (l != null && listId.equals(l.optString("id"))) return i;
        }
        return 0;
    }

    private boolean workspaceHasAnyTasks() {
        if (board == null) return false;
        JSONArray cats = board.optJSONArray("categories");
        if (cats == null) return false;
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            JSONArray ls = c != null ? c.optJSONArray("lists") : null;
            if (ls == null) continue;
            for (int j = 0; j < ls.length(); j++) {
                JSONObject l = ls.optJSONObject(j);
                JSONArray ts = l != null ? l.optJSONArray("tasks") : null;
                if (ts != null && ts.length() > 0) return true;
            }
        }
        return false;
    }

    // ---- ListTabBarView.Listener ----

    private android.animation.ValueAnimator boardGlide;

    private void stopBoardGlide() {
        android.animation.ValueAnimator glide = boardGlide;
        boardGlide = null;
        if (glide != null) glide.cancel();
    }

    /** Scrolls the board by dx over duration ms with an ease-out cubic; a touch on the board stops it. */
    private void glideBoardBy(int dx, int duration) {
        stopBoardGlide();
        boardRecycler.stopScroll();
        final int[] done = {0};
        boardGlide = android.animation.ValueAnimator.ofFloat(0f, 1f);
        boardGlide.setDuration(duration);
        boardGlide.setInterpolator(ListSnapHelper.EASE_OUT_CUBIC);
        boardGlide.addUpdateListener(a -> {
            int to = Math.round(dx * (float) a.getAnimatedValue());
            boardRecycler.scrollBy(to - done[0], 0);
            done[0] = to;
        });
        boardGlide.addListener(new android.animation.AnimatorListenerAdapter() {
            @Override public void onAnimationEnd(android.animation.Animator a) {
                // One stopped on the way leaves the tabs where the lists are.
                if (boardGlide != a) return;
                boardGlide = null;
                listTabBar.setScrollPosition(currentListIndex, 0f);
            }
        });
        boardGlide.start();
    }

    @Override
    public void onSelectList(int index, String listId) {
        currentListIndex = index;
        saveActiveListForCurrentCategory();
        if (!isTabletMode()) {
            // The board glides straight to the tapped tab's list, 360ms plus 50ms a list up to 500ms, easing out
            // (list-navigation.js show), instead of passing each list between.
            snapHelper.clearDrag();
            int first = boardLayoutManager.findFirstVisibleItemPosition();
            View firstView = first != RecyclerView.NO_POSITION ? boardLayoutManager.findViewByPosition(first) : null;
            int width = boardRecycler.getWidth();
            if (firstView == null || width == 0) {
                boardLayoutManager.scrollToPositionWithOffset(index, 0);
                return;
            }
            int dx = (index - first) * width + firstView.getLeft();
            int pages = Math.round(Math.abs(dx) / (float) width);
            int duration = Math.min(500, 360 + 50 * Math.abs(dx) / width);
            if (pages > 3) {
                // Far lists: start a page short of the target so the glide stays quick.
                int from = index > first ? index - 1 : index + 1;
                listTabBar.glideTo(index, 500);
                boardLayoutManager.scrollToPositionWithOffset(from, 0);
                boardRecycler.post(() -> {
                    if (isFinishing() || isDestroyed()) return;
                    glideBoardBy((index - from) * width, 500);
                });
                return;
            }
            listTabBar.glideTo(index, duration);
            glideBoardBy(dx, duration);
        } else {
            boardLayoutManager.scrollToPositionWithOffset(index, 0);
            listTabBar.setScrollPosition(index, 0f);
        }
    }

    @Override
    public void onAddList() {
        if (currentCategory == null) return;
        String catId = currentCategory.optString("id");
        if (!catId.isEmpty()) {
            SettingsAndScreens.showNewListScreen(this, this, catId);
        }
    }

    @Override
    public void onOpenListMenu(View anchor, String listId) {
        JSONObject activeList = getCurrentVisibleList();
        if (activeList == null || !listId.equals(activeList.optString("id"))) {
            for (int i = 0; i < boardAdapter.getItemCount(); i++) {
                JSONObject candidate = boardAdapter.getListAt(i);
                if (candidate != null && listId.equals(candidate.optString("id"))) {
                    activeList = candidate;
                    break;
                }
            }
        }
        if (activeList == null) return;
        onListMenu(
                anchor,
                activeList.optString("id"),
                activeList.optString("name", "List"),
                !activeList.optString("sharedId").isEmpty());
    }

    @Override
    public String dragOverListTab(float rawX, float rawY, String fromListId) {
        // The finger itself, as a row that only moves up and down reports no sideways movement.
        rawX = lastRawX;
        rawY = lastRawY;
        String id = fromListId == null || isTabletMode() ? null : listTabBar.tabIdAt(rawX, rawY);
        if (id != null && id.equals(fromListId)) id = null;
        listTabBar.setDropTarget(id);
        if (fromListId == null) clearCarryHover();
        else carryHover(rawX, rawY);
        return id;
    }

    // ---- Carrying a task to another list or category (task-drag.js hoverListTab, frame's paging, category-carry.js) ----
    // Held 500ms over another list's tab or a category, or at the side of the board, the drag shows that list or
    // category and goes on there; the activity then follows the finger with the card itself.
    private float lastRawX, lastRawY;
    private BoardAdapter.Carry carry;
    private android.graphics.drawable.BitmapDrawable carryGhost;
    private String hoverKey;
    private Runnable hoverFire;
    // task-drag.js heldAtSide: turning the first page takes a card held near the screen's side briefly.
    // One picked up there has to leave the side first.
    private static final int EDGE_DP = 48, EDGE_SLOP_DP = 16;
    private static final long EDGE_HOLD_MS = 300, EDGE_REPEAT_MS = 650;
    private boolean edgeArmed;
    private int edgeDir;
    private int edgeHold;
    private float edgeX, edgeY;
    private long edgeSince;
    // When this hold last turned a page, or -1.
    private long pagedAt = -1;

    private String visibleListId() {
        JSONArray lists = currentCategory != null ? ArchivedCategories.shownLists(currentCategory, openArchivedListId) : null;
        JSONObject l = lists != null ? lists.optJSONObject(currentListIndex) : null;
        return l != null ? l.optString("id") : null;
    }

    private void clearCarryHover() {
        if (hoverFire != null) mainHandler.removeCallbacks(hoverFire);
        hoverFire = null;
        hoverKey = null;
        if (categoryBar != null) categoryBar.setDropTarget(null);
    }

    private void carryHover(float x, float y) {
        if (isTabletMode() || boardRecycler == null) return;
        long now = android.os.SystemClock.uptimeMillis();
        String key = null;
        long delay = 0;
        Runnable action = null;
        String tab = listTabBar.tabIdAt(x, y);
        String cat = tab == null && categoryBar != null ? categoryBar.categoryIdAt(x, y) : null;
        String currentCat = currentCategory != null ? currentCategory.optString("id") : null;
        if (cat != null && cat.equals(currentCat)) cat = null;
        categoryBar.setDropTarget(cat);
        if (tab != null && !tab.equals(visibleListId())) {
            final String id = tab;
            key = "tab:" + id;
            delay = 500;
            action = () -> showListForCarry(id);
        } else if (cat != null) {
            final String id = cat;
            key = "cat:" + id;
            delay = 500;
            action = () -> {
                if (!startCarry()) return;
                selectCategory(id, false);
            };
        } else if (tab == null) {
            int[] at = new int[2];
            boardRecycler.getLocationOnScreen(at);
            int margin = UiStyle.dp(this, EDGE_DP);
            int dir = 0;
            if (y >= at[1] && y <= at[1] + boardRecycler.getHeight()) {
                if (x < at[0] + margin) dir = -1;
                else if (x > at[0] + boardRecycler.getWidth() - margin) dir = 1;
            }
            JSONArray lists = currentCategory != null ? ArchivedCategories.shownLists(currentCategory, openArchivedListId) : null;
            int next = currentListIndex + dir;
            if (dir == 0) {
                edgeArmed = true;
                edgeDir = 0;
            } else if (edgeDir != dir || Math.hypot(x - edgeX, y - edgeY) > UiStyle.dp(this, EDGE_SLOP_DP)) {
                edgeDir = dir;
                edgeX = x;
                edgeY = y;
                edgeSince = now;
                pagedAt = -1;
                edgeHold++;
            }
            if (dir != 0 && edgeArmed && lists != null && next >= 0 && next < lists.length()) {
                final String id = lists.optJSONObject(next).optString("id");
                key = "edge:" + edgeHold + ":" + id;
                delay = Math.max(0, pagedAt < 0 ? EDGE_HOLD_MS - (now - edgeSince) : EDGE_REPEAT_MS - (now - pagedAt));
                action = () -> {
                    pagedAt = android.os.SystemClock.uptimeMillis();
                    showListForCarry(id);
                };
            }
        }
        if (java.util.Objects.equals(key, hoverKey)) return;
        if (hoverFire != null) mainHandler.removeCallbacks(hoverFire);
        hoverFire = null;
        hoverKey = key;
        if (action == null) return;
        final Runnable run = action;
        hoverFire = () -> {
            hoverFire = null;
            hoverKey = null;
            run.run();
            // Still held there, the side of the board turns another page after a pause.
            if (carry != null) mainHandler.postDelayed(() -> {
                if (carry != null) carryMove(lastRawX, lastRawY);
            }, 40);
        };
        mainHandler.postDelayed(hoverFire, delay);
    }

    private void showListForCarry(String listId) {
        if (!startCarry()) return;
        JSONArray lists = currentCategory != null ? ArchivedCategories.shownLists(currentCategory, openArchivedListId) : null;
        int index = lists != null ? indexOfListOrMinus(lists, listId) : -1;
        if (index < 0) return;
        if (hapticsEnabled) boardRecycler.performHapticFeedback(UiStyle.haptic("step"));
        onSelectList(index, listId);
    }

    /** Takes the drag over from the list it started in; false when that list can't hand it over. */
    private boolean startCarry() {
        if (carry != null) return true;
        if (boardAdapter == null) return false;
        BoardAdapter.Carry c = boardAdapter.handOffDrag();
        if (c == null) return false;
        carry = c;
        carryGhost = new android.graphics.drawable.BitmapDrawable(getResources(), c.shot);
        getWindow().getDecorView().getOverlay().add(carryGhost);
        placeGhost(lastRawX, lastRawY);
        // The list's own drag ends here; what follows comes to carryTouch.
        long t = android.os.SystemClock.uptimeMillis();
        android.view.MotionEvent cancel = android.view.MotionEvent.obtain(t, t,
                android.view.MotionEvent.ACTION_CANCEL, lastRawX, lastRawY, 0);
        super.dispatchTouchEvent(cancel);
        cancel.recycle();
        return true;
    }

    // app.js noticasBack: Back during a drag cancels it, leaving everything where it was.
    private boolean cancelDragForBack() {
        if (carry != null) {
            finishCarry(true);
            return true;
        }
        if (boardAdapter == null || !boardAdapter.cancelDrag()) return false;
        clearCarryHover();
        listTabBar.setDropTarget(null);
        long t = android.os.SystemClock.uptimeMillis();
        android.view.MotionEvent cancel = android.view.MotionEvent.obtain(t, t,
                android.view.MotionEvent.ACTION_CANCEL, lastRawX, lastRawY, 0);
        super.dispatchTouchEvent(cancel);
        cancel.recycle();
        return true;
    }

    private void placeGhost(float x, float y) {
        if (carryGhost == null || carry == null) return;
        // Lifted as the held row was: at its own size about the finger.
        float k = 1f;
        int w = carry.shot.getWidth(), h = carry.shot.getHeight();
        int left = Math.round(x - carry.offX * k), top = Math.round(y - carry.offY * k);
        carryGhost.setBounds(left, top, left + Math.round(w * k), top + Math.round(h * k));
        getWindow().getDecorView().invalidate();
    }

    private void carryTouch(android.view.MotionEvent e) {
        switch (e.getActionMasked()) {
            case android.view.MotionEvent.ACTION_MOVE:
                carryMove(e.getRawX(), e.getRawY());
                break;
            case android.view.MotionEvent.ACTION_UP:
                finishCarry(false);
                break;
            case android.view.MotionEvent.ACTION_CANCEL:
                finishCarry(true);
                break;
            default:
                break;
        }
    }

    private void carryMove(float x, float y) {
        placeGhost(x, y);
        carryHover(x, y);
        String tab = listTabBar.tabIdAt(x, y);
        listTabBar.setDropTarget(tab);
        int[] at = new int[2];
        boardRecycler.getLocationOnScreen(at);
        boolean overBoard = tab == null && y >= at[1] && y <= at[1] + boardRecycler.getHeight();
        View page = overBoard ? boardLayoutManager.findViewByPosition(currentListIndex) : null;
        boolean moved = page != null
                ? boardAdapter.moveCarrySlot(boardRecycler.getChildViewHolder(page), y)
                : boardAdapter.clearCarrySlot() && false;
        if (moved && hapticsEnabled) boardRecycler.performHapticFeedback(UiStyle.haptic("slot"));
    }

    private void finishCarry(boolean cancelled) {
        BoardAdapter.Carry c = carry;
        if (c == null) return;
        clearCarryHover();
        String tab = cancelled ? null : listTabBar.tabIdAt(lastRawX, lastRawY);
        listTabBar.setDropTarget(null);
        String[] drop = cancelled || tab != null ? null : boardAdapter.carryDrop();
        getWindow().getDecorView().getOverlay().remove(carryGhost);
        carryGhost = null;
        carry = null;
        c.shot.recycle();
        if (tab == null && drop == null) {
            boardAdapter.endCarry();
            return;
        }
        if (hapticsEnabled) boardRecycler.performHapticFeedback(HapticFeedbackConstants.GESTURE_END);
        if (tab != null) {
            onDropOnListTab(c.taskId, tab);
        } else {
            try {
                JSONObject act = new JSONObject().put("type", "task.move").put("id", c.taskId).put("listId", drop[0]);
                if (drop[1] != null) act.put("after", drop[1]);
                else act.put("first", true);
                // A task lands at the top level; a note has no parent to leave. Neither changes kind.
                if (!c.note) act.put("parentId", "");
                dispatch(act);
            } catch (JSONException ignored) {}
        }
        // Shown again once the board has it where it landed: after the move's own render, which queues first.
        runIo(() -> mainHandler.post(() -> {
            if (carry == null && boardAdapter != null) boardAdapter.endCarry();
        }));
    }

    @Override
    public void onReopenByDrag(String taskId, String listId, String afterTaskId, String parentId) {
        // Moved first, so a subtask taken out of its group reopens alone rather than reopening its old parent too.
        try {
            JSONObject move = new JSONObject().put("type", "task.move").put("id", taskId).put("listId", listId)
                    .put("parentId", parentId);
            if (afterTaskId != null) move.put("after", afterTaskId);
            else move.put("first", true);
            dispatch(move);
            dispatch(new JSONObject().put("type", "task.toggle").put("id", taskId));
        } catch (JSONException ignored) {}
    }

    @Override
    public void onDropInCompleted(String taskId) {
        try {
            dispatch(new JSONObject().put("type", "task.toggle").put("id", taskId));
        } catch (JSONException ignored) {}
    }

    @Override
    public void onDropOnListTab(String taskId, String targetListId) {
        boolean note = TaskOrder.isNote(findTaskObj(taskId, null));
        try {
            JSONObject act = new JSONObject()
                    .put("type", "task.move")
                    .put("id", taskId)
                    .put("listId", targetListId)
                    .put("first", true);
            // A task lands at the top level of the list; a note has no parent to leave. Neither changes kind.
            if (!note) act.put("parentId", "");
            dispatch(act);
        } catch (JSONException ignored) {}
    }

    @Override
    public void onReorderLists() {
        if (currentCategory == null) return;
        SettingsAndScreens.showListManagerSlideUp(this, this, currentCategory.optString("id"));
    }

    // ---- CategoryBarView.Listener ----

    @Override
    public void onSelectCategory(String categoryId) {
        selectCategory(categoryId, true);
    }

    private void selectCategory(String categoryId, boolean playSound) {
        JSONObject action;
        try {
            action = new JSONObject().put("type", "category.select").put("id", categoryId);
        } catch (JSONException e) {
            return;
        }
        if (board == null) {
            dispatch(action);
            return;
        }
        if (categoryId.equals(board.optString("selectedId"))) {
            if (!isTabletMode() && boardAdapter != null) {
                JSONObject active = getCurrentVisibleList();
                String activeId = active != null ? active.optString("id") : null;
                boolean scrolled = activeId != null && boardAdapter.smoothScrollListToTop(activeId);
                if (!scrolled && currentListIndex > 0 && currentCategory != null) {
                    JSONObject first = boardAdapter.getListAt(0);
                    if (first != null) onSelectList(0, first.optString("id"));
                }
            }
            return;
        }
        if (playSound) Sounds.play("categorySelect");
        // The category shows at once, drawn from the board in hand, and the choice is saved behind it. It is a
        // preference, so it starts no sync (app.js persist(preferenceOnly)): the next sync carries it.
        selectingCategoryId = categoryId;
        try {
            board.put("selectedId", categoryId);
        } catch (JSONException ignored) {}
        final long genAtStart = ++boardRenderGen;
        final long sessionGen = authSessionGen;
        renderBoard();
        runIo(() -> {
            JSONObject obj = coreResult(NoticasCore.nativeTransition(storageDir, action.toString(), System.currentTimeMillis()));
            mainHandler.post(() -> {
                if (sessionGen != authSessionGen) return;
                if (categoryId.equals(selectingCategoryId)) selectingCategoryId = null;
                if (canSkipOptimisticRedraw(obj, genAtStart)
                        && board != null && categoryId.equals(board.optString("selectedId"))) {
                    applyOptimisticMetadata(obj);
                    return;
                }
                applyCoreResponse(obj);
            });
        });
    }

    private boolean canSkipOptimisticRedraw(JSONObject obj, long genAtStart) {
        if (obj == null || !obj.optBoolean("ok") || boardRenderGen != genAtStart) return false;
        if (BuildConfig.AUTHENTICATED && !obj.optBoolean("signedIn", false) && !obj.optBoolean("localMode", false)) return false;
        JSONArray notices = obj.optJSONArray("notices");
        return notices == null || notices.length() == 0;
    }

    private boolean offlineNoticeDismissed;

    private void applyOptimisticMetadata(JSONObject obj) {
        long stamp = obj.optLong("stamp", -1);
        if (stamp >= 0 && stamp > boardStamp) boardStamp = stamp;
        String status = obj.optString("syncStatus", syncStatus);
        boolean noticeChanged = false;
        if (!"unchanged".equals(status) && !status.equals(syncStatus)) {
            syncStatus = status;
            noticeChanged = true;
        }
        boolean waiting = obj.optBoolean("hasPendingSync", hasPendingSync);
        if (waiting != hasPendingSync) {
            hasPendingSync = waiting;
            if (!waiting) offlineNoticeDismissed = false;
            noticeChanged = true;
        }
        if (!"offline".equals(syncStatus) && !"unavailable".equals(syncStatus)) {
            offlineNoticeDismissed = false;
        }
        if (obj.has("syncError")) {
            String err = obj.optString("syncError", "");
            if (!err.equals(syncError)) {
                syncError = err;
                noticeChanged = true;
            }
        }
        if (obj.has("sessionEnded")) {
            boolean ended = obj.optBoolean("sessionEnded");
            if (ended != sessionEnded) {
                sessionEnded = ended;
                noticeChanged = true;
            }
        }
        if (noticeChanged) refreshNotices();
    }

    // A category chosen and shown before the core has saved it: a board the core sends meanwhile, from a change made
    // before the choice, keeps showing it.
    private String selectingCategoryId;

    @Override
    public void onMoreCategories(View anchor, List<JSONObject> overflowCategories) {
        int archived = ArchivedCategories.totalCount(board != null ? board.optJSONArray("categories") : null);
        PopoverMenus.showCategoryOverflowMenu(
                anchor, overflowCategories, palette, fonts, System.currentTimeMillis(),
                this::onSelectCategory, this::onManageCategories, archived,
                () -> SettingsAndScreens.showArchivedCategories(this, this, null));
    }

    @Override
    public void onManageCategories() {
        SettingsAndScreens.showCategoryManagerSlideUp(this, this);
    }

    // ---- Reminders & Share Intents ----

    private void drainReminderActions() {
        JSONArray actions = Reminders.actions(this);
        if (actions.length() == 0) return;
        final long sessionGen = authSessionGen;
        runIo(() -> {
            String last = null;
            boolean anyAppliedNative = false;
            JSONArray keys = new JSONArray();
            for (int i = 0; i < actions.length(); i++) {
                JSONObject a = actions.optJSONObject(i);
                if (a == null) continue;
                String key = a.optString("key");
                if (a.optBoolean("appliedNative")) {
                    anyAppliedNative = true;
                    keys.put(key);
                    continue;
                }
                String type = a.optString("type");
                String taskId = a.optString("task");
                String date = a.optString("date");
                String time = a.optString("time");
                String nativeKind = "done".equals(type)
                        ? "done|" + date + "|" + time
                        : "later|" + a.optString("laterDate") + "|" + a.optString("laterTime") + "|" + date + "|" + time;
                long at = a.optLong("at", System.currentTimeMillis());
                last = NoticasCore.nativeApplyReminderAction(storageDir, nativeKind, taskId, at);
                keys.put(key);
            }
            if (keys.length() > 0) Reminders.applied(this, keys);
            if (last == null && anyAppliedNative) {
                last = NoticasCore.nativeOpenLocal(storageDir, !BuildConfig.AUTHENTICATED);
            }
            if (last != null) {
                final JSONObject finalObj = coreResult(last);
                mainHandler.post(() -> {
                    if (sessionGen != authSessionGen) return;
                    applyCoreResponse(finalObj);
                    if (BuildConfig.AUTHENTICATED && signedIn) requestSync();
                });
            }
        });
    }

    private void handlePendingIntent() {
        Intent intent = pendingIntent;
        if (intent == null || board == null) return;
        pendingIntent = null;
        String action = intent.getAction();
        if (Reminders.ACTION_OPEN_TASK.equals(action)) {
            String taskId = intent.getStringExtra(Reminders.EXTRA_TASK);
            if (taskId != null && !taskId.isEmpty()) openTaskById(taskId);
            return;
        }
        if (ShareTargets.ADD_TASK.equals(action)) {
            String listId = intent.getStringExtra(ShareTargets.EXTRA_LIST);
            if (listId != null && !listId.isEmpty()) {
                ShareTargets.reportUsed(this, listId);
                onQuickAdd(listId);
            }
            return;
        }
        if (Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            receiveShare(intent, intentWhileAway);
        }
    }

    // ---- Something shared to Noticas (main's MainActivity acceptShare and app.js showSharedTask) ----

    private static final int MAX_SHARED_IMAGES = 10;

    private void receiveShare(Intent intent, boolean returnAfter) {
        String type = intent.getType();
        boolean images = type != null && type.startsWith("image/");
        if (type == null || !type.startsWith("text/") && !images) return;
        String targetListId = ShareTargets.listId(intent.getStringExtra(Intent.EXTRA_SHORTCUT_ID));
        if (targetListId != null) ShareTargets.reportUsed(this, targetListId);
        String text = sharedText(intent);
        ArrayList<Uri> files = sharedFiles(intent);
        if (!images) {
            if (!text.isEmpty()) showSharedItem(text, targetListId, null, returnAfter);
            return;
        }
        // Pictures are read away from the main thread, as they may come from a slow provider. A caption shared with
        // them fills the new item.
        List<Uri> pictures = files.subList(0, Math.min(files.size(), MAX_SHARED_IMAGES));
        if (files.size() > MAX_SHARED_IMAGES) {
            Toast.makeText(this, "A note or task holds up to " + MAX_SHARED_IMAGES + " images.", Toast.LENGTH_LONG).show();
        }
        List<Uri> chosen = new ArrayList<>(pictures);
        runIo(() -> {
            List<ImageShrinker.Shrunk> shrunk = new ArrayList<>();
            for (Uri u : chosen) {
                try {
                    shrunk.add(ImageShrinker.shrink(getContentResolver(), u));
                } catch (IOException | RuntimeException ignored) {}
            }
            mainHandler.post(() -> {
                if (isDestroyed()) return;
                if (shrunk.isEmpty()) {
                    Toast.makeText(this, chosen.size() == 1 ? "This image couldn’t be added to Noticas."
                            : "These images couldn’t be added to Noticas.", Toast.LENGTH_LONG).show();
                    return;
                }
                if (shrunk.size() < chosen.size()) {
                    Toast.makeText(this, "Some of these images couldn’t be added to Noticas.", Toast.LENGTH_LONG).show();
                }
                showSharedItem(text, targetListId, shrunk, returnAfter);
            });
        });
    }

    private static String sharedText(Intent intent) {
        StringBuilder text = new StringBuilder();
        if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
            ArrayList<CharSequence> items = intent.getCharSequenceArrayListExtra(Intent.EXTRA_TEXT);
            if (items != null) for (CharSequence item : items) {
                if (item != null && !item.toString().trim().isEmpty()) {
                    text.append(text.length() > 0 ? "\n" : "").append(item.toString().trim());
                }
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
    private ArrayList<Uri> sharedFiles(Intent intent) {
        ArrayList<Uri> files = new ArrayList<>();
        String ownPhotoAuthority = getPackageName() + ".photos";
        if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
            ArrayList<Uri> streams = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (streams != null) {
                for (Uri stream : streams) {
                    if (isAllowedSharedUri(stream, ownPhotoAuthority)) files.add(stream);
                }
            }
        } else {
            Uri stream = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (isAllowedSharedUri(stream, ownPhotoAuthority)) files.add(stream);
        }
        return files;
    }

    static boolean isAllowedSharedUri(Uri uri, String ownPhotoAuthority) {
        if (uri == null) return false;
        if (!android.content.ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) return false;
        String authority = uri.getAuthority();
        return authority != null && !authority.equals(ownPhotoAuthority);
    }

    /**
     * Opens the new item filled in with what was shared, in the list it was shared to, the last list a share was saved
     * to, the list on screen, or the first category with a list; the person can pick another list in the sheet.
     */
    private boolean isActiveShareTarget(String listId) {
        if (listId == null || board == null) return false;
        JSONArray cats = board.optJSONArray("categories");
        if (cats == null) return false;
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            if (c == null || ArchivedCategories.isArchived(c)) continue;
            JSONArray lists = c.optJSONArray("lists");
            if (lists == null) continue;
            for (int j = 0; j < lists.length(); j++) {
                JSONObject l = lists.optJSONObject(j);
                if (l != null && listId.equals(l.optString("id"))) {
                    return !ArchivedCategories.isArchivedList(l);
                }
            }
        }
        return false;
    }

    private void showSharedItem(String text, String pickedListId, List<ImageShrinker.Shrunk> images, boolean returnAfter) {
        if (board == null) return;
        String listId = pickedListId != null && isActiveShareTarget(pickedListId) ? pickedListId : null;
        if (listId == null) {
            for (String id : SharedTask.recentLists(this)) {
                if (isActiveShareTarget(id)) { listId = id; break; }
            }
        }
        if (listId == null) listId = listOnScreen();
        JSONObject list = listId != null ? findListObj(listId) : null;
        if (list == null) {
            Toast.makeText(this, "Add a list first, then share to it.", Toast.LENGTH_LONG).show();
            return;
        }
        String categoryId = categoryIdOfList(listId);
        if (categoryId != null && board != null && !categoryId.equals(board.optString("selectedId"))) selectCategory(categoryId, false);
        TaskAndNoteScreens.showNewItemSheet(this, findCategoryNameForList(listId), list,
                SharedTask.lastKindIsNote(this, SharedTask.SHARED_KIND), this,
                SharedTask.fromText(text), images, (added, asNote) -> {
                    if (added != null) {
                        SharedTask.rememberList(this, added);
                        SharedTask.rememberKind(this, SharedTask.SHARED_KIND, asNote);
                        if (board != null) {
                            ShareTargets.replace(this, orderedShareTargets(board, null));
                        }
                    }
                    if (returnAfter) {
                        // Shared from another app: go back to it once the item is saved or discarded.
                        JSONObject l = added != null ? findListObj(added) : null;
                        if (l != null) {
                            if (hasSyncConflict()) {
                                Toast.makeText(this, "Saved on this device. Open Noticas to review sync changes.", Toast.LENGTH_LONG).show();
                            } else {
                                Toast.makeText(this, "Added to " + l.optString("name") + ".", Toast.LENGTH_SHORT).show();
                            }
                        }
                        moveTaskToBack(true);
                    }
                });
    }

    private String listOnScreen() {
        if (board == null) return null;
        JSONArray cats = board.optJSONArray("categories");
        if (cats == null) return null;
        String sel = board.optString("selectedId");
        JSONObject firstActiveList = null;
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            if (c == null) continue;
            JSONArray shown = ArchivedCategories.shownLists(c, openArchivedListId);
            if (shown.length() == 0) continue;
            if (firstActiveList == null && !ArchivedCategories.isArchived(c)) {
                firstActiveList = shown.optJSONObject(0);
            }
            if (sel.equals(c.optString("id"))) {
                JSONObject l = shown.optJSONObject(Math.max(0, Math.min(currentListIndex, shown.length() - 1)));
                return l != null ? l.optString("id") : null;
            }
        }
        return firstActiveList != null ? firstActiveList.optString("id") : null;
    }

    private String categoryIdOfList(String listId) {
        JSONArray cats = board != null ? board.optJSONArray("categories") : null;
        if (cats == null) return null;
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            JSONArray lists = c != null ? c.optJSONArray("lists") : null;
            if (lists == null) continue;
            for (int j = 0; j < lists.length(); j++) {
                JSONObject l = lists.optJSONObject(j);
                if (l != null && listId.equals(l.optString("id"))) return c.optString("id");
            }
        }
        return null;
    }

    /**
     * The share sheet's list shortcuts: the lists shared to most recently, then each category's first list, then the
     * rest, four in all (app.js updateShareTargets).
     */
    private JSONArray orderedShareTargets(JSONObject ws, JSONArray fallback) {
        JSONArray cats = ws != null ? ws.optJSONArray("categories") : null;
        if (cats == null) return fallback != null ? fallback : new JSONArray();
        java.util.LinkedHashMap<String, String[]> byId = new java.util.LinkedHashMap<>();
        List<String> firsts = new ArrayList<>();
        java.util.Map<String, Integer> nameCount = new java.util.HashMap<>();
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            // An archived category's lists aren't offered to share into.
            JSONArray lists = c != null && !ArchivedCategories.isArchived(c) ? c.optJSONArray("lists") : null;
            if (lists == null) continue;
            for (int j = 0; j < lists.length(); j++) {
                JSONObject l = lists.optJSONObject(j);
                if (l == null || ArchivedCategories.isArchivedList(l) || (l.has("unavailable") && !l.isNull("unavailable"))) continue;
                String name = l.optString("name");
                byId.put(l.optString("id"), new String[]{name, c.optString("name")});
                nameCount.merge(name, 1, Integer::sum);
                if (j == 0) firsts.add(l.optString("id"));
            }
        }
        java.util.LinkedHashSet<String> ids = new java.util.LinkedHashSet<>();
        for (String id : SharedTask.recentLists(this)) if (byId.containsKey(id)) ids.add(id);
        ids.addAll(firsts);
        ids.addAll(byId.keySet());
        JSONArray out = new JSONArray();
        for (String id : ids) {
            if (out.length() >= 4) break;
            String[] nc = byId.get(id);
            boolean dup = nameCount.getOrDefault(nc[0], 0) > 1;
            try {
                out.put(new JSONObject().put("id", id)
                        .put("label", dup ? nc[1] + " › " + nc[0] : nc[0])
                        .put("longLabel", nc[0] + " · " + nc[1]));
            } catch (JSONException ignored) {}
        }
        return out;
    }

    @Override
    public void openTaskById(String taskId) {
        if (board == null || taskId == null || taskId.isEmpty() || UiStyle.openPageOf(taskId) != null) return;
        JSONArray cats = board.optJSONArray("categories");
        if (cats == null) return;
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            JSONArray lists = c != null ? c.optJSONArray("lists") : null;
            if (lists == null) continue;
            String catName = c.optString("name", "Category");
            for (int j = 0; j < lists.length(); j++) {
                JSONObject l = lists.optJSONObject(j);
                JSONArray tasks = l != null ? l.optJSONArray("tasks") : null;
                if (tasks == null) continue;
                for (int k = 0; k < tasks.length(); k++) {
                    JSONObject t = tasks.optJSONObject(k);
                    if (t != null && taskId.equals(t.optString("id"))) {
                        TaskAndNoteScreens.showTaskScreen(this, catName, l, t, this);
                        return;
                    }
                }
            }
        }
    }

    // ---- BoardAdapter.Listener ----

    private JSONObject findListObj(String listId) {
        if (board == null) return null;
        JSONArray cats = board.optJSONArray("categories");
        if (cats == null) return null;
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            JSONArray lists = c != null ? c.optJSONArray("lists") : null;
            if (lists == null) continue;
            for (int j = 0; j < lists.length(); j++) {
                JSONObject l = lists.optJSONObject(j);
                if (l != null && listId.equals(l.optString("id"))) return l;
            }
        }
        return null;
    }

    private String findCategoryNameForList(String listId) {
        if (board == null) return "";
        JSONArray cats = board.optJSONArray("categories");
        if (cats == null) return "";
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            JSONArray lists = c != null ? c.optJSONArray("lists") : null;
            if (lists == null) continue;
            for (int j = 0; j < lists.length(); j++) {
                JSONObject l = lists.optJSONObject(j);
                if (l != null && listId.equals(l.optString("id"))) return c.optString("name", "Category");
            }
        }
        return currentCategory != null ? currentCategory.optString("name", "Category") : "Category";
    }

    static JSONObject buildMoveListToCategoryAction(String listId, String toCatId) throws JSONException {
        return new JSONObject()
                .put("type", "list.move")
                .put("id", listId)
                .put("categoryId", toCatId);
    }

    static JSONObject buildUndoListMoveAction(JSONObject board, JSONObject action) throws JSONException {
        String id = action.optString("id", action.optString("listId", ""));
        String toCatId = action.has("toCategoryId")
                ? action.optString("toCategoryId", "")
                : action.optString("categoryId", "");
        if (id.isEmpty() || toCatId.isEmpty() || board == null) return null;
        JSONArray catsArr = board.optJSONArray("categories");
        if (catsArr == null) return null;
        JSONObject dest = null;
        String fromCatId = null;
        int fromIndex = -1;
        for (int i = 0; i < catsArr.length(); i++) {
            JSONObject c = catsArr.optJSONObject(i);
            if (c == null) continue;
            if (toCatId.equals(c.optString("id"))) dest = c;
            if (fromCatId == null) {
                JSONArray ls = c.optJSONArray("lists");
                for (int j = 0; ls != null && j < ls.length(); j++) {
                    JSONObject l = ls.optJSONObject(j);
                    if (l != null && id.equals(l.optString("id"))) {
                        if (!c.optString("sharedCategoryId").isEmpty()) return null;
                        fromCatId = c.optString("id");
                        fromIndex = j;
                        break;
                    }
                }
            }
        }
        if (dest == null || !dest.optString("sharedCategoryId").isEmpty()) return null;
        if (fromCatId == null || fromCatId.equals(toCatId)) return null;
        return new JSONObject()
                .put("type", "list.move")
                .put("id", id)
                .put("categoryId", fromCatId)
                .put("index", fromIndex)
                .put("selectDestination", true);
    }

    /**
     * Moves a list to another category. Into or out of a shared category Undo can't take it back, since the list
     * becomes everyone's in it or is deleted there for them, so it is asked first (app.js sharedCategoryMove).
     */
    private void moveListToCategory(JSONObject list, String fromCatId, String toCatId) {
        String listId = list.optString("id");
        Runnable move = () -> {
            try {
                dispatch(buildMoveListToCategoryAction(listId, toCatId));
            } catch (JSONException ignored) {}
        };
        JSONObject from = findCategoryObj(fromCatId), to = findCategoryObj(toCatId);
        String toScId = to != null ? to.optString("sharedCategoryId", "") : "";
        String fromScId = from != null ? from.optString("sharedCategoryId", "") : "";
        boolean into = !toScId.isEmpty();
        boolean outOf = !fromScId.isEmpty();
        if (fromCatId.equals(toCatId) || (!into && !outOf) || to == null || from == null) {
            move.run();
            return;
        }
        String name = list.optString("name", "List");
        String listSharedId = list.optString("sharedId", "");
        if (into && !outOf && !listSharedId.isEmpty()) {
            moveOwnSharedList(list, listSharedId, name, to, toScId);
            return;
        }
        if (into && !outOf) {
            UiStyle.showConfirmDialog(this, palette, fonts,
                    "Share “" + name + "” with “" + to.optString("name") + "”?",
                    "Everyone in “" + to.optString("name") + "” will be able to see and change it. Undo can’t take this back.",
                    "Cancel", "Move and share", false, move);
        } else {
            // text.js moveBetweenSharedCategories*, moveOutOfSharedCategory*.
            UiStyle.showConfirmDialog(this, palette, fonts,
                    into ? "Move “" + name + "” from “" + from.optString("name") + "” to “" + to.optString("name") + "”?"
                            : "Move “" + name + "” out of “" + from.optString("name") + "”?",
                    into ? "Everyone in “" + to.optString("name") + "” will be able to see and change it. It is deleted in “"
                                    + from.optString("name") + "” for everyone in it, who can restore their copy from Recently deleted lists for 30 days. Undo can’t take this back."
                            : "It becomes a list of your own in “" + to.optString("name") + "”, and is deleted in “"
                                    + from.optString("name") + "” for everyone in it. They can restore their copy from Recently deleted lists for 30 days. Undo can’t take this back.",
                    "Cancel", into ? "Move and share" : "Move out", true, () -> {
                        if (listSharedId.isEmpty()) {
                            move.run();
                            return;
                        }
                        try {
                            runShareAction(new JSONObject()
                                    .put("type", "move_out_category_list")
                                    .put("sharedCategoryId", fromScId)
                                    .put("sharedId", listSharedId)
                                    .put("toCategoryId", toCatId), r -> {
                                if (!r.optBoolean("ok")) {
                                    if (toasts != null) toasts.showError(r.optString("error", "Couldn’t move list out."));
                                    return;
                                }
                                notice("“" + name + "” moved to “" + to.optString("name") + "”.");
                            });
                        } catch (JSONException ignored) {}
                    });
        }
    }

    private boolean movingOwnSharedList;

    /**
     * Moves a list shared on its own into a shared category, which only its owner can do. It is then shared only
     * through the category, so the people on it who aren't there are named first (text.js moveOwnSharedBody).
     */
    private void moveOwnSharedList(JSONObject list, String listSharedId, String name, JSONObject to, String toScId) {
        if (movingOwnSharedList) return;
        String toName = to.optString("name");
        JSONObject shared = list.optJSONObject("shared");
        if (shared == null || !shared.optString("owner").equals(accountId)) {
            // text.js sharedListNotYours.
            if (toasts != null) toasts.showError("“" + name + "” is shared with you by someone else, so only they can move it into “" + toName + "”.");
            return;
        }
        movingOwnSharedList = true;
        try {
            runShareAction(new JSONObject().put("type", "list_left_out").put("sharedId", listSharedId)
                    .put("sharedCategoryId", toScId), r -> {
                movingOwnSharedList = false;
                if (isFinishing() || isDestroyed()) return;
                if (!r.optBoolean("ok")) {
                    if (toasts != null) toasts.showError(r.optString("error", "Couldn’t check who is in “" + toName + "”."));
                    return;
                }
                List<String> people = new ArrayList<>();
                JSONArray rows = r.optJSONArray("people");
                for (int i = 0; rows != null && i < rows.length(); i++) {
                    JSONObject person = rows.optJSONObject(i);
                    if (person == null) continue;
                    String called = person.optString("name", ""), email = person.optString("email", "");
                    people.add(called.isEmpty() ? email : email.isEmpty() ? called : called + " (" + email + ")");
                }
                int last = people.size() - 1;
                String who = people.isEmpty() ? "" : last == 0 ? people.get(0)
                        : TextUtils.join(", ", people.subList(0, last)) + " and " + people.get(last);
                String gone = people.isEmpty() ? "Everyone it is shared with now is in “" + toName + "” already, so nobody loses it."
                        : r.optBoolean("sure") ? who + (last == 0 ? " isn’t" : " aren’t") + " in “" + toName + "” and will lose it, with no way to restore it."
                        : who + " will lose it, with no way to restore it, unless they are in “" + toName + "”. Only its owner can see everyone in it.";
                UiStyle.showConfirmDialog(this, palette, fonts,
                        "Share “" + name + "” with “" + toName + "”?",
                        "Everyone in “" + toName + "” will be able to see and change it. It is then shared only through “"
                                + toName + "”. " + gone + " Undo can’t take this back.",
                        "Cancel", "Move and share", !people.isEmpty(), () -> {
                            try {
                                runShareAction(new JSONObject().put("type", "move_list_into_category").put("sharedId", listSharedId)
                                        .put("sharedCategoryId", toScId), moved -> {
                                    if (!moved.optBoolean("ok")) {
                                        if (toasts != null) toasts.showError(moved.optString("error", "Couldn’t move the list."));
                                        return;
                                    }
                                    notice("“" + name + "” moved to “" + toName + "”.");
                                });
                            } catch (JSONException ignored) {}
                        });
            });
        } catch (JSONException ignored) {}
    }

    @Override
    public void onListMenu(View anchor, String listId, String listName, boolean isShared) {
        JSONObject l = findListObj(listId);
        if (l == null) return;
        String curCatId = currentCategory != null ? currentCategory.optString("id", "") : "";
        JSONObject sh = l.optJSONObject("shared");
        String inCat = sh != null ? sh.optString("category", "") : "";
        String sid = l.optString("sharedId", "");
        PopoverMenus.showListOptionsMenu(
                anchor, l, board, curCatId,
                BuildConfig.AUTHENTICATED && signedIn, accountId, palette, fonts,
                () -> SettingsAndScreens.showRenameListScreen(this, this, curCatId, listId, listName, null),
                () -> {
                    if (!inCat.isEmpty() && currentCategory != null) openCategorySharing(currentCategory);
                    else openListSharing(listId);
                },
                targetCatId -> moveListToCategory(l, curCatId, targetCatId),
                isTabletMode() ? null : this::onReorderLists,
                order -> {
                    try {
                        dispatch(new JSONObject().put("type", "list.sort").put("id", listId).put("sortOrder", order));
                    } catch (JSONException ignored) {}
                },
                () -> {
                    int doneCount = countTasks(l, true);
                    if (doneCount == 0) return;
                    UiStyle.showConfirmDialog(
                        this, palette, fonts,
                        "Delete completed tasks?",
                        "This permanently deletes " + doneCount + " completed " + (doneCount == 1 ? "task" : "tasks") + " from “" + listName + "”.",
                        "Cancel", "Delete", true, () -> {
                            try {
                                dispatch(new JSONObject().put("type", "list.delete-completed").put("id", listId));
                            } catch (JSONException ignored) {}
                        });
                },
                () -> {
                    if (!inCat.isEmpty() && !sid.isEmpty()) {
                        String catLabel = currentCategory != null ? currentCategory.optString("name", "this category") : "this category";
                        UiStyle.showConfirmDialog(
                                this, palette, fonts,
                                "Delete “" + listName + "”?",
                                "“" + listName + "” will be deleted for everyone in “" + catLabel + "”. Anyone in it can restore it from Recently deleted lists for 30 days.",
                                "Cancel", "Delete", true, () -> deleteListInSharedCategory(inCat, sid));
                        return;
                    }
                    Runnable remove = () -> {
                        try {
                            dispatch(new JSONObject().put("type", "list.delete").put("id", listId));
                        } catch (JSONException ignored) {}
                    };
                    int[] counts = new int[2];
                    TaskOrder.addItemCounts(l, counts);
                    if (counts[0] + counts[1] == 0) { remove.run(); return; }
                    UiStyle.showConfirmDialog(
                        this, palette, fonts,
                        "Delete list “" + listName + "”?",
                        "This will remove the list and " + TaskOrder.countWords(counts[0], counts[1]) + " inside it. You can undo this deletion.",
                        "Cancel", "Delete", true, remove);
                },
                () -> {
                    // A list shared with this account is deleted for it alone; its owner is asked how (list.leave).
                    boolean own = sh != null && accountId.equals(sh.optString("owner"));
                    if (own) SharedListDelete.owned(this, this, listName, sid);
                    else SharedListDelete.leave(this, this, listName, sid);
                },
                currentCategory != null && !ArchivedCategories.isArchived(currentCategory) ? () -> {
                    try {
                        if (ArchivedCategories.isArchivedList(l)) {
                            if (listId.equals(openArchivedListId)) openArchivedListId = null;
                            dispatch(new JSONObject().put("type", "list.unarchive").put("id", listId));
                        } else {
                            if (listId.equals(openArchivedListId)) openArchivedListId = null;
                            dispatch(new JSONObject().put("type", "list.archive").put("id", listId));
                        }
                    } catch (JSONException ignored) {}
                } : null);
    }

    @Override
    public void onBackPressed() {
        if (cancelDragForBack()) return;
        if (boardOverlay == null && authBack != null && authBack.getAsBoolean()) return;
        moveTaskToBack(true);
    }

    @Override
    public void onListShare(String listId) {
        if (BuildConfig.AUTHENTICATED && signedIn) {
            JSONObject l = findListObj(listId);
            JSONObject sh = l != null ? l.optJSONObject("shared") : null;
            if (sh != null && !sh.optString("category").isEmpty() && currentCategory != null) {
                openCategorySharing(currentCategory);
                return;
            }
            openListSharing(listId);
        }
    }

    @Override
    public void onQuickAdd(String listId) {
        JSONObject l = findListObj(listId);
        if (l != null) {
            TaskAndNoteScreens.showNewItemSheet(this, findCategoryNameForList(listId), l,
                    SharedTask.lastKindIsNote(this, SharedTask.addedKindKey(listId)), this, null, null, (added, asNote) -> {
                        if (added != null) SharedTask.rememberKind(this, SharedTask.addedKindKey(added), asNote);
                    });
        }
    }

    @Override
    public void onToggleTask(String taskId, boolean completing, long lastTickMs) {
        JSONObject action;
        try {
            action = new JSONObject().put("type", "task.toggle").put("id", taskId);
        } catch (JSONException e) {
            return;
        }
        // The sound rings now, with the tick; the row stays in place until its tick (and its subtasks') has
        // finished, then moves (app.js animateTaskStatus). Completions in a quick run all wait until the run has
        // paused for a second, and a cleared list's last row until its celebration is over.
        // Tapped again while it still waits in place: the tick is taken back, and nothing changes.
        for (JSONObject held : heldToggles) {
            if (taskId.equals(held.optString("id"))) {
                heldToggles.remove(held);
                Sounds.play(completing ? "complete" : "reopen");
                if (heldToggles.isEmpty()) mainHandler.removeCallbacks(flushToggles);
                return;
            }
        }
        playActionSound(action);
        boolean run = completing && !heldToggles.isEmpty();
        long delay = 600 + lastTickMs;
        if (run) delay = Math.max(delay, 1000);
        if (completing && clearsList(taskId)) {
            long celebrateAt = lastTickMs + Sounds.CLEARED_PAUSE_MS;
            delay = Math.max(delay, celebrateAt + 944);
            if (boardAdapter != null) {
                String listId = listIdOfTask(taskId);
                mainHandler.postDelayed(() -> boardAdapter.celebrateCleared(listId), celebrateAt);
            }
        }
        heldToggles.add(action);
        mainHandler.removeCallbacks(flushToggles);
        mainHandler.postDelayed(flushToggles, delay);
    }

    private final List<JSONObject> heldToggles = new ArrayList<>();

    private boolean isHeld(String taskId) {
        if (taskId == null || taskId.isEmpty()) return false;
        for (JSONObject a : heldToggles) if (taskId.equals(a.optString("id"))) return true;
        return false;
    }
    private final Runnable flushToggles = () -> {
        List<JSONObject> actions = new ArrayList<>(heldToggles);
        heldToggles.clear();
        if (actions.isEmpty()) return;
        if (actions.size() == 1) {
            dispatchQuietly(actions.get(0));
            return;
        }
        // Apply a quick run of completions together so all completed rows collapse in one smooth motion.
        final long sessionGen = authSessionGen;
        runIo(() -> {
            JSONObject last = null;
            for (JSONObject a : actions) {
                JSONObject res = coreResult(NoticasCore.nativeTransition(storageDir, a.toString(), System.currentTimeMillis()));
                last = res;
                if (res == null || !res.optBoolean("ok")) break;
            }
            JSONObject finalObj = last;
            mainHandler.post(() -> {
                if (sessionGen != authSessionGen) return;
                applyCoreResponse(finalObj);
                if (BuildConfig.AUTHENTICATED && signedIn) syncSoon();
            });
        });
    };

    // Whether ticking this task leaves its list with nothing open, counting ticks still held in place.
    private boolean clearsList(String taskId) {
        JSONObject[] listOut = new JSONObject[1];
        JSONObject task = findTaskObj(taskId, listOut);
        if (task == null || listOut[0] == null) return false;
        java.util.Set<String> held = new java.util.HashSet<>();
        for (JSONObject a : heldToggles) held.add(a.optString("id"));
        JSONArray tasks = listOut[0].optJSONArray("tasks");
        for (int i = 0; tasks != null && i < tasks.length(); i++) {
            JSONObject t = tasks.optJSONObject(i);
            // Notes stay: a list is cleared when its tasks are.
            if (t == null || t.optBoolean("done") || TaskOrder.isNote(t)) continue;
            String id = t.optString("id");
            if (id.equals(taskId) || taskId.equals(t.optString("parentId"))) continue;
            if (held.contains(id) || held.contains(t.optString("parentId"))) continue;
            return false;
        }
        return true;
    }

    private String listIdOfTask(String taskId) {
        JSONObject[] listOut = new JSONObject[1];
        findTaskObj(taskId, listOut);
        return listOut[0] != null ? listOut[0].optString("id") : "";
    }

    // A change whose sound and toast were already given.
    private void dispatchQuietly(JSONObject action) {
        dispatchQuietly(action, null);
    }

    private void dispatchQuietly(JSONObject action, Runnable then) {
        final long sessionGen = authSessionGen;
        runIo(() -> {
            JSONObject obj = coreResult(NoticasCore.nativeTransition(storageDir, action.toString(), System.currentTimeMillis()));
            mainHandler.post(() -> {
                if (sessionGen != authSessionGen) return;
                noteMovedListToShow(action, obj);
                applyCoreResponse(obj);
                if (then != null) then.run();
                if (BuildConfig.AUTHENTICATED && signedIn) syncSoon();
            });
        });
    }

    private void noteMovedListToShow(JSONObject action, JSONObject res) {
        if (res != null && res.optBoolean("ok")
                && "list.move".equals(action.optString("type"))
                && action.optBoolean("selectDestination")) {
            String listId = action.optString("id", action.optString("listId", ""));
            if (!listId.isEmpty()) pendingShowListId = listId;
        }
    }

    // The largest side and quality of a picture kept here, as ImageShrinker keeps one chosen from the phone.
    private static final int EDITED_IMAGE_EDGE = 1600;
    private static final int EDITED_IMAGE_QUALITY = 85;

    @Override
    public void storeEditedImage(Bitmap edited, Consumer<JSONObject> onStored) {
        runIo(() -> {
            JSONObject stored = null;
            byte[] jpeg = null;
            String quotaErr = null;
            try {
                ImageShrinker.Shrunk shrunk = ImageShrinker.shrinkBitmap(edited);
                jpeg = shrunk.jpeg;
                JSONObject res = parseCoreJson(NoticasCore.nativeStoreImage(storageDir, jpeg, shrunk.width, shrunk.height));
                if (res != null && res.optBoolean("ok")) stored = res.optJSONObject("image");
                else if (res != null && res.optBoolean("quotaFull")) quotaErr = res.optString("error", null);
            } catch (java.io.IOException | RuntimeException ignored) {
                // Reported below as a picture that couldn't be kept.
            }
            edited.recycle();
            final JSONObject ref = stored;
            final byte[] shown = jpeg;
            final String err = quotaErr;
            mainHandler.post(() -> {
                if (ref != null && shown != null) imageRepo.putBytes(ref.optString("id"), shown);
                else if (err != null && toasts != null) toasts.showError(err);
                else Toast.makeText(this, err != null ? err : "The image couldn’t be saved. Try again.", Toast.LENGTH_LONG).show();
                onStored.accept(ref);
            });
        });
    }

    @Override
    public void onReminderChip(String taskId) {
        JSONObject[] listOut = new JSONObject[1];
        JSONObject task = findTaskObj(taskId, listOut);
        if (task == null) return;
        boolean shared = listOut[0] != null && !listOut[0].optString("sharedId").isEmpty();
        ReminderPickerDialog.show(this, task.optJSONObject("reminder"), shared, weekStartsMonday, use24Hour,
                hapticsEnabled, palette, fonts, chosen -> {
                    try {
                        dispatch(new JSONObject().put("type", "task.reminder").put("id", taskId)
                                .put("reminder", chosen != null ? chosen : JSONObject.NULL));
                    } catch (JSONException ignored) {}
                });
    }

    @Override
    public void onOpenItem(String listId, String taskId, boolean note) {
        openTaskById(taskId);
    }

    @Override
    public void onReorderTask(String taskId, String targetListId, String afterTaskId, boolean first, String parentId) {
        try {
            JSONObject act = new JSONObject()
                    .put("type", "task.move")
                    .put("id", taskId)
                    .put("listId", targetListId);
            if (parentId != null) act.put("parentId", parentId);
            if (first) act.put("first", true);
            else if (afterTaskId != null) act.put("after", afterTaskId);
            dispatch(act);
        } catch (JSONException ignored) {}
    }

    @Override
    public void onRefreshSync() {
        requestSync();
    }

    @Override
    public void onListVerticalScroll() {
        if (!isTabletMode() && listTabBar != null && listTabBar.getVisibility() == View.VISIBLE) {
            listTabBar.recenterIfNeeded();
        }
    }

    // ---- TaskAndNoteScreens.Host & SettingsAndScreens.Host ----

    @Override public UiStyle.Fonts fonts() { return fonts; }
    @Override public boolean isAuthenticated() { return BuildConfig.AUTHENTICATED; }
    @Override public boolean isSignedIn() { return signedIn; }
    @Override public boolean isLocalMode() { return localMode && !signedIn; }

    @Override
    public void openAuthFromLocal(String view) {
        if (!BuildConfig.AUTHENTICATED || signedIn || !localMode) return;
        flushPendingEditsNow();
        drainIoPool(500L);
        localAuthView = "create".equals(view) ? "create" : "sign-in";
        openDialogs.clear();
        openPageKindSyncs.clear();
        welcomeDialog = null;
        UiStyle.dismissAllDialogsFor(this);
        applyWindowTheme(true);
        renderAuthScreen();
    }

    @Override
    public void requestDeleteLocalData() {
        if (!BuildConfig.AUTHENTICATED || signedIn || !localMode) return;
        final long exitGen = ++authSessionGen;
        localMode = false;
        localAuthView = null;
        localOwnItemCount = 0;
        hasLocalUserContent = false;
        mainHandler.removeCallbacks(flushToggles);
        heldToggles.clear();
        openDialogs.clear();
        openPageKindSyncs.clear();
        welcomeDialog = null;
        UiStyle.dismissAllDialogsFor(this);
        AuthViews.forgetPendingCode(this);
        runIo(() -> {
            JSONObject obj = parseCoreJson(NoticasCore.nativeClearLocalMode(storageDir));
            SharedTask.forget(getApplicationContext());
            mainHandler.post(() -> {
                if (exitGen != authSessionGen) return;
                clearSignedOutState();
                if (uiPrefs != null) {
                    uiPrefs.edit()
                            .remove("local_backup_dismissed")
                            .remove("local_last_export_ms")
                            .remove("local_image_bytes")
                            .remove("welcome_seen_local")
                            .apply();
                }
                board = null;
                lastTopBarSignature = null;
                lastAppliedShareTargetsJson = null;
                imageRepo.clearAll();
                importPromptEligible = false;
                applyCoreResponse(obj);
            });
        });
    }
    @Override public String accountEmail() { return accountEmail; }
    @Override public String accountName() { return accountName; }
    @Override public boolean hasPendingSync() { return hasPendingSync; }
    @Override public String syncStatus() { return syncStatus; }
    @Override public String syncError() { return syncError; }
    @Override public boolean hasSyncConflict() { return syncConflict != null; }
    @Override public void openSyncConflict() { SyncConflictDialog.show(this, this); }
    @Override public int pendingOffersCount() { return pendingOffersCount; }
    @Override public ApkUpdateChecker.Release availableApkUpdate() {
        return BuildConfig.ALLOW_APK_UPDATES && apkUpdateChecker != null ? apkUpdateChecker.available() : null;
    }
    @Override public String themeMode() { return themeMode; }
    @Override public String lightTheme() { return lightTheme; }
    @Override public String darkTheme() { return darkTheme; }
    @Override public String corners() { return themeCorners; }
    @Override public String font() { return themeFont; }
    @Override public String launcherIcon() { return LauncherIcons.currentId(this); }
    @Override public boolean hapticsEnabled() { return hapticsEnabled; }
    @Override public boolean soundsEnabled() { return soundsEnabled; }
    @Override public boolean weekStartsMonday() { return weekStartsMonday; }
    @Override public boolean is24Hour() { return use24Hour; }
    @Override public boolean isTabletMode() {
        Configuration cfg = getResources().getConfiguration();
        return cfg.screenWidthDp > 720 && cfg.screenHeightDp > 540;
    }

    @Override
    public List<String> recentSearches() {
        List<String> out = new ArrayList<>();
        String raw = uiPrefs.getString("recent_searches", "[]");
        try {
            JSONArray arr = new JSONArray(raw);
            for (int i = 0; i < arr.length(); i++) {
                String s = arr.optString(i, "").trim();
                if (!s.isEmpty()) out.add(s);
            }
        } catch (JSONException ignored) {}
        return out;
    }

    @Override
    public void saveRecentSearch(String query) {
        if (query == null || query.trim().isEmpty()) return;
        String q = query.trim();
        List<String> list = recentSearches();
        // Keep the last 10, a query once whatever its case.
        list.removeIf(s -> s.equalsIgnoreCase(q));
        list.add(0, q);
        while (list.size() > 10) list.remove(list.size() - 1);
        JSONArray arr = new JSONArray();
        for (String s : list) arr.put(s);
        uiPrefs.edit().putString("recent_searches", arr.toString()).apply();
    }

    @Override
    public void removeRecentSearch(String query) {
        List<String> list = recentSearches();
        list.remove(query);
        JSONArray arr = new JSONArray();
        for (String s : list) arr.put(s);
        uiPrefs.edit().putString("recent_searches", arr.toString()).apply();
    }

    @Override
    public void clearRecentSearches() {
        uiPrefs.edit().putString("recent_searches", "[]").apply();
    }

    // Theme preferences are device-local and only written by applyThemeChoice; hydrate once from
    // disk on startup so a held or in-flight sync response carrying an older theme snapshot can
    // never overwrite a newly picked theme.
    private boolean themeLoaded = false;
    private long themeGen = 0;

    private void syncActiveFonts() {
        boolean sans = palette.isSans();
        fonts = sans ? sansFonts : monoFonts;
        if (UiStyle.sansFontActive != sans) {
            UiStyle.sansFontActive = sans;
            if (getWindow() != null) UiStyle.applyExactText(getWindow().getDecorView());
        }
    }

    @Override
    public void setTheme(String mode, String light, String dark) {
        applyThemeChoice(mode, light, dark, themeCorners, themeFont);
    }

    @Override
    public void setCorners(String corners) {
        applyThemeChoice(themeMode, lightTheme, darkTheme, corners, themeFont);
    }

    @Override
    public void setFont(String font) {
        applyThemeChoice(themeMode, lightTheme, darkTheme, themeCorners, font);
    }

    @Override
    public void setLauncherIcon(String id) {
        LauncherIcons.choose(this, id);
    }

    private void applyThemeChoice(String mode, String light, String dark, String corners, String font) {
        themeMode = mode;
        lightTheme = light;
        darkTheme = dark;
        themeCorners = corners;
        themeFont = font;
        themeLoaded = true;
        palette = ThemePalette.resolve(themeMode, lightTheme, darkTheme, isSystemDark(), themeCorners, themeFont);
        syncActiveFonts();
        boolean onAuth = isOnAuthScreen();
        applyWindowTheme(onAuth);
        final long genAtStart = ++boardRenderGen;
        final long myThemeGen = ++themeGen;
        if (onAuth) {
            renderAuthScreen();
        } else if (board != null) {
            renderBoard();
        }
        JSONObject action;
        try {
            action = new JSONObject().put("type", "theme").put("mode", mode).put("light", light).put("dark", dark)
                    .put("corners", corners).put("font", font);
        } catch (JSONException e) {
            return;
        }
        final long sessionGen = authSessionGen;
        runIo(() -> {
            JSONObject obj = coreResult(NoticasCore.nativeTransition(storageDir, action.toString(), System.currentTimeMillis()));
            mainHandler.post(() -> {
                if (sessionGen != authSessionGen) return;
                if (myThemeGen != themeGen) return;
                if (obj != null && obj.optBoolean("ok") && boardRenderGen == genAtStart
                        && mode.equals(themeMode) && light.equals(lightTheme) && dark.equals(darkTheme)
                        && corners.equals(themeCorners) && font.equals(themeFont)) {
                    JSONArray notices = obj.optJSONArray("notices");
                    if (notices == null || notices.length() == 0) {
                        applyOptimisticMetadata(obj);
                        return;
                    }
                }
                applyCoreResponse(obj);
            });
        });
    }

    @Override
    public void setHapticsEnabled(boolean enabled) {
        hapticsEnabled = enabled;
        UiStyle.hapticsOn = enabled;
        if (board != null) {
            try {
                board.put("haptics", enabled);
            } catch (JSONException ignored) {}
        }
        if (listTabBar != null) listTabBar.setHapticsEnabled(enabled);
        if (categoryBar != null) categoryBar.setHapticsEnabled(enabled);
        if (boardAdapter != null) boardAdapter.setHapticsEnabled(enabled);
        final long genAtStart = ++boardRenderGen;
        JSONObject action;
        try {
            action = new JSONObject().put("type", "haptics").put("enabled", enabled);
        } catch (JSONException e) {
            return;
        }
        final long sessionGen = authSessionGen;
        runIo(() -> {
            JSONObject obj = coreResult(NoticasCore.nativeTransition(storageDir, action.toString(), System.currentTimeMillis()));
            mainHandler.post(() -> {
                if (sessionGen != authSessionGen) return;
                if (canSkipOptimisticRedraw(obj, genAtStart) && enabled == hapticsEnabled) {
                    applyOptimisticMetadata(obj);
                    if (BuildConfig.AUTHENTICATED && signedIn) syncSoon();
                    return;
                }
                applyCoreResponse(obj);
                if (BuildConfig.AUTHENTICATED && signedIn) syncSoon();
            });
        });
    }

    @Override
    public void setSoundsEnabled(boolean enabled) {
        soundsEnabled = enabled;
        Sounds.setEnabled(enabled);
        uiPrefs.edit().putBoolean("sounds_enabled", enabled).apply();
    }

    @Override
    public void setWeekStartsMonday(boolean monday) {
        weekStartsMonday = monday;
        uiPrefs.edit().putBoolean("week_starts_monday", monday).apply();
    }

    @Override
    public void setIs24Hour(boolean is24h) {
        use24Hour = is24h;
        uiPrefs.edit().putBoolean("time_format_24h", is24h).apply();
        if (board != null) renderBoard();
    }

    private String listWidthForCategory(String categoryId) {
        String fallback = "wide".equals(uiPrefs.getString("list_width", "standard")) ? "wide" : "standard";
        if (categoryId == null || categoryId.isEmpty()) return fallback;
        String value = uiPrefs.getString("list_width:" + categoryId, fallback);
        return "wide".equals(value) ? "wide" : "standard";
    }

    private void setListWidthForCategory(String categoryId, String width) {
        if (categoryId == null || categoryId.isEmpty()) return;
        String normalized = "wide".equals(width) ? "wide" : "standard";
        uiPrefs.edit().putString("list_width:" + categoryId, normalized).apply();
        if (board != null && currentCategory != null && categoryId.equals(currentCategory.optString("id"))) {
            renderBoard();
        }
    }

    private void showCategoryOptionsMenu(View anchor, String categoryId) {
        if (board == null || categoryId == null || categoryId.isEmpty()) return;
        JSONArray allCats = board.optJSONArray("categories");
        if (allCats == null) return;
        JSONObject target = null;
        int unarchivedCount = 0;
        for (int i = 0; i < allCats.length(); i++) {
            JSONObject c = allCats.optJSONObject(i);
            if (c == null) continue;
            if (!ArchivedCategories.isArchived(c)) unarchivedCount++;
            if (categoryId.equals(c.optString("id"))) target = c;
        }
        if (target == null) return;
        final JSONObject cat = target;
        boolean archived = ArchivedCategories.isArchived(cat);
        boolean canArchive = !archived && unarchivedCount > 1;
        PopoverMenus.showCategoryOptionsMenu(
                anchor, cat, canArchive, signedIn, accountId, listWidthForCategory(categoryId), palette, fonts,
                () -> SettingsAndScreens.showCategoryEditorDialog(this, this, cat, null, null),
                () -> {
                    try {
                        dispatch(new JSONObject()
                                .put("type", archived ? "category.unarchive" : "category.archive")
                                .put("id", categoryId));
                    } catch (JSONException ignored) {}
                },
                () -> openCategorySharing(cat),
                () -> openCategoryDeletedLists(cat),
                this::onManageCategories,
                isTabletMode() ? width -> setListWidthForCategory(categoryId, width) : null,
                () -> confirmDeleteCategory(cat, null));
    }

    @Override
    public void dispatch(JSONObject action) {
        dispatch(action, null, null, null);
    }

    @Override
    public void addItem(JSONObject add, List<ImageShrinker.Shrunk> images, Consumer<Boolean> onResult) {
        dispatch(add, images, null, null, onResult);
    }

    @Override
    public void removeImage(JSONObject action, Consumer<JSONArray> onRestored) {
        dispatch(action, null, onRestored, null);
    }

    // Keeps new pictures on this device and names them in the action that adds their item.
    // Returns how many couldn't be saved, stopping early if image storage is full.
    private int storeNewImages(JSONObject add, List<ImageShrinker.Shrunk> images, String[] quotaErrorOut) {
        JSONArray refs = new JSONArray();
        for (ImageShrinker.Shrunk shrunk : images) {
            JSONObject res = parseCoreJson(NoticasCore.nativeStoreImage(storageDir, shrunk.jpeg, shrunk.width, shrunk.height));
            JSONObject ref = res != null && res.optBoolean("ok") ? res.optJSONObject("image") : null;
            if (ref != null) {
                refs.put(ref);
            } else if (res != null && res.optBoolean("quotaFull")) {
                if (quotaErrorOut != null) quotaErrorOut[0] = res.optString("error", null);
                break;
            }
        }
        try {
            if (refs.length() > 0) add.put("images", refs);
        } catch (JSONException ignored) { /* The key is a string. */ }
        return images.size() - refs.length();
    }

    private void dispatch(JSONObject action, List<ImageShrinker.Shrunk> newImages, Consumer<JSONArray> onImageRestored, Runnable then) {
        dispatch(action, newImages, onImageRestored, then, null);
    }

    // {@code then}, which may be null, runs once the change is on the board.
    private void dispatch(JSONObject action, List<ImageShrinker.Shrunk> newImages, Consumer<JSONArray> onImageRestored, Runnable then, Consumer<Boolean> onOutcome) {
        playActionSound(action);
        requestNotificationsForReminder(action);
        Runnable toast = undoToastFor(action, onImageRestored);
        if (toast != null) mainHandler.postDelayed(toast, 60);
        final java.util.Set<String> before = "task.add".equals(action.optString("type")) ? allTaskIds() : null;
        final boolean withImages = newImages != null && !newImages.isEmpty();
        final long sessionGen = authSessionGen;
        runIo(() -> {
            final String[] quotaErr = new String[1];
            final int lost = withImages ? storeNewImages(action, newImages, quotaErr) : 0;
            JSONObject obj = coreResult(NoticasCore.nativeTransition(storageDir, action.toString(), System.currentTimeMillis()));
            mainHandler.post(() -> {
                if (sessionGen != authSessionGen) return;
                boolean ok = obj != null && obj.optBoolean("ok");
                if (toast != null && !ok) {
                    mainHandler.removeCallbacks(toast);
                }
                noteMovedListToShow(action, obj);
                applyCoreResponse(obj);
                if (onOutcome != null) onOutcome.accept(ok);
                if (then != null) then.run();
                if (lost > 0 && obj != null && obj.optBoolean("ok") && toasts != null) {
                    if (quotaErr[0] != null && !quotaErr[0].isEmpty()) toasts.showError(quotaErr[0]);
                    else toasts.showError(lost == 1 ? "An image couldn’t be saved." : lost + " images couldn’t be saved.");
                }
                if (before != null && boardAdapter != null) {
                    java.util.Set<String> added = allTaskIds();
                    added.removeAll(before);
                    boardAdapter.markAdded(added);
                    String listId = action.optString("listId");
                    String addedId = action.optString("id");
                    if (addedId.isEmpty() && !added.isEmpty()) addedId = added.iterator().next();
                    if (!listId.isEmpty()) boardAdapter.scrollToAddedTask(listId, addedId);
                }
                // A theme or a category chosen is a preference: it starts no sync (app.js persist(preferenceOnly)).
                String type = action.optString("type");
                if (BuildConfig.AUTHENTICATED && signedIn && !"theme".equals(type) && !"category.select".equals(type)) {
                    if (withImages) requestSync();
                    else syncSoon();
                }
            });
        });
    }

    private java.util.Set<String> allTaskIds() {
        return allTaskIds(board);
    }

    static java.util.Set<String> allTaskIds(JSONObject boardObj) {
        java.util.Set<String> ids = new java.util.HashSet<>();
        JSONArray cats = boardObj != null ? boardObj.optJSONArray("categories") : null;
        for (int c = 0; cats != null && c < cats.length(); c++) {
            JSONObject cat = cats.optJSONObject(c);
            JSONArray ls = cat != null ? cat.optJSONArray("lists") : null;
            for (int l = 0; ls != null && l < ls.length(); l++) {
                JSONObject list = ls.optJSONObject(l);
                JSONArray ts = list != null ? list.optJSONArray("tasks") : null;
                for (int t = 0; ts != null && t < ts.length(); t++) {
                    JSONObject task = ts.optJSONObject(t);
                    if (task != null) ids.add(task.optString("id"));
                }
            }
        }
        return ids;
    }

    // The toast a change shows, with its Undo, as the web board stages it for the same action (app.js banners).
    private Runnable undoToastFor(JSONObject action, Consumer<JSONArray> onImageRestored) {
        if (toasts == null) return null;
        String type = action.optString("type");
        String id = action.optString("id");
        try {
            switch (type) {
                case "task.delete": {
                    JSONObject task = findTaskObj(id, null);
                    if (task == null) return null;
                    String name = TaskOrder.itemName(task);
                    return () -> toasts.showUndo("“" + name + "” deleted.", () -> undoDelete(id));
                }
                case "list.delete": {
                    JSONObject list = findListObj(id);
                    if (list == null) return null;
                    String name = list.optString("name");
                    if (ArchivedCategories.isArchivedList(list)) {
                        List<JSONObject> restore = new ArrayList<>();
                        restore.add(new JSONObject().put("type", "undo").put("id", id));
                        restore.add(new JSONObject().put("type", "list.archive").put("id", id));
                        return () -> toasts.showUndo("“" + name + "” deleted.", () -> undoWithAll(restore));
                    }
                    return () -> toasts.showUndo("“" + name + "” deleted.", () -> undoDelete(id));
                }
                case "list.move": {
                    JSONObject back = buildUndoListMoveAction(board, action);
                    if (back == null) return null;
                    String toCatId = action.has("toCategoryId")
                            ? action.optString("toCategoryId", "")
                            : action.optString("categoryId", "");
                    JSONObject dest = findCategoryObj(toCatId);
                    JSONObject list = findListObj(id);
                    if (dest == null || list == null) return null;
                    String fromCatId = back.optString("categoryId");
                    String listName = list.optString("name", "List");
                    String destName = dest.optString("name", "Category");
                    return () -> toasts.showUndo("“" + listName + "” moved to “" + destName + "”.", () -> {
                        if (findCategoryObj(fromCatId) == null) {
                            toasts.showError("Restore the original category before undoing this move.");
                            return;
                        }
                        JSONObject currentDest = findCategoryObj(toCatId);
                        JSONArray destLists = currentDest != null ? currentDest.optJSONArray("lists") : null;
                        if (indexOfListOrMinus(destLists, id) < 0) {
                            toasts.showError("The list must be in the category it was moved to before you can undo this move.");
                            return;
                        }
                        undoWith(back);
                    });
                }
                case "category.delete": {
                    JSONObject cat = findCategoryObj(id);
                    if (cat == null) return null;
                    String name = cat.optString("name");
                    List<JSONObject> restore = new ArrayList<>();
                    restore.add(new JSONObject().put("type", "undo").put("id", id));
                    JSONArray catLists = cat.optJSONArray("lists");
                    if (catLists != null) {
                        for (int i = 0; i < catLists.length(); i++) {
                            JSONObject l = catLists.optJSONObject(i);
                            if (l != null && ArchivedCategories.isArchivedList(l)) {
                                restore.add(new JSONObject().put("type", "list.archive").put("id", l.optString("id")));
                            }
                        }
                    }
                    if (ArchivedCategories.isArchived(cat)) {
                        restore.add(new JSONObject().put("type", "category.archive").put("id", id));
                    }
                    return () -> toasts.showUndo("“" + name + "” deleted.",
                            restore.size() == 1 ? () -> undoDelete(id) : () -> undoWithAll(restore));
                }
                case "category.archive": {
                    // Undo unarchives it, and opens it again if it was the open one.
                    JSONObject cat = findCategoryObj(id);
                    if (cat == null || ArchivedCategories.isArchived(cat)) return null;
                    String message = ArchivedCategories.archivedMessage(cat.optString("name"), ArchivedCategories.reminders(cat));
                    List<JSONObject> restore = new ArrayList<>();
                    restore.add(new JSONObject().put("type", "category.unarchive").put("id", id));
                    JSONArray catLists = cat.optJSONArray("lists");
                    if (catLists != null) {
                        for (int i = 0; i < catLists.length(); i++) {
                            JSONObject l = catLists.optJSONObject(i);
                            if (l != null && ArchivedCategories.isArchivedList(l)) {
                                restore.add(new JSONObject().put("type", "list.archive").put("id", l.optString("id")));
                            }
                        }
                    }
                    if (board != null && id.equals(board.optString("selectedId"))) {
                        restore.add(new JSONObject().put("type", "category.select").put("id", id));
                    }
                    return () -> toasts.showUndoWrapped(message, () -> undoWithAll(restore));
                }
                case "list.archive": {
                    JSONObject list = findListObj(id);
                    if (list == null || ArchivedCategories.isArchivedList(list)) return null;
                    String message = ArchivedCategories.archivedMessage(list.optString("name"), ArchivedCategories.listReminders(list));
                    JSONObject restore = new JSONObject().put("type", "list.unarchive").put("id", id);
                    return () -> toasts.showUndoWrapped(message, () -> undoWith(restore));
                }
                case "task.reminder":
                case "task.reminder-done": {
                    JSONObject task = findTaskObj(id, null);
                    JSONObject previous = task != null ? task.optJSONObject("reminder") : null;
                    if (previous == null || action.optJSONObject("reminder") != null) return null;
                    JSONObject restore = new JSONObject().put("type", "task.reminder").put("id", id).put("reminder", previous);
                    boolean movesOn = "task.reminder-done".equals(type) && previous.optJSONObject("repeat") != null;
                    return () -> toasts.showUndo(movesOn ? "Reminder done." : "Reminder removed.", () -> undoWith(restore));
                }
                case "task.images": {
                    if (action.has("add")) return null;
                    JSONObject task = findTaskObj(id, null);
                    JSONArray before = task != null ? task.optJSONArray("images") : null;
                    if (before == null) return null;
                    String removeId = action.optString("removeId", "");
                    if (!removeId.isEmpty()) {
                        JSONObject removedObj = null;
                        int at = 0;
                        for (int i = 0; i < before.length(); i++) {
                            JSONObject img = before.optJSONObject(i);
                            if (img != null && removeId.equals(img.optString("id", ""))) {
                                removedObj = img;
                                at = i;
                                break;
                            }
                        }
                        if (removedObj == null) return null;
                        JSONObject restore = new JSONObject().put("type", "task.images").put("id", id)
                                .put("add", new JSONObject(removedObj.toString())).put("index", at);
                        return () -> showImageRemoved(id, restore, onImageRestored);
                    }
                    JSONArray after = action.optJSONArray("images");
                    if (after != null && after.length() >= before.length()) return null;
                    JSONObject restore = new JSONObject().put("type", "task.images").put("id", id)
                            .put("images", new JSONArray(before.toString()));
                    return () -> showImageRemoved(id, restore, onImageRestored);
                }
                case "list.delete-completed": {
                    JSONObject list = findListObj(id);
                    JSONArray tasks = list != null ? list.optJSONArray("tasks") : null;
                    if (tasks == null) return null;
                    JSONArray items = new JSONArray();
                    for (int i = 0; i < tasks.length(); i++) {
                        JSONObject t = tasks.optJSONObject(i);
                        if (t != null && t.optBoolean("done")) {
                            items.put(new JSONObject().put("index", i).put("task", new JSONObject(t.toString())));
                        }
                    }
                    int n = items.length();
                    if (n == 0) return null;
                    JSONObject restore = new JSONObject().put("type", "list.restore-completed").put("id", id).put("items", items);
                    return () -> toasts.showUndo("Deleted " + n + " completed " + (n == 1 ? "task" : "tasks") + ".",
                            () -> undoWith(restore));
                }
                case "task.kind": {
                    JSONObject[] in = new JSONObject[1];
                    JSONObject item = findTaskObj(id, in);
                    if (item == null) return null;
                    boolean toNote = "note".equals(action.optString("kind"));
                    if (toNote == TaskOrder.isNote(item)) return null;
                    List<JSONObject> restore = kindRestore(item, in[0], toNote);
                    String name = TaskOrder.itemName(item);
                    String message = (toNote ? "Checkbox removed from “" : "Checkbox added to “") + name + "”.";
                    return () -> toasts.showUndo(message, () -> undoKind(id, restore));
                }
                default:
                    return null;
            }
        } catch (JSONException e) {
            return null;
        }
    }

    // What puts an item back as it was before it turned into the other kind: the kind itself, then what the turn
    // dropped or filled in. A task gets back its parent, its completion, its reminder and its subtasks, each after
    // the item it followed, which the turn left in place; an untitled note gets back its text, from which the turn gave it a title.
    private static List<JSONObject> kindRestore(JSONObject item, JSONObject list, boolean toNote) throws JSONException {
        String id = item.optString("id");
        List<JSONObject> restore = new ArrayList<>();
        restore.add(new JSONObject().put("type", "task.kind").put("id", id).put("kind", toNote ? "task" : "note"));
        if (!toNote) {
            if (item.optString("title", "").trim().isEmpty()) {
                restore.add(new JSONObject().put("type", "task.edit").put("id", id)
                        .put("title", "").put("details", item.optString("details", "")));
            }
            return restore;
        }
        JSONArray imgs = item.optJSONArray("images");
        if (!item.optString("title", "").trim().isEmpty()
                && item.optString("details", "").trim().isEmpty()
                && (imgs == null || imgs.length() == 0)) {
            restore.add(new JSONObject().put("type", "task.edit").put("id", id)
                    .put("title", item.optString("title", "")).put("details", ""));
        }
        JSONArray tasks = list != null ? list.optJSONArray("tasks") : null;
        String listId = list != null ? list.optString("id") : "";
        for (int i = 1; tasks != null && i < tasks.length(); i++) {
            JSONObject t = tasks.optJSONObject(i);
            JSONObject before = tasks.optJSONObject(i - 1);
            if (t == null || before == null || !id.equals(t.optString("parentId", ""))) continue;
            restore.add(new JSONObject().put("type", "task.move").put("id", t.optString("id")).put("listId", listId)
                    .put("parentId", id).put("after", before.optString("id")));
        }
        // A completed task is completed again: after its subtasks rejoin it (they stayed completed), so they go to the
        // top of Completed together, and before its reminder comes back, so a repeating one starts no new occurrence.
        if (item.optBoolean("done")) {
            restore.add(new JSONObject().put("type", "task.toggle").put("id", id));
        }
        // A subtask gets back its parent, in the place it had, once it is completed again if it was:
        // only a completed one can go back under a completed parent. The turn left the item where it was.
        String parentId = item.optString("parentId", "");
        if (!parentId.isEmpty()) {
            String after = null;
            for (int i = 1; tasks != null && i < tasks.length(); i++) {
                JSONObject t = tasks.optJSONObject(i);
                JSONObject before = tasks.optJSONObject(i - 1);
                if (t != null && before != null && id.equals(t.optString("id"))) { after = before.optString("id"); break; }
            }
            JSONObject move = new JSONObject().put("type", "task.move").put("id", id).put("listId", listId)
                    .put("parentId", parentId);
            if (after != null) move.put("after", after);
            else move.put("first", true);
            restore.add(move);
        }
        JSONObject reminder = item.optJSONObject("reminder");
        if (reminder != null) {
            restore.add(new JSONObject().put("type", "task.reminder").put("id", id)
                    .put("reminder", new JSONObject(reminder.toString())));
        }
        return restore;
    }

    private void undoWithAll(List<JSONObject> restore) {
        undoWithAll(restore, null);
    }

    // {@code then}, which may be null, runs once the last change is on the board.
    private void undoWithAll(List<JSONObject> restore, Runnable then) {
        if (restore.isEmpty()) return;
        undoWith(restore.get(0), restore.size() == 1 ? then : null);
        // In order, after the first: the core takes changes one at a time, in the order they are sent.
        for (int i = 1; i < restore.size(); i++) dispatchQuietly(restore.get(i), i == restore.size() - 1 ? then : null);
    }

    // Undo of a turn puts the item back as it was, and updates an open page of it in place (app.js undoConversion).
    private void undoKind(String id, List<JSONObject> restore) {
        Dialog page = UiStyle.openPageOf(id);
        Runnable flush = page != null ? openDialogs.get(page) : null;
        if (flush != null) flush.run();
        undoWithAll(restore, page == null ? null : () -> {
            Runnable sync = openPageKindSyncs.get(page);
            if (sync != null) sync.run();
            showToastsOverPage();
        });
    }

    @Override
    public void turnItemInto(String taskId, String kind, Dialog page, Runnable onTurned) {
        // Once the edits the screen has just saved are on the board, so the question and Undo see them.
        runIo(() -> mainHandler.post(() -> turnItemIntoNow(taskId, kind, page, onTurned)));
    }

    private void turnItemIntoNow(String taskId, String kind, Dialog page, Runnable onTurned) {
        if (page != null && (!page.isShowing() || UiStyle.isClosing(page))) return;
        JSONObject item = findTaskObj(taskId, null);
        if (item == null) return;
        boolean toNote = "note".equals(kind);
        // A task's subtasks don't stay with a note, so turning one that has some asks first
        // (app.js turnItemKind, text.js removeCheckboxBody).
        int subtasks = toNote ? subtaskCount(taskId) : 0;
        Runnable afterTurn = page == null ? null : () -> {
            if (onTurned != null) onTurned.run();
            showToastsOverPage();
        };
        // The card changes form where it is, and the other kind's page takes the place of this one, as on the web.
        // Toggling on the page without detaching subtasks is directly reversible, so skip the Undo toast.
        Runnable turn = () -> {
            try {
                JSONObject action = new JSONObject().put("type", "task.kind").put("id", taskId).put("kind", toNote ? "note" : "task");
                if (page != null && subtasks == 0) dispatchQuietly(action, afterTurn);
                else dispatch(action, null, null, afterTurn);
            } catch (JSONException ignored) {}
        };
        if (subtasks == 0) {
            turn.run();
            return;
        }
        String body = "Notes can’t have subtasks, so its " + subtasks
                + (subtasks == 1 ? " subtask will become a separate task" : " subtasks will become separate tasks")
                + " in this list. You can undo this.";
        UiStyle.showConfirmDialog(this, palette, fonts, "Turn into a note?", body, "Cancel", "Turn into note", false, turn);
    }

    private int subtaskCount(String taskId) {
        JSONObject[] in = new JSONObject[1];
        if (findTaskObj(taskId, in) == null || in[0] == null) return 0;
        JSONArray tasks = in[0].optJSONArray("tasks");
        int n = 0;
        for (int i = 0; tasks != null && i < tasks.length(); i++) {
            JSONObject t = tasks.optJSONObject(i);
            if (t != null && taskId.equals(t.optString("parentId", ""))) n++;
        }
        return n;
    }

    // The item's page or the picture viewer is usually open over the board, so the toast goes over it.
    private void showImageRemoved(String taskId, JSONObject restore, Consumer<JSONArray> onRestored) {
        showToastsOverPage();
        toasts.showUndo("Image removed.", () -> undoWith(restore, () -> {
            JSONObject task = findTaskObj(taskId, null);
            JSONArray images = task != null ? task.optJSONArray("images") : null;
            if (onRestored != null && images != null) onRestored.accept(images);
        }));
    }

    private void undoDelete(String entityId) {
        try {
            undoWith(new JSONObject().put("type", "undo").put("id", entityId));
        } catch (JSONException ignored) {}
    }

    private void undoWith(JSONObject restore) {
        undoWith(restore, null);
    }

    private void undoWith(JSONObject restore, Runnable then) {
        if (hapticsEnabled && boardOverlay != null) boardOverlay.performHapticFeedback(HapticFeedbackConstants.CONFIRM);
        Sounds.play("undo");
        String type = restore.optString("type");
        if ("undo".equals(type)) {
            dispatch(restore);
            return;
        }
        // Not "undo" itself, so the action's own sound is skipped: undo already played.
        dispatchQuietly(restore, then);
    }

    private JSONObject findCategoryObj(String id) {
        JSONArray cats = board != null ? board.optJSONArray("categories") : null;
        if (cats == null) return null;
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            if (c != null && id.equals(c.optString("id"))) return c;
        }
        return null;
    }

    private static int countTasks(JSONObject list, boolean done) {
        JSONArray tasks = list != null ? list.optJSONArray("tasks") : null;
        int n = 0;
        if (tasks != null) for (int i = 0; i < tasks.length(); i++) {
            JSONObject t = tasks.optJSONObject(i);
            if (t != null && t.optBoolean("done") == done) n++;
        }
        return n;
    }

    private JSONObject findTaskObj(String taskId, JSONObject[] listOut) {
        if (board == null || taskId == null) return null;
        JSONArray cats = board.optJSONArray("categories");
        if (cats == null) return null;
        for (int i = 0; i < cats.length(); i++) {
            JSONObject c = cats.optJSONObject(i);
            JSONArray lists = c != null ? c.optJSONArray("lists") : null;
            if (lists == null) continue;
            for (int j = 0; j < lists.length(); j++) {
                JSONObject l = lists.optJSONObject(j);
                JSONArray tasks = l != null ? l.optJSONArray("tasks") : null;
                if (tasks == null) continue;
                for (int k = 0; k < tasks.length(); k++) {
                    JSONObject t = tasks.optJSONObject(k);
                    if (t != null && taskId.equals(t.optString("id"))) {
                        if (listOut != null) listOut[0] = l;
                        return t;
                    }
                }
            }
        }
        return null;
    }

    // The sound for a change, as the web board plays it for the same action (packages/board/src/app.js).
    private void playActionSound(JSONObject action) {
        if (!Sounds.enabled()) return;
        String type = action.optString("type");
        switch (type) {
            case "task.toggle": {
                JSONObject[] listOut = new JSONObject[1];
                JSONObject task = findTaskObj(action.optString("id"), listOut);
                if (task == null) return;
                if (task.optBoolean("done")) {
                    Sounds.play("reopen");
                    return;
                }
                Sounds.play("complete");
                // A completed parent's open subtasks tick in turn, each a step up the scale.
                String id = task.optString("id");
                JSONArray tasks = listOut[0].optJSONArray("tasks");
                int open = 0;
                boolean othersOpen = false;
                for (int i = 0; tasks != null && i < tasks.length(); i++) {
                    JSONObject t = tasks.optJSONObject(i);
                    // Notes stay open: only tasks count towards clearing the list.
                    if (t == null || t.optBoolean("done") || TaskOrder.isNote(t)) continue;
                    if (isHeld(t.optString("id")) || isHeld(t.optString("parentId"))) continue;
                    if (id.equals(t.optString("parentId"))) open++;
                    else if (!id.equals(t.optString("id"))) othersOpen = true;
                }
                float step = Math.min(70f, 400f / Math.max(open, 1));
                int lastTick = 0;
                for (int i = 1; i <= open; i++) {
                    lastTick = Math.round(i * step);
                    Sounds.play("chime", lastTick);
                }
                if (!othersOpen) Sounds.play("clearedRun", lastTick + Sounds.CLEARED_PAUSE_MS);
                return;
            }
            case "task.add": Sounds.play("add"); return;
            case "task.delete": Sounds.play("delete"); return;
            case "undo": return; // undoWith plays it
            case "list.delete-completed": case "workspace.delete-completed": Sounds.play("delete"); return;
            case "task.move": Sounds.play("drop"); return;
            case "list.add": Sounds.play("listAdd"); return;
            case "list.delete": Sounds.play("listDelete"); return;
            case "list.move": {
                String toCatId = action.has("toCategoryId")
                        ? action.optString("toCategoryId", "")
                        : action.optString("categoryId", "");
                String listId = action.optString("id");
                boolean sameCategory = false;
                JSONArray cats = board != null ? board.optJSONArray("categories") : null;
                for (int i = 0; cats != null && i < cats.length() && !sameCategory; i++) {
                    JSONObject c = cats.optJSONObject(i);
                    if (c == null || !toCatId.equals(c.optString("id"))) continue;
                    JSONArray ls = c.optJSONArray("lists");
                    for (int j = 0; ls != null && j < ls.length(); j++) {
                        JSONObject l = ls.optJSONObject(j);
                        if (l != null && listId.equals(l.optString("id"))) { sameCategory = true; break; }
                    }
                }
                Sounds.play(sameCategory ? "drop" : "move");
                return;
            }
            case "category.add": Sounds.play("categoryAdd"); return;
            case "category.delete": Sounds.play("categoryDelete"); return;
            case "category.move": Sounds.play("drop"); return;
            case "task.images": {
                if (action.has("add")) { Sounds.play("image"); return; }
                if (action.has("removeId")) { Sounds.play("delete"); return; }
                JSONObject task = findTaskObj(action.optString("id"), null);
                JSONArray before = task != null ? task.optJSONArray("images") : null;
                JSONArray after = action.optJSONArray("images");
                int b = before != null ? before.length() : 0;
                int a = after != null ? after.length() : 0;
                if (a > b) Sounds.play("image");
                else if (a < b) Sounds.play("delete");
                return;
            }
            default:
        }
    }

    @Override
    public void pickImagesForEditor(boolean takePhoto, int maxCount, java.util.function.IntConsumer onPreparing,
            Consumer<List<ImageShrinker.Shrunk>> onPicked) {
        pendingEditorImageCallback = onPicked;
        pendingEditorImagePreparing = onPreparing;
        pendingEditorImageMaxCount = Math.max(1, maxCount);
        if (takePhoto) {
            File dir = new File(getCacheDir(), "photos");
            dir.mkdirs();
            pendingPhotoFile = new File(dir, UUID.randomUUID() + ".jpg");
            Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".photos", pendingPhotoFile);
            Intent i = new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, uri);
            i.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startPickerIntent(i, REQ_TAKE_PHOTO);
        } else {
            Intent i = new Intent(Intent.ACTION_GET_CONTENT)
                    .setType("image/*")
                    .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, pendingEditorImageMaxCount > 1);
            startPickerIntent(i, REQ_PICK_IMAGE);
        }
    }

    static boolean runOnPoolSafely(ExecutorService pool, Runnable task) {
        if (pool == null || task == null || pool.isShutdown()) return false;
        try {
            pool.execute(task);
            return true;
        } catch (java.util.concurrent.RejectedExecutionException ignored) {
            return false;
        }
    }

    private boolean runOnPool(ExecutorService pool, Runnable task) {
        return runOnPoolSafely(pool, task);
    }

    private void startPickerIntent(Intent intent, int requestCode) {
        try {
            startActivityForResult(intent, requestCode);
        } catch (android.content.ActivityNotFoundException e) {
            if (requestCode == REQ_PICK_IMAGE || requestCode == REQ_TAKE_PHOTO) {
                pendingEditorImageCallback = null;
                pendingEditorImagePreparing = null;
                if (pendingPhotoFile != null) {
                    pendingPhotoFile.delete();
                    pendingPhotoFile = null;
                }
            }
            if (toasts != null) toasts.showError("No app available to open this.");
        }
    }

    @Override
    public void attachStagedImages(String taskId, List<ImageShrinker.Shrunk> images, Runnable onDone) {
        if (taskId == null || taskId.isEmpty() || images == null || images.isEmpty()) {
            if (onDone != null) onDone.run();
            return;
        }
        final long sessionGen = authSessionGen;
        runOnPool(ioPool, () -> {
            JSONObject lastOk = null;
            JSONObject firstErr = null;
            for (ImageShrinker.Shrunk shrunk : images) {
                String raw = NoticasCore.nativeAttachImage(
                        storageDir, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_PUBLISHABLE_KEY,
                        taskId, shrunk.jpeg, shrunk.width, shrunk.height, System.currentTimeMillis());
                JSONObject parsed = coreResult(raw);
                if (parsed != null && parsed.optBoolean("ok")) {
                    lastOk = parsed;
                } else {
                    if (firstErr == null) firstErr = parsed;
                    if (parsed != null && parsed.optBoolean("quotaFull")) break;
                }
            }
            final JSONObject okObj = lastOk;
            final JSONObject errObj = firstErr;
            mainHandler.post(() -> {
                if (sessionGen != authSessionGen) return;
                if (okObj != null) applyCoreResponse(okObj);
                if (errObj != null) applyCoreResponse(errObj);
                if (onDone != null) onDone.run();
                if (BuildConfig.AUTHENTICATED && signedIn && okObj != null) requestSync();
            });
        });
    }

    @Override public JSONArray recoveryCopies() { return recoveryCopies; }

    @Override public JSONObject syncConflict() { return syncConflict; }

    @Override
    public void recoveryAction(JSONObject action, Consumer<JSONObject> onResult) {
        try {
            if ("recovery.add".equals(action.optString("type")) && currentCategory != null) {
                action.put("categoryId", currentCategory.optString("id"));
            }
        } catch (JSONException ignored) { }
        coreAction(action, onResult);
    }

    @Override
    public void coreAction(JSONObject action, Consumer<JSONObject> onResult) {
        final long sessionGen = authSessionGen;
        runIo(() -> {
            JSONObject parsed = coreResult(NoticasCore.nativeTransition(storageDir, action.toString(), System.currentTimeMillis()));
            final JSONObject res = parsed != null ? parsed : new JSONObject();
            mainHandler.post(() -> {
                if (sessionGen != authSessionGen) return;
                if (res.optBoolean("ok")) {
                    applyCoreResponse(res);
                    refreshNotices();
                    if ("pending".equals(res.optString("syncStatus")) && BuildConfig.AUTHENTICATED && signedIn) requestSync();
                }
                onResult.accept(res);
            });
        });
    }

    @Override
    public void requestExportBackup(String format) {
        pendingExportFormat = format;
        String mime = "application/zip";
        String day = java.time.LocalDate.now().toString();
        String name = "markdown".equals(format) ? "noticas-markdown-" + day + ".zip"
                : format.startsWith("recovery:") ? "noticas-recovery-" + day + ".zip"
                : format.equals("conflict:device") ? "noticas-device-copy-" + day + ".zip"
                : format.equals("conflict:cloud") ? "noticas-cloud-copy-" + day + ".zip"
                : "noticas-backup-" + day + ".zip";
        Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(mime)
                .putExtra(Intent.EXTRA_TITLE, name);
        startPickerIntent(i, REQ_SAVE_BACKUP);
    }

    @Override
    public void requestImportBackup() {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType("*/*");
        startPickerIntent(i, REQ_OPEN_BACKUP);
    }

    @Override
    public void requestImportGoogleTasks() {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType("*/*");
        startPickerIntent(i, REQ_OPEN_GOOGLE_TASKS);
    }

    @Override
    public void requestImportGoogleKeep() {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType("*/*");
        startPickerIntent(i, REQ_OPEN_GOOGLE_KEEP);
    }

    private static final int MAX_IMPORT_FILE_BYTES = 64 * 1024 * 1024;
    private static final int MAX_KEEP_IMPORT_FILE_BYTES = 128 * 1024 * 1024;
    private static final int MAX_KEEP_IMAGE_ENTRY_BYTES = 20 * 1024 * 1024;
    private static final long IMAGE_QUOTA_BYTES = 100L * 1024 * 1024;
    private static final int MAX_IMAGE_FILES = 2000;

    /** Reads a chosen file whole up to MAX_IMPORT_FILE_BYTES, or null when it can't be read or exceeds the cap. */
    private byte[] readChosenFile(Uri uri) {
        return readChosenFile(uri, MAX_IMPORT_FILE_BYTES);
    }

    private byte[] readChosenFile(Uri uri, int maxBytes) {
        try (InputStream in = getContentResolver().openInputStream(uri)) {
            if (in == null) return null;
            return readStreamBounded(in, maxBytes);
        } catch (IOException e) {
            return null;
        }
    }

    static byte[] readStreamBounded(InputStream in, int maxBytes) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        byte[] tmp = new byte[8192];
        int total = 0;
        int n;
        while ((n = in.read(tmp)) > 0) {
            total += n;
            if (total > maxBytes) return null;
            buf.write(tmp, 0, n);
        }
        return buf.toByteArray();
    }

    /** Saves what an import returned to the board, and syncs it. */
    private void applyImport(String raw, String confirmation, long sessionGen) {
        JSONObject obj = coreResult(raw);
        mainHandler.post(() -> {
            if (sessionGen != authSessionGen) return;
            applyCoreResponse(obj);
            if (obj != null && obj.optBoolean("ok") && confirmation != null && toasts != null) {
                toasts.showTimed(confirmation, true);
            }
            if (BuildConfig.AUTHENTICATED && signedIn) requestSync();
        });
    }

    /**
     * Restoring replaces the workspace and its undo history, so the person sees what the chosen backup holds and
     * says yes before it does (backups.js showRestore and its confirmation).
     */
    private void confirmRestore(byte[] bytes) {
        JSONObject summary = parseCoreJson(NoticasCore.nativeBackupSummary(bytes));
        mainHandler.post(() -> {
            if (summary == null || !summary.optBoolean("ok")) {
                if (summary != null) applyCoreResponse(summary);
                else if (toasts != null) toasts.showError("Could not read backup.");
                return;
            }
            List<String> parts = new ArrayList<>();
            int categories = summary.optInt("categories"), lists = summary.optInt("lists");
            parts.add(categories + (categories == 1 ? " category" : " categories"));
            parts.add(lists + (lists == 1 ? " list" : " lists"));
            parts.add(TaskOrder.countWords(summary.optInt("tasks"), summary.optInt("notes")));
            int shared = summary.optInt("shared");
            if (shared > 0) parts.add(shared + (shared == 1 ? " shared list" : " shared lists"));
            int images = summary.optInt("images");
            if (images > 0) parts.add(images + (images == 1 ? " image" : " images"));
            int missingImages = summary.optInt("missingImages");
            String target = signedIn && !accountEmail().isEmpty() ? "The workspace for " + accountEmail() : "The workspace on this device";
            String missingNote = missingImages > 0
                    ? " " + missingImages + (missingImages == 1 ? " image is" : " images are") + " missing from the backup file."
                    : "";
            String body = "This backup holds " + String.join(", ", parts) + "." + missingNote + " " + target
                    + ", including its undo history, will be replaced, and this can’t be undone.";
            UiStyle.showConfirmDialog(this, palette, fonts, "Replace your workspace?", body, "Cancel", "Restore backup", true,
                    () -> {
                        final long sessionGen = authSessionGen;
                        runIo(() -> applyImport(NoticasCore.nativeImportBackup(storageDir, bytes), "Workspace restored.", sessionGen));
                    });
        });
    }

    /**
     * Previews a Google Tasks export (.zip or Tasks.json) before importing so the person sees how many lists,
     * tasks, and completed items will be added (and whether any oldest completed tasks will be left out to fit).
     */
    private void confirmGoogleTasksImport(byte[] bytes) {
        int tzOffsetMinutes = java.util.TimeZone.getDefault().getOffset(System.currentTimeMillis()) / 60_000;
        JSONObject plan = parseCoreJson(NoticasCore.nativePlanGoogleTasks(storageDir, bytes, tzOffsetMinutes));
        mainHandler.post(() -> {
            if (plan == null || !plan.optBoolean("ok")) {
                if (plan != null) applyCoreResponse(plan);
                else if (toasts != null) toasts.showError("Could not read Google Tasks file.");
                return;
            }
            int lists = plan.optInt("lists");
            int tasks = plan.optInt("tasks");
            int completed = plan.optInt("completed");
            int leftOut = plan.optInt("leftOut");
            String summary = lists + (lists == 1 ? " list" : " lists")
                    + " · " + tasks + (tasks == 1 ? " task" : " tasks")
                    + " · " + completed + " completed";
            StringBuilder body = new StringBuilder();
            body.append(summary).append(". They will be added in a new Google Tasks category beside yours.");
            if (leftOut > 0) {
                body.append("\n\n").append(leftOut)
                        .append(leftOut == 1
                                ? " oldest completed task will be left out so everything fits."
                                : " oldest completed tasks will be left out so everything fits.");
            }
            String importedToast = "Imported " + lists + (lists == 1 ? " list (" : " lists (")
                    + tasks + (tasks == 1 ? " task)." : " tasks).");
            UiStyle.showConfirmDialog(this, palette, fonts, "Import from Google Tasks?", body.toString(),
                    "Cancel", "Import", false,
                    () -> {
                        final long sessionGen = authSessionGen;
                        runIo(() -> applyImport(
                                NoticasCore.nativeImportGoogleTasksWithTz(storageDir, bytes, tzOffsetMinutes), importedToast, sessionGen));
                    });
        });
    }

    private void confirmGoogleKeepImport(byte[] bytes) {
        JSONObject plan = parseCoreJson(NoticasCore.nativePlanGoogleKeep(storageDir, bytes));
        mainHandler.post(() -> {
            if (plan == null || !plan.optBoolean("ok")) {
                if (plan != null) applyCoreResponse(plan);
                else if (toasts != null) toasts.showError("Could not read Google Keep file.");
                return;
            }
            int lists = plan.optInt("lists");
            int notes = plan.optInt("notes");
            int tasks = plan.optInt("tasks");
            int images = plan.optInt("images");
            int leftOut = plan.optInt("leftOut");
            int skippedAttachments = plan.optInt("skippedAttachments");
            JSONArray imageEntries = plan.optJSONArray("imageEntries");
            StringBuilder summary = new StringBuilder();
            summary.append(lists).append(lists == 1 ? " list" : " lists");
            if (notes > 0) summary.append(" · ").append(notes).append(notes == 1 ? " note" : " notes");
            if (tasks > 0) summary.append(" · ").append(tasks).append(tasks == 1 ? " task" : " tasks");
            if (images > 0) summary.append(" · ").append(images).append(images == 1 ? " image" : " images");
            StringBuilder body = new StringBuilder();
            body.append(summary).append(". They will be added in a new Google Keep category beside yours.");
            if (leftOut > 0) {
                body.append("\n\n").append(leftOut)
                        .append(leftOut == 1
                                ? " oldest completed task will be left out so everything fits."
                                : " oldest completed tasks will be left out so everything fits.");
            }
            if (skippedAttachments > 0) {
                body.append("\n\n").append(skippedAttachments)
                        .append(skippedAttachments == 1
                                ? " attachment (such as audio or images past 10 per note) won’t be imported."
                                : " attachments (such as audio or images past 10 per note) won’t be imported.");
            }
            int totalItems = notes + tasks;
            String importedToast = "Imported " + lists + (lists == 1 ? " list (" : " lists (")
                    + totalItems + (totalItems == 1 ? " item)." : " items).");
            UiStyle.showConfirmDialog(this, palette, fonts, "Import from Google Keep?", body.toString(),
                    "Cancel", "Import", false,
                    () -> {
                        final long sessionGen = authSessionGen;
                        runIo(() -> {
                            int[] skipped = new int[2];
                            String storedImagesJson = storeGoogleKeepImages(bytes, imageEntries, skipped);
                            String raw = NoticasCore.nativeImportGoogleKeep(storageDir, bytes, storedImagesJson);
                            JSONObject parsed = parseCoreJson(raw);
                            JSONObject imported = parsed != null ? parsed.optJSONObject("imported") : null;
                            int actualLists = imported != null ? imported.optInt("lists", lists) : lists;
                            int actualItems = imported != null ? imported.optInt("items", totalItems) : totalItems;
                            String toast = "Imported " + actualLists + (actualLists == 1 ? " list (" : " lists (")
                                    + actualItems + (actualItems == 1 ? " item)." : " items).");
                            int dropped = skipped[0] + skipped[1];
                            if (dropped > 0) {
                                toast += " " + dropped + (dropped == 1 ? " image" : " images")
                                        + " couldn’t be imported" + (skipped[1] > 0 ? " (storage full)." : ".");
                            }
                            applyImport(raw, toast, sessionGen);
                        });
                    });
        });
    }

    /** Extracts, shrinks, and stores image attachments from a Google Keep .zip, returning `{ entryName: ImageRef }` JSON. */
    private String storeGoogleKeepImages(byte[] zipBytes, JSONArray imageEntries, int[] skippedOut) {
        if (imageEntries == null || imageEntries.length() == 0) return "{}";
        java.util.Set<String> wanted = new java.util.HashSet<>();
        for (int i = 0; i < imageEntries.length(); i++) {
            String name = imageEntries.optString(i, "");
            if (!name.isEmpty()) wanted.add(name);
        }
        if (wanted.isEmpty()) return "{}";
        long maxBytes = IMAGE_QUOTA_BYTES;
        long knownUsed = lastImageUsage();
        if (knownUsed >= 0) maxBytes = Math.max(0L, IMAGE_QUOTA_BYTES - knownUsed);
        long usedBytes = 0L;
        int storedCount = 0;
        JSONObject stored = new JSONObject();
        try (java.util.zip.ZipInputStream zis = new java.util.zip.ZipInputStream(new java.io.ByteArrayInputStream(zipBytes))) {
            java.util.zip.ZipEntry entry;
            while ((entry = zis.getNextEntry()) != null) {
                String name = entry.getName();
                if (!wanted.contains(name)) continue;
                if (storedCount >= MAX_IMAGE_FILES || usedBytes >= maxBytes) {
                    if (skippedOut != null) skippedOut[1]++;
                    continue;
                }
                byte[] raw = readStreamBounded(zis, MAX_KEEP_IMAGE_ENTRY_BYTES);
                if (raw == null || raw.length == 0) {
                    if (skippedOut != null) skippedOut[0]++;
                    continue;
                }
                try {
                    ImageShrinker.Shrunk shrunk = ImageShrinker.shrinkBytes(raw);
                    if (usedBytes + shrunk.jpeg.length > maxBytes) {
                        if (skippedOut != null) skippedOut[1]++;
                        continue;
                    }
                    JSONObject res = parseCoreJson(NoticasCore.nativeStoreImage(
                            storageDir, shrunk.jpeg, shrunk.width, shrunk.height));
                    if (res != null && res.optBoolean("ok")) {
                        JSONObject ref = res.optJSONObject("image");
                        if (ref != null) {
                            stored.put(name, ref);
                            imageRepo.putBytes(ref.optString("id"), shrunk.jpeg);
                            storedCount++;
                            usedBytes += shrunk.jpeg.length;
                        } else if (skippedOut != null) {
                            skippedOut[0]++;
                        }
                    } else if (res != null && res.optBoolean("quotaFull")) {
                        if (skippedOut != null) skippedOut[1]++;
                        usedBytes = maxBytes;
                    } else if (skippedOut != null) {
                        skippedOut[0]++;
                    }
                } catch (IOException | RuntimeException | JSONException ignored) {
                    if (skippedOut != null) skippedOut[0]++;
                    // Skip unreadable images rather than aborting the Keep import.
                }
            }
        } catch (IOException ignored) {
            // Return whatever images were stored before any stream error.
        }
        return stored.toString();
    }

    @Override
    public void requestGenerateRecoveryCode(Consumer<JSONObject> onResult) {
        final long gen = authSessionGen;
        runOnPool(netPool, () -> {
            String raw = NoticasCore.nativeGenerateRecoveryCode(
                    storageDir, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_PUBLISHABLE_KEY);
            mainHandler.post(() -> {
                if (gen != authSessionGen || !signedIn) return;
                JSONObject parsed = parseCoreJson(raw);
                onResult.accept(parsed != null ? parsed : new JSONObject());
            });
        });
    }

    public void requestSync() {
        requestSync(false);
    }

    private static final long RESUME_SYNC_COOLDOWN_MS = 2_000L;
    private static final long TRANSIENT_OFFLINE_RETRY_MS = 1_200L;
    private long lastSyncCompletedAt = 0L;
    private boolean syncDeferred;
    private boolean syncDeferredMayShowLine;
    private boolean resumeOfflineRetryUsed;
    private final Runnable resumeOfflineRetry = () -> {
        if (inView && BuildConfig.AUTHENTICATED && signedIn && hasActiveNetwork()) {
            requestSync(false);
        }
    };
    private final java.util.concurrent.atomic.AtomicBoolean maintenanceInFlight =
            new java.util.concurrent.atomic.AtomicBoolean(false);

    // The line at the top shows only for a check made as Noticas opens or comes back into view, and only when it
    // takes longer than 0.8 s (app.js showSyncCheck): edits, the 20 s checks and pulls to refresh show nothing.
    private void requestSync(boolean mayShowLine) {
        if (!BuildConfig.AUTHENTICATED || !signedIn) {
            if (boardAdapter != null) boardAdapter.stopAllRefreshIndicators();
            return;
        }
        mainHandler.removeCallbacks(editSync);
        mainHandler.removeCallbacks(resumeOfflineRetry);
        if (syncInFlightCount > 0) {
            syncDeferred = true;
            syncDeferredMayShowLine = syncDeferredMayShowLine || mayShowLine;
            return;
        }
        final long gen = authSessionGen;
        syncInFlightCount++;
        mainHandler.removeCallbacks(showSyncBarRunnable);
        if (mayShowLine) mainHandler.postDelayed(showSyncBarRunnable, 800L);
        if (!runOnPool(netPool, () -> {
            JSONObject obj = coreResult(NoticasCore.nativeSyncBoard(
                    storageDir, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_PUBLISHABLE_KEY));
            mainHandler.post(() -> {
                if (gen != authSessionGen) return;
                syncInFlightCount = Math.max(0, syncInFlightCount - 1);
                if (syncInFlightCount == 0) {
                    mainHandler.removeCallbacks(showSyncBarRunnable);
                    if (syncBar != null) syncBar.setShowing(false);
                }
                if (!signedIn) {
                    if (boardAdapter != null) boardAdapter.stopAllRefreshIndicators();
                    return;
                }
                boolean reachedCloud = false;
                String status = "";
                if (obj != null && obj.optBoolean("ok")) {
                    status = obj.optString("syncStatus", "");
                    if ("synced".equals(status) || "pending".equals(status)) {
                        lastSyncCompletedAt = android.os.SystemClock.elapsedRealtime();
                        reachedCloud = true;
                        resumeOfflineRetryUsed = false;
                    }
                }
                boolean isTransientNetworkStatus = "offline".equals(status) || "unavailable".equals(status);
                if (!inView && isTransientNetworkStatus) {
                    // A sync started while leaving the app (onStop) is often cut off by Android's background
                    // network restrictions. Don't paint an offline banner onto the stopped UI; onResume will sync.
                    if (obj != null && obj.has("hasPendingSync")) {
                        hasPendingSync = obj.optBoolean("hasPendingSync", hasPendingSync);
                    }
                } else if (inView && "offline".equals(status) && !resumeOfflineRetryUsed && hasActiveNetwork()) {
                    // Brief socket/VPN wake-up hiccup right after opening the app: retry once on a fresh socket
                    // before showing the offline notice.
                    resumeOfflineRetryUsed = true;
                    NoticasCore.nativeResetNetworkPool();
                    if (boardAdapter != null) boardAdapter.stopAllRefreshIndicators();
                    mainHandler.removeCallbacks(resumeOfflineRetry);
                    mainHandler.postDelayed(resumeOfflineRetry, TRANSIENT_OFFLINE_RETRY_MS);
                } else if (canApplySync()) {
                    heldSync = null;
                    heldSyncStamp = -1;
                    List<String> syncedIds = (board != null && obj != null && obj.optBoolean("ok")
                            && !obj.optBoolean("unchanged", false) && obj.has("board"))
                            ? diffSyncedTaskIds(board, obj.optJSONObject("board")) : Collections.emptyList();
                    applyCoreResponse(obj);
                    if (!syncedIds.isEmpty() && boardAdapter != null) {
                        boardAdapter.markSyncedChanges(syncedIds);
                    }
                } else {
                    holdSync(obj);
                }
                refreshOffersCountIfDue();
                boolean needsMaintenance = obj == null || !obj.optBoolean("unchanged", false)
                        || obj.optBoolean("needsMaintenance", true);
                if (reachedCloud && needsMaintenance && maintenanceInFlight.compareAndSet(false, true)) {
                    if (!runOnPool(netPool, () -> {
                        try {
                            NoticasCore.nativeSyncMaintenance(
                                    storageDir, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_PUBLISHABLE_KEY);
                        } finally {
                            maintenanceInFlight.set(false);
                        }
                    })) {
                        maintenanceInFlight.set(false);
                    }
                }
                if (syncDeferred && syncInFlightCount == 0) {
                    boolean show = syncDeferredMayShowLine;
                    syncDeferred = false;
                    syncDeferredMayShowLine = false;
                    requestSync(show);
                }
            });
        })) {
            syncInFlightCount = Math.max(0, syncInFlightCount - 1);
            if (syncInFlightCount == 0) {
                mainHandler.removeCallbacks(showSyncBarRunnable);
                if (syncBar != null) syncBar.setShowing(false);
            }
            if (boardAdapter != null) boardAdapter.stopAllRefreshIndicators();
        }
    }

    // What a sync brought is shown once nothing is open, being edited or moved, and the screen has been still for
    // 450 ms (app.js canApplySync and interactionSettled), so the board doesn't change under the person's finger.
    // It is saved on this device already; only showing it waits. Reminders are set at once all the same.
    private boolean touching;
    private long lastTouchAt;
    private JSONObject heldSync;
    private long heldSyncStamp = -1;

    private boolean canApplySync() {
        if (!started) return true;
        if (touching || carry != null || !hasWindowFocus()) return false;
        if (android.os.SystemClock.uptimeMillis() - lastTouchAt < 450L) return false;
        if (boardAdapter != null && boardAdapter.isListScrolling()) return false;
        if (getCurrentFocus() instanceof android.widget.EditText) return false;
        return boardRecycler == null || boardRecycler.getScrollState() == RecyclerView.SCROLL_STATE_IDLE;
    }

    private void holdSync(JSONObject obj) {
        if (obj == null) return;
        long incomingStamp = obj.optLong("stamp", -1);
        if (heldSync != null && incomingStamp >= 0 && heldSyncStamp > incomingStamp) {
            return;
        }
        heldSync = obj;
        heldSyncStamp = incomingStamp;
        mainHandler.removeCallbacks(showHeldSync);
        mainHandler.postDelayed(showHeldSync, 470L);
    }

    private final Runnable showHeldSync = new Runnable() {
        @Override public void run() {
            if (heldSync == null) return;
            if (!canApplySync()) {
                // Dialog/overlay open: onWindowFocusChanged(true) will wake us; finger down: ACTION_UP will wake us.
                if (!hasWindowFocus() || touching) return;
                long delay = (getCurrentFocus() instanceof android.widget.EditText) ? 2000L : 470L;
                mainHandler.postDelayed(this, delay);
                return;
            }
            JSONObject obj = heldSync;
            heldSync = null;
            heldSyncStamp = -1;
            applyCoreResponse(obj);
        }
    };

    /** A newer board from this device's own change replaces a held one; what else the held one says still counts. */
    private void dropHeldBoard() {
        if (heldSync == null) return;
        mainHandler.removeCallbacks(showHeldSync);
        JSONObject held = heldSync;
        heldSync = null;
        heldSyncStamp = -1;
        held.remove("board");
        if (board != null) applyCoreResponse(held);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && heldSync != null) {
            mainHandler.removeCallbacks(showHeldSync);
            mainHandler.postDelayed(showHeldSync, 470L);
        }
    }

    // A change is sent 0.7 s after it is made, so a run of quick changes goes in one sync (sync.js wake(700)).
    private final Runnable editSync = this::requestSync;

    private void syncSoon() {
        mainHandler.removeCallbacks(editSync);
        mainHandler.postDelayed(editSync, 700L);
    }

    // While in view, the network coming back sends what waited and brings in what changed elsewhere ('online').
    private android.net.ConnectivityManager.NetworkCallback networkCallback;
    private boolean networkLost;

    private boolean hasActiveNetwork() {
        android.net.ConnectivityManager cm = getSystemService(android.net.ConnectivityManager.class);
        return cm != null && cm.getActiveNetwork() != null;
    }

    private void watchNetwork(boolean on) {
        android.net.ConnectivityManager cm = getSystemService(android.net.ConnectivityManager.class);
        if (cm == null) return;
        if (!on) {
            if (networkCallback != null) {
                try {
                    cm.unregisterNetworkCallback(networkCallback);
                } catch (RuntimeException ignored) {}
                networkCallback = null;
            }
            return;
        }
        if (networkCallback != null) return;
        networkLost = cm.getActiveNetwork() == null;
        networkCallback = new android.net.ConnectivityManager.NetworkCallback() {
            @Override public void onAvailable(@NonNull android.net.Network network) {
                mainHandler.post(() -> {
                    NoticasCore.nativeResetNetworkPool();
                    boolean wasOffline = networkLost || "offline".equals(syncStatus) || "unavailable".equals(syncStatus);
                    networkLost = false;
                    if (!wasOffline) return;
                    resumeOfflineRetryUsed = false;
                    if (BuildConfig.AUTHENTICATED && signedIn && board != null) requestSync();
                });
            }

            @Override public void onLost(@NonNull android.net.Network network) {
                mainHandler.post(() -> {
                    NoticasCore.nativeResetNetworkPool();
                    android.net.ConnectivityManager c = getSystemService(android.net.ConnectivityManager.class);
                    if (c == null || c.getActiveNetwork() == null) networkLost = true;
                });
            }
        };
        try {
            cm.registerDefaultNetworkCallback(networkCallback);
        } catch (RuntimeException e) {
            networkCallback = null;
        }
    }

    private void sweepPhotoCache() {
        File dir = new File(getCacheDir(), "photos");
        File[] files = dir.listFiles();
        if (files != null) {
            String keepPath = pendingPhotoFile != null ? pendingPhotoFile.getAbsolutePath() : null;
            for (File f : files) {
                if (f != null && f.isFile() && !f.getAbsolutePath().equals(keepPath)) f.delete();
            }
        }
    }

    private void clearSignedOutState() {
        accountEmail = "";
        accountName = "";
        accountId = "";
        syncStatus = "local";
        hasPendingSync = false;
        syncError = "";
        sessionEnded = false;
        syncConflict = null;
        recoveryCopies = new JSONArray();
        syncDeferred = false;
        syncDeferredMayShowLine = false;
        Reminders.clear(getApplicationContext());
        ShareTargets.clear(getApplicationContext());
        if (uiPrefs != null) {
            uiPrefs.edit().remove("recent_searches").apply();
        }
        sweepPhotoCache();
    }

    private boolean showAccountDeletedOnAuth;

    @Override
    public void requestAccountDeleted() {
        leaveToAuthScreen(true);
    }

    @Override
    public void requestSignOut() {
        leaveToAuthScreen(false);
    }

    private void leaveToAuthScreen(boolean accountDeleted) {
        final long exitGen = ++authSessionGen;
        signedIn = false;
        syncDeferred = false;
        syncDeferredMayShowLine = false;
        syncInFlightCount = 0;
        mainHandler.removeCallbacks(editSync);
        mainHandler.removeCallbacks(periodicSync);
        mainHandler.removeCallbacks(resumeOfflineRetry);
        mainHandler.removeCallbacks(showSyncBarRunnable);
        mainHandler.removeCallbacks(showHeldSync);
        mainHandler.removeCallbacks(flushToggles);
        heldToggles.clear();
        openDialogs.clear();
        openPageKindSyncs.clear();
        welcomeDialog = null;
        UiStyle.dismissAllDialogsFor(this);
        if (syncBar != null) syncBar.setShowing(false);
        runOnPool(netPool, () -> {
            JSONObject obj = parseCoreJson(NoticasCore.nativeSignOut(
                    storageDir, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_PUBLISHABLE_KEY));
            SharedTask.forget(getApplicationContext());
            mainHandler.post(() -> {
                if (exitGen != authSessionGen) return;
                clearSignedOutState();
                offlineNoticeDismissed = false;
                board = null;
                heldSync = null;
                heldSyncStamp = -1;
                lastTopBarSignature = null;
                lastAppliedShareTargetsJson = null;
                mainHandler.removeCallbacks(showHeldSync);
                pendingOffersCount = 0;
                lastOffersCheck = 0;
                imageRepo.clearAll();
                showingRecoveryReminder = false;
                recoveryReminderChecked = false;
                importPromptEligible = false;
                if (welcomeDialog != null && welcomeDialog.isShowing()) welcomeDialog.dismiss();
                welcomeDialog = null;
                if (inviteBanner != null) inviteBanner.clear();
                showAccountDeletedOnAuth = accountDeleted;
                applyCoreResponse(obj);
            });
        });
    }

    @Override
    public void loadImageAsync(String listSharedId, JSONObject imageRef, Consumer<byte[]> onLoaded) {
        imageRepo.loadImageAsync(
                storageDir, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_PUBLISHABLE_KEY,
                listSharedId, imageRef, onLoaded);
    }

    @Override
    public JSONArray searchSync(String query) {
        try {
            String raw = NoticasCore.nativeSearch(storageDir, query);
            if (raw == null) return new JSONArray();
            JSONObject resp = new JSONObject(raw);
            return resp.optJSONArray("results");
        } catch (JSONException e) {
            return new JSONArray();
        }
    }

    @Override
    public void openSharingOffers() {
        SharingDialogs.showOffersDialog(this, this);
    }

    public void openListSharing(String listId) {
        JSONObject l = findListObj(listId);
        if (l != null) SharingDialogs.showListSharingDialog(this, l, this);
    }

    @Override
    public void openCategorySharing(JSONObject category) {
        if (category != null) SharingDialogs.showCategorySharingDialog(this, category, this);
    }

    @Override
    public void openCategoryDeletedLists(JSONObject category) {
        if (category != null) SharingDialogs.showCategoryDeletedListsDialog(this, category, this);
    }

    @Override
    public void confirmDeleteCategory(JSONObject cat, Runnable onDone) {
        if (cat == null) return;
        if (!cat.optString("sharedCategoryId").isEmpty()) {
            SharingDialogs.showSharedCategoryDeleteDialog(this, cat, this, onDone);
            return;
        }
        JSONArray ls = cat.optJSONArray("lists");
        int lists = ls != null ? ls.length() : 0;
        boolean hasShared = false;
        for (int k = 0; k < lists; k++) {
            JSONObject l = ls.optJSONObject(k);
            if (l != null && !l.optString("sharedId").isEmpty()) {
                hasShared = true;
                break;
            }
        }
        if (hasShared) {
            SharingDialogs.showCategoryDeleteSharedDialog(this, cat, this, this::dispatch, onDone);
            return;
        }
        int[] counts = new int[2];
        for (int k = 0; k < lists; k++) TaskOrder.addItemCounts(ls.optJSONObject(k), counts);
        String name = cat.optString("name", "Category");
        String id = cat.optString("id");
        UiStyle.showConfirmDialog(this, palette, fonts,
                "Delete category “" + name + "”?",
                lists == 0 ? "This will remove the category. You can undo this deletion."
                        : "This will remove the category, its " + lists + (lists == 1 ? " list" : " lists") + ", and "
                        + TaskOrder.countWords(counts[0], counts[1]) + ". You can undo this deletion.",
                "Cancel", "Delete", true, () -> {
                    try {
                        dispatch(new JSONObject().put("type", "category.delete").put("id", id));
                        if (onDone != null) onDone.run();
                    } catch (JSONException ignored) {}
                });
    }

    public void deleteListInSharedCategory(String sharedCategoryId, String sharedId) {
        try {
            runShareAction(new JSONObject()
                    .put("type", "delete_category_list")
                    .put("sharedCategoryId", sharedCategoryId)
                    .put("sharedId", sharedId), r -> {
                if (!r.optBoolean("ok")) {
                    if (toasts != null) toasts.showError(r.optString("error", "Could not delete list."));
                }
            });
        } catch (JSONException ignored) {}
    }

    // ---- SharingDialogs.Host ----

    @Override public ThemePalette palette() { return palette; }
    @Override public Typeface monoFont() { return palette.isSans() ? sansFont : monoFont; }
    @Override public String accountId() { return accountId; }
    @Override public JSONObject currentBoard() { return board; }
    @Override public void notice(String message) { if (toasts != null) toasts.showTimed(message, true); }

    private final List<Runnable> boardWatchers = new ArrayList<>();
    @Override public void watchBoard(Runnable r) { boardWatchers.add(r); }
    @Override public void unwatchBoard(Runnable r) { boardWatchers.remove(r); }

    @Override public long lastImageUsage() {
        return uiPrefs.getLong(imageUsageKey(), -1L);
    }
    @Override public void refreshImageUsage(java.util.function.LongConsumer onUsage) {
        String key = imageUsageKey();
        final long gen = authSessionGen;
        ExecutorService pool = (localMode && !signedIn) ? ioPool : netPool;
        runOnPool(pool, () -> {
            String raw = NoticasCore.nativeImageUsage(
                    storageDir, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_PUBLISHABLE_KEY);
            if (raw == null) return;
            try {
                JSONObject obj = new JSONObject(raw);
                if (!obj.optBoolean("ok")) return;
                long used = obj.optLong("used", 0L);
                mainHandler.post(() -> {
                    if (gen != authSessionGen || (!signedIn && !localMode)) return;
                    uiPrefs.edit().putLong(key, used).apply();
                    onUsage.accept(used);
                });
            } catch (JSONException ignored) {}
        });
    }

    // image-library.js usageKey: the usage this device last learned, kept for each account or local mode.
    private String imageUsageKey() {
        if (localMode && !signedIn) return "local_image_bytes";
        String email = accountEmail;
        return "image_bytes_" + (email != null ? email : "");
    }

    @Override
    public void runShareAction(JSONObject action, Consumer<JSONObject> onResult) {
        final long gen = authSessionGen;
        runOnPool(netPool, () -> {
            JSONObject parsed = coreResult(NoticasCore.nativeShareAction(
                    storageDir, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_PUBLISHABLE_KEY, action.toString()));
            final JSONObject obj = parsed != null ? parsed : new JSONObject();
            mainHandler.post(() -> {
                if (gen != authSessionGen) return;
                if (obj.optBoolean("ok") && obj.has("board")) {
                    applyCoreResponse(obj);
                }
                onResult.accept(obj);
            });
        });
    }

    // Invites and requests to take over a list are looked for at most every 5 minutes after an idle sync, and at once
    // after an answer to one (app.js checkShareInvites): they aren't urgent, and each look is several requests.
    private static final long OFFERS_CHECK_INTERVAL_MS = 300_000L;
    private long lastOffersCheck;

    private void refreshOffersCountIfDue() {
        if (System.currentTimeMillis() - lastOffersCheck < OFFERS_CHECK_INTERVAL_MS) return;
        refreshOffersCount();
    }

    @Override
    public void refreshOffersCount() {
        if (!BuildConfig.AUTHENTICATED || !signedIn) return;
        lastOffersCheck = System.currentTimeMillis();
        final long gen = authSessionGen;
        runOnPool(netPool, () -> {
            try {
                String raw = NoticasCore.nativeShareAction(
                        storageDir, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_PUBLISHABLE_KEY,
                        new JSONObject().put("type", "offers").toString());
                JSONObject obj = parseCoreJson(raw);
                if (obj == null || !obj.optBoolean("ok")) return;
                int count = (obj.optJSONArray("listOffers") != null ? obj.optJSONArray("listOffers").length() : 0)
                        + (obj.optJSONArray("categoryOffers") != null ? obj.optJSONArray("categoryOffers").length() : 0)
                        + (obj.optJSONArray("handoverOffers") != null ? obj.optJSONArray("handoverOffers").length() : 0);
                mainHandler.post(() -> {
                    if (gen != authSessionGen || !signedIn) return;
                    if (inviteBanner != null) inviteBanner.setOffers(obj);
                    checkRecoveryReminder();
                    if (count != pendingOffersCount) {
                        pendingOffersCount = count;
                        if (board != null) renderBoard();
                    }
                });
            } catch (JSONException ignored) {}
        });
    }

    @Override
    public void jumpToItem(String categoryId, String listId, String taskId, boolean isNote) {
        if (categoryId != null && !categoryId.isEmpty() && listId != null && !listId.isEmpty()) {
            JSONObject l = findListObj(listId);
            if (ArchivedCategories.isArchivedList(l)) {
                pendingOpenArchivedListId = listId;
                pendingShowListId = listId;
            }
            activeListByCategory.put(categoryId, listId);
            uiPrefs.edit().putString("active_list_" + categoryId, listId).apply();
        }
        if (categoryId != null && !categoryId.isEmpty()) {
            if (board != null && categoryId.equals(board.optString("selectedId"))) {
                renderBoard();
            } else {
                selectCategory(categoryId, false);
            }
        }
        openTaskById(taskId);
    }

    @Override
    public void confirmDeleteList(JSONObject list, JSONObject category, Runnable onDone) {
        if (list == null) return;
        String listId = list.optString("id");
        String listName = list.optString("name");
        JSONObject sh = list.optJSONObject("shared");
        String inCat = sh != null ? sh.optString("category", "") : "";
        String sid = list.optString("sharedId", "");
        if (!inCat.isEmpty() && !sid.isEmpty()) {
            String catLabel = category != null ? category.optString("name", "this category") : "this category";
            UiStyle.showConfirmDialog(
                    this, palette, fonts,
                    "Delete “" + listName + "”?",
                    "“" + listName + "” will be deleted for everyone in “" + catLabel + "”. Anyone in it can restore it from Recently deleted lists for 30 days.",
                    "Cancel", "Delete", true, () -> {
                        deleteListInSharedCategory(inCat, sid);
                        if (onDone != null) onDone.run();
                    });
            return;
        }
        Runnable remove = () -> {
            try {
                if (listId.equals(openArchivedListId)) openArchivedListId = null;
                dispatch(new JSONObject().put("type", "list.delete").put("id", listId));
                if (onDone != null) onDone.run();
            } catch (JSONException ignored) {}
        };
        int[] counts = new int[2];
        TaskOrder.addItemCounts(list, counts);
        if (counts[0] + counts[1] == 0) { remove.run(); return; }
        UiStyle.showConfirmDialog(
                this, palette, fonts,
                "Delete list “" + listName + "”?",
                "This will remove the list and " + TaskOrder.countWords(counts[0], counts[1]) + " inside it. You can undo this deletion.",
                "Cancel", "Delete", true, remove);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        final File takenPhoto = (requestCode == REQ_TAKE_PHOTO) ? pendingPhotoFile : null;
        if (requestCode == REQ_TAKE_PHOTO) pendingPhotoFile = null;
        if (resultCode != RESULT_OK) {
            if (takenPhoto != null) takenPhoto.delete();
            if (requestCode == REQ_PICK_IMAGE || requestCode == REQ_TAKE_PHOTO) {
                pendingEditorImageCallback = null;
                pendingEditorImagePreparing = null;
            }
            return;
        }
        if ((requestCode == REQ_PICK_IMAGE || requestCode == REQ_TAKE_PHOTO) && pendingEditorImageCallback != null) {
            final Consumer<List<ImageShrinker.Shrunk>> cb = pendingEditorImageCallback;
            final int limit = pendingEditorImageMaxCount;
            final java.util.function.IntConsumer preparing = pendingEditorImagePreparing;
            pendingEditorImageCallback = null;
            pendingEditorImagePreparing = null;
            final List<Uri> uris = new ArrayList<>();
            int droppedForLimit = 0;
            if (requestCode == REQ_TAKE_PHOTO && takenPhoto != null) {
                uris.add(Uri.fromFile(takenPhoto));
            } else if (data != null) {
                ClipData clip = data.getClipData();
                if (clip != null && clip.getItemCount() > 0) {
                    if (clip.getItemCount() > limit) droppedForLimit = clip.getItemCount() - limit;
                    for (int i = 0; i < clip.getItemCount() && uris.size() < limit; i++) {
                        Uri u = clip.getItemAt(i).getUri();
                        if (u != null) uris.add(u);
                    }
                } else if (data.getData() != null) {
                    uris.add(data.getData());
                }
            }
            if (uris.isEmpty()) {
                if (takenPhoto != null) takenPhoto.delete();
                return;
            }
            final int limitSkipped = droppedForLimit;
            final boolean fromCamera = requestCode == REQ_TAKE_PHOTO;
            preparing.accept(uris.size());
            runIo(() -> {
                List<ImageShrinker.Shrunk> shrunkList = new ArrayList<>();
                int decodeFailed = 0;
                try {
                    for (Uri u : uris) {
                        try {
                            shrunkList.add(ImageShrinker.shrink(getContentResolver(), u, !fromCamera));
                        } catch (IOException | RuntimeException ignored) {
                            decodeFailed++;
                        }
                    }
                } finally {
                    if (takenPhoto != null) takenPhoto.delete();
                }
                final int failedCount = decodeFailed;
                mainHandler.post(() -> {
                    cb.accept(shrunkList);
                    if (shrunkList.isEmpty()) {
                        if (toasts != null) toasts.showError("Noticas couldn’t read that file as a picture.");
                    } else if (limitSkipped > 0 && toasts != null) {
                        toasts.showTimed("A note or task can have up to 10 images.", true);
                    } else if (failedCount > 0 && toasts != null) {
                        toasts.showTimed("Some images couldn’t be read.", true);
                    }
                });
            });
        } else if (requestCode == REQ_PICK_IMAGE || requestCode == REQ_TAKE_PHOTO) {
            if (takenPhoto != null) takenPhoto.delete();
            if (toasts != null) toasts.showError("Couldn’t attach image after app reload; please try again.");
        } else if (requestCode == REQ_SAVE_BACKUP && data != null && data.getData() != null) {
            final Uri uri = data.getData();
            final String fmt = pendingExportFormat;
            runOnPool(netPool, () -> {
                byte[] bytes = NoticasCore.nativeExportBackup(
                        storageDir, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_PUBLISHABLE_KEY, fmt);
                if (bytes == null || bytes.length == 0) {
                    mainHandler.post(() -> {
                        if (toasts != null) toasts.showError("Export failed.");
                    });
                    return;
                }
                try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                    if (out == null) {
                        mainHandler.post(() -> {
                            if (toasts != null) toasts.showError("Export failed.");
                        });
                        return;
                    }
                    out.write(bytes);
                    boolean exportedBackup = !"markdown".equals(fmt) && !fmt.startsWith("recovery:") && !fmt.startsWith("conflict:");
                    if (exportedBackup) {
                        uiPrefs.edit().putLong(localMode && !signedIn ? "local_last_export_ms" : "last_export_ms", System.currentTimeMillis()).apply();
                    }
                    String toast = "markdown".equals(fmt) ? "Markdown exported." : "Backup exported.";
                    mainHandler.post(() -> {
                        if (toasts != null) toasts.showTimed(toast, false);
                        if (exportedBackup) refreshNotices();
                    });
                } catch (IOException e) {
                    mainHandler.post(() -> {
                        if (toasts != null) toasts.showError("Export failed.");
                    });
                }
            });
        } else if ((requestCode == REQ_OPEN_BACKUP || requestCode == REQ_OPEN_GOOGLE_TASKS || requestCode == REQ_OPEN_GOOGLE_KEEP)
                && data != null && data.getData() != null) {
            final Uri uri = data.getData();
            final int maxBytes = requestCode == REQ_OPEN_GOOGLE_KEEP ? MAX_KEEP_IMPORT_FILE_BYTES : MAX_IMPORT_FILE_BYTES;
            runIo(() -> {
                byte[] bytes = readChosenFile(uri, maxBytes);
                if (bytes == null) {
                    mainHandler.post(() -> {
                        if (toasts != null) toasts.showError("Import failed.");
                    });
                } else if (requestCode == REQ_OPEN_BACKUP) {
                    confirmRestore(bytes);
                } else if (requestCode == REQ_OPEN_GOOGLE_TASKS) {
                    confirmGoogleTasksImport(bytes);
                } else {
                    confirmGoogleKeepImport(bytes);
                }
            });
        }
    }
}
