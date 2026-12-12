package com.grupico.noticas;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Insets;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.core.content.FileProvider;
import androidx.core.content.res.ResourcesCompat;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Native Android Activity for Noticas — zero WebView, zero Chromium runtime overhead.
 * Directly drives platform Views + RecyclerView backed by `libnoticas_core.so` via JNI.
 */
public final class MainActivity extends Activity implements BoardAdapter.Listener, TaskDialogs.Actions {
    private static final int REQ_OPEN_BACKUP = 1;
    private static final int REQ_SAVE_BACKUP = 2;
    private static final int REQ_NOTIFICATIONS = 3;
    private static final int REQ_PICK_IMAGE = 4;
    private static final int REQ_TAKE_PHOTO = 5;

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

    private final ExecutorService ioPool = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Runnable reminderListener = this::drainReminderActions;

    private FrameLayout rootContainer;
    private LinearLayout boardShell;
    private LinearLayout headerBar;
    private LinearLayout categoryStrip;
    private TextView syncStatusView;
    private SwipeRefreshLayout refreshLayout;
    private RecyclerView boardRecycler;
    private BoardAdapter adapter;
    private Typeface monoFont;

    private String storageDir;
    private boolean signedIn;
    private String accountEmail = "";
    private String syncStatus = "local";
    private String themeMode = "auto";
    private String lightTheme = "catppuccin-latte";
    private String darkTheme = "tokyo-night";
    private ThemePalette palette = ThemePalette.byId("catppuccin-latte");
    private JSONObject board;
    private String pendingImageTaskId;
    private String pendingExportFormat = "backup";
    private File pendingPhotoFile;
    private Intent pendingIntent;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        storageDir = getFilesDir().getAbsolutePath();
        monoFont = ResourcesCompat.getFont(this, R.font.jetbrains_mono);
        if (monoFont == null) monoFont = Typeface.MONOSPACE;

        Reminders.actionsListener = reminderListener;
        rootContainer = new FrameLayout(this);
        rootContainer.setFitsSystemWindows(false);
        rootContainer.setOnApplyWindowInsetsListener((v, insets) -> {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime());
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return insets;
        });
        setContentView(rootContainer);

        pendingIntent = getIntent();
        loadLocalAndRender(true);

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
        if (board != null) handlePendingIntent();
    }

    @Override
    protected void onResume() {
        super.onResume();
        drainReminderActions();
        if (BuildConfig.AUTHENTICATED && signedIn) {
            requestSync();
        }
    }

    @Override
    protected void onDestroy() {
        if (Reminders.actionsListener == reminderListener) Reminders.actionsListener = null;
        ioPool.shutdownNow();
        super.onDestroy();
    }

    private boolean isSystemDark() {
        int mask = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return mask == Configuration.UI_MODE_NIGHT_YES;
    }

    private void loadLocalAndRender(boolean triggerSync) {
        ioPool.execute(() -> {
            String raw = NoticasCore.nativeOpenLocal(storageDir, !BuildConfig.AUTHENTICATED);
            mainHandler.post(() -> {
                applyCoreResponse(raw);
                if (triggerSync && BuildConfig.AUTHENTICATED && signedIn) {
                    requestSync();
                }
            });
        });
    }

    private void applyCoreResponse(String raw) {
        try {
            JSONObject obj = new JSONObject(raw);
            if (!obj.optBoolean("ok")) {
                Toast.makeText(this, obj.optString("error", "Operation failed"), Toast.LENGTH_LONG).show();
                if (refreshLayout != null) refreshLayout.setRefreshing(false);
                return;
            }
            JSONObject th = obj.optJSONObject("theme");
            if (th != null) {
                themeMode = th.optString("mode", themeMode);
                lightTheme = th.optString("light", lightTheme);
                darkTheme = th.optString("dark", darkTheme);
            }
            palette = ThemePalette.resolve(themeMode, lightTheme, darkTheme, isSystemDark());
            applyWindowTheme();

            signedIn = obj.optBoolean("signedIn", !BuildConfig.AUTHENTICATED);
            accountEmail = obj.optString("email", accountEmail);
            syncStatus = obj.optString("syncStatus", syncStatus);

            if (obj.has("confirmEmail") && obj.optBoolean("confirmEmail")) {
                Toast.makeText(this, obj.optString("message", "Confirm your email."), Toast.LENGTH_LONG).show();
            }

            if (BuildConfig.AUTHENTICATED && !signedIn) {
                renderAuthScreen();
                return;
            }

            if (obj.has("board")) {
                board = obj.optJSONObject("board");
            }
            JSONArray rems = obj.optJSONArray("pendingReminders");
            if (rems != null) Reminders.replace(this, rems);
            JSONArray targets = obj.optJSONArray("shareTargets");
            if (targets != null) ShareTargets.replace(this, targets);

            renderBoard();
            if (refreshLayout != null) refreshLayout.setRefreshing(false);
            handlePendingIntent();
        } catch (JSONException e) {
            Toast.makeText(this, "Invalid state response", Toast.LENGTH_SHORT).show();
        }
    }

    private void applyWindowTheme() {
        Integer overlay = THEME_OVERLAYS.get(palette.id);
        if (overlay != null) {
            getTheme().applyStyle(overlay, true);
        }
        getWindow().setStatusBarColor(palette.surface);
        getWindow().setNavigationBarColor(palette.background);
        WindowInsetsController ctrl = getWindow().getInsetsController();
        if (ctrl != null) {
            int lightFlags = palette.dark ? 0
                    : (WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
            ctrl.setSystemBarsAppearance(lightFlags,
                    WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                            | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
        }
        rootContainer.setBackgroundColor(palette.background);
    }

    private void renderAuthScreen() {
        boardShell = null;
        rootContainer.removeAllViews();
        View authView = AuthViews.build(this, palette, monoFont, new AuthViews.Listener() {
            @Override
            public void onSignIn(String email, String password) {
                ioPool.execute(() -> {
                    String raw = NoticasCore.nativeSignIn(
                            storageDir, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_PUBLISHABLE_KEY, email, password);
                    mainHandler.post(() -> applyCoreResponse(raw));
                });
            }

            @Override
            public void onSignUp(String email, String password) {
                ioPool.execute(() -> {
                    String raw = NoticasCore.nativeSignUp(
                            storageDir, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_PUBLISHABLE_KEY, email, password);
                    mainHandler.post(() -> applyCoreResponse(raw));
                });
            }

            @Override
            public void onRecover(String email, String code, String newPassword) {
                ioPool.execute(() -> {
                    String raw = NoticasCore.nativeRecoverAccount(
                            storageDir, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_PUBLISHABLE_KEY,
                            email, code, newPassword);
                    mainHandler.post(() -> applyCoreResponse(raw));
                });
            }
        });
        rootContainer.addView(authView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private void ensureBoardShell() {
        if (boardShell != null) return;
        int dp = Math.round(getResources().getDisplayMetrics().density);
        rootContainer.removeAllViews();

        boardShell = new LinearLayout(this);
        boardShell.setOrientation(LinearLayout.VERTICAL);

        // Top bar
        headerBar = new LinearLayout(this);
        headerBar.setOrientation(LinearLayout.HORIZONTAL);
        headerBar.setGravity(Gravity.CENTER_VERTICAL);
        headerBar.setPadding(14 * dp, 10 * dp, 10 * dp, 8 * dp);

        TextView title = new TextView(this);
        title.setText(BuildConfig.AUTHENTICATED ? "Noticas" : "Noticas Demo");
        title.setTypeface(monoFont, Typeface.BOLD);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        title.setTag("brand");
        headerBar.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        syncStatusView = new TextView(this);
        syncStatusView.setTypeface(monoFont);
        syncStatusView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        syncStatusView.setPadding(8 * dp, 4 * dp, 8 * dp, 4 * dp);
        syncStatusView.setOnClickListener(v -> requestSync());
        headerBar.addView(syncStatusView);

        TextView searchBtn = new TextView(this);
        searchBtn.setText("⌕");
        searchBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
        searchBtn.setPadding(10 * dp, 4 * dp, 10 * dp, 4 * dp);
        searchBtn.setTag("icon");
        searchBtn.setOnClickListener(v -> TaskDialogs.showSearch(this, this));
        headerBar.addView(searchBtn);

        TextView addListBtn = new TextView(this);
        addListBtn.setText("+ List");
        addListBtn.setTypeface(monoFont, Typeface.BOLD);
        addListBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        addListBtn.setPadding(10 * dp, 4 * dp, 10 * dp, 4 * dp);
        addListBtn.setTag("accent");
        addListBtn.setOnClickListener(v -> promptAddList());
        headerBar.addView(addListBtn);

        TextView menuBtn = new TextView(this);
        menuBtn.setText("⋮");
        menuBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
        menuBtn.setPadding(10 * dp, 4 * dp, 8 * dp, 4 * dp);
        menuBtn.setTag("icon");
        menuBtn.setOnClickListener(v -> TaskDialogs.showSettings(
                this, accountEmail, BuildConfig.AUTHENTICATED, themeMode, lightTheme, darkTheme, board, this));
        headerBar.addView(menuBtn);

        boardShell.addView(headerBar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // Category strip
        HorizontalScrollView catScroll = new HorizontalScrollView(this);
        catScroll.setHorizontalScrollBarEnabled(false);
        categoryStrip = new LinearLayout(this);
        categoryStrip.setOrientation(LinearLayout.HORIZONTAL);
        categoryStrip.setPadding(12 * dp, 6 * dp, 12 * dp, 8 * dp);
        catScroll.addView(categoryStrip);
        boardShell.addView(catScroll, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // SwipeRefreshLayout + RecyclerView (LinearLayoutManager set in Java, zero XML reflection)
        refreshLayout = new SwipeRefreshLayout(this);
        refreshLayout.setOnRefreshListener(this::requestSync);

        boardRecycler = new RecyclerView(this);
        boardRecycler.setLayoutManager(new LinearLayoutManager(this));
        adapter = new BoardAdapter(palette, monoFont, this);
        boardRecycler.setAdapter(adapter);
        adapter.createDragHelper().attachToRecyclerView(boardRecycler);

        refreshLayout.addView(boardRecycler, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        boardShell.addView(refreshLayout, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        rootContainer.addView(boardShell, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private void renderBoard() {
        ensureBoardShell();
        int dp = Math.round(getResources().getDisplayMetrics().density);

        boardShell.setBackgroundColor(palette.background);
        headerBar.setBackgroundColor(palette.surface);
        categoryStrip.setBackgroundColor(palette.surface);
        boardRecycler.setBackgroundColor(palette.background);
        refreshLayout.setColorSchemeColors(palette.accent);
        refreshLayout.setProgressBackgroundColorSchemeColor(palette.card);

        for (int i = 0; i < headerBar.getChildCount(); i++) {
            View child = headerBar.getChildAt(i);
            if (child instanceof TextView) {
                TextView tv = (TextView) child;
                Object tag = tv.getTag();
                if ("accent".equals(tag)) tv.setTextColor(palette.accentText);
                else if ("brand".equals(tag) || "icon".equals(tag)) tv.setTextColor(palette.foreground);
            }
        }
        syncStatusView.setTextColor(palette.muted);
        syncStatusView.setText(BuildConfig.AUTHENTICATED ? syncStatus : "demo");

        // Rebuild category chips
        categoryStrip.removeAllViews();
        JSONObject activeCategory = null;
        if (board != null) {
            String selId = board.optString("selectedId", "");
            JSONArray cats = board.optJSONArray("categories");
            if (cats != null) {
                for (int i = 0; i < cats.length(); i++) {
                    JSONObject cat = cats.optJSONObject(i);
                    if (cat == null) continue;
                    String cid = cat.optString("id");
                    String cname = cat.optString("name", "Category");
                    boolean selected = cid.equals(selId) || (activeCategory == null && i == 0 && selId.isEmpty());
                    if (selected) activeCategory = cat;

                    TextView chip = new TextView(this);
                    chip.setText(cname + (!cat.optString("sharedCategoryId").isEmpty() ? " *" : ""));
                    chip.setTypeface(monoFont, selected ? Typeface.BOLD : Typeface.NORMAL);
                    chip.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                    chip.setPadding(12 * dp, 6 * dp, 12 * dp, 6 * dp);
                    GradientDrawable bg = new GradientDrawable();
                    bg.setCornerRadius(16 * dp);
                    bg.setColor(selected ? palette.accent : palette.card);
                    chip.setBackground(bg);
                    chip.setTextColor(selected ? (palette.dark ? 0xFF0a0b0c : 0xFFffffff) : palette.foreground);
                    LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                    lp.rightMargin = 8 * dp;
                    chip.setOnClickListener(v -> {
                        try {
                            dispatch(new JSONObject().put("type", "category.select").put("id", cid));
                        } catch (JSONException ignored) {}
                    });
                    chip.setOnLongClickListener(v -> {
                        showCategoryMenu(cid, cname, !cat.optString("sharedCategoryId").isEmpty());
                        return true;
                    });
                    categoryStrip.addView(chip, lp);
                }
                if (activeCategory == null && cats.length() > 0) {
                    activeCategory = cats.optJSONObject(0);
                }
            }
        }
        TextView addCat = new TextView(this);
        addCat.setText("+");
        addCat.setTypeface(monoFont, Typeface.BOLD);
        addCat.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        addCat.setTextColor(palette.accentText);
        addCat.setPadding(12 * dp, 6 * dp, 12 * dp, 6 * dp);
        addCat.setOnClickListener(v -> TaskDialogs.showTextPrompt(this, "New category", "Category name", "", name -> {
            if (!name.trim().isEmpty()) {
                try {
                    dispatch(new JSONObject().put("type", "category.add").put("name", name));
                } catch (JSONException ignored) {}
            }
        }));
        categoryStrip.addView(addCat);

        adapter.setPalette(palette);
        adapter.submitCategory(activeCategory);
    }

    private void showCategoryMenu(String catId, String catName, boolean shared) {
        List<String> opts = new ArrayList<>();
        if (!shared) opts.add("Rename category");
        opts.add("Move to first");
        if (!shared) opts.add("Delete category");
        new AlertDialog.Builder(this)
                .setTitle(catName)
                .setItems(opts.toArray(new String[0]), (d, which) -> {
                    String sel = opts.get(which);
                    if (sel.startsWith("Rename")) {
                        TaskDialogs.showTextPrompt(this, "Rename category", "Name", catName, name -> {
                            try {
                                dispatch(new JSONObject().put("type", "category.rename").put("id", catId).put("name", name));
                            } catch (JSONException ignored) {}
                        });
                    } else if (sel.startsWith("Move")) {
                        try {
                            dispatch(new JSONObject().put("type", "category.move").put("id", catId).put("first", true));
                        } catch (JSONException ignored) {}
                    } else if (sel.startsWith("Delete")) {
                        try {
                            dispatch(new JSONObject().put("type", "category.delete").put("id", catId));
                        } catch (JSONException ignored) {}
                    }
                })
                .show();
    }

    private void promptAddList() {
        if (board == null) return;
        String catId = board.optString("selectedId", "");
        JSONArray cats = board.optJSONArray("categories");
        if (catId.isEmpty() && cats != null && cats.length() > 0) {
            catId = cats.optJSONObject(0).optString("id", "");
        }
        if (catId.isEmpty()) return;
        final String targetCat = catId;
        TaskDialogs.showTextPrompt(this, "New list", "List name", "", name -> {
            if (!name.trim().isEmpty()) {
                try {
                    dispatch(new JSONObject().put("type", "list.add").put("categoryId", targetCat).put("name", name));
                } catch (JSONException ignored) {}
            }
        });
    }

    private void drainReminderActions() {
        JSONArray actions = Reminders.actions(this);
        if (actions.length() == 0) return;
        ioPool.execute(() -> {
            String last = null;
            JSONArray keys = new JSONArray();
            for (int i = 0; i < actions.length(); i++) {
                JSONObject a = actions.optJSONObject(i);
                if (a == null) continue;
                String key = a.optString("key");
                String type = a.optString("type");
                String taskId = a.optString("task");
                long at = a.optLong("at", System.currentTimeMillis());
                last = NoticasCore.nativeApplyReminderAction(storageDir, type, taskId, at);
                keys.put(key);
            }
            if (keys.length() > 0) Reminders.applied(this, keys);
            if (last != null) {
                final String finalRaw = last;
                mainHandler.post(() -> {
                    applyCoreResponse(finalRaw);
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
                onQuickAdd(listId, false);
            }
            return;
        }
        if (Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            String shortcutId = intent.getStringExtra(Intent.EXTRA_SHORTCUT_ID);
            String targetListId = ShareTargets.listId(shortcutId);
            if (targetListId != null) ShareTargets.reportUsed(this, targetListId);
            String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
            String text = intent.getStringExtra(Intent.EXTRA_TEXT);
            ioPool.execute(() -> {
                String raw = NoticasCore.nativeIngestShare(
                        storageDir,
                        targetListId != null ? targetListId : "",
                        subject != null ? subject : "",
                        text != null ? text : "",
                        "[]",
                        System.currentTimeMillis());
                mainHandler.post(() -> {
                    applyCoreResponse(raw);
                    Toast.makeText(this, "Saved to Noticas", Toast.LENGTH_SHORT).show();
                    if (BuildConfig.AUTHENTICATED && signedIn) requestSync();
                });
            });
        }
    }

    private void openTaskById(String taskId) {
        if (board == null) return;
        JSONArray cats = board.optJSONArray("categories");
        if (cats == null) return;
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
                        TaskDialogs.showItemEditor(this, l, t, "notes".equals(l.optString("kind")), this);
                        return;
                    }
                }
            }
        }
    }

    // ---- BoardAdapter.Listener ----

    @Override
    public void onListMenu(String listId, String listName, boolean isNotes, boolean isShared) {
        TaskDialogs.showListMenu(this, listId, listName, isNotes, isShared, this);
    }

    @Override
    public void onQuickAdd(String listId, boolean isNotes) {
        TaskDialogs.showQuickAdd(this, listId, isNotes, this);
    }

    @Override
    public void onToggleTask(String taskId) {
        try {
            dispatch(new JSONObject().put("type", "task.toggle").put("id", taskId));
        } catch (JSONException ignored) {}
    }

    @Override
    public void onOpenItem(String listId, String taskId, boolean isNotes) {
        openTaskById(taskId);
    }

    @Override
    public void onReorderTask(String taskId, String targetListId, String afterTaskId, boolean first) {
        try {
            JSONObject act = new JSONObject()
                    .put("type", "task.move")
                    .put("id", taskId)
                    .put("listId", targetListId);
            if (first) act.put("first", true);
            else if (afterTaskId != null) act.put("after", afterTaskId);
            dispatch(act);
        } catch (JSONException ignored) {}
    }

    // ---- TaskDialogs.Actions ----

    @Override
    public void dispatch(JSONObject action) {
        ioPool.execute(() -> {
            String raw = NoticasCore.nativeTransition(storageDir, action.toString(), System.currentTimeMillis());
            mainHandler.post(() -> {
                applyCoreResponse(raw);
                if (BuildConfig.AUTHENTICATED && signedIn && !"theme".equals(action.optString("type"))) {
                    requestSync();
                }
            });
        });
    }

    @Override
    public void requestPickImage(String taskId) {
        pendingImageTaskId = taskId;
        Intent i = new Intent(Intent.ACTION_GET_CONTENT).setType("image/*");
        startActivityForResult(i, REQ_PICK_IMAGE);
    }

    @Override
    public void requestTakePhoto(String taskId) {
        pendingImageTaskId = taskId;
        File dir = new File(getCacheDir(), "photos");
        dir.mkdirs();
        pendingPhotoFile = new File(dir, UUID.randomUUID() + ".jpg");
        Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".photos", pendingPhotoFile);
        Intent i = new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, uri);
        i.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        startActivityForResult(i, REQ_TAKE_PHOTO);
    }

    @Override
    public void requestExportBackup(String format) {
        pendingExportFormat = format;
        String mime = "markdown".equals(format) ? "text/markdown" : "application/zip";
        String name = "markdown".equals(format) ? "noticas-notes.md" : "noticas-backup.zip";
        Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(mime)
                .putExtra(Intent.EXTRA_TITLE, name);
        startActivityForResult(i, REQ_SAVE_BACKUP);
    }

    @Override
    public void requestImportBackup() {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType("*/*");
        startActivityForResult(i, REQ_OPEN_BACKUP);
    }

    @Override
    public void requestGenerateRecoveryCode() {
        ioPool.execute(() -> {
            String raw = NoticasCore.nativeGenerateRecoveryCode(
                    storageDir, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_PUBLISHABLE_KEY);
            mainHandler.post(() -> {
                try {
                    JSONObject obj = new JSONObject(raw);
                    if (obj.optBoolean("ok")) {
                        new AlertDialog.Builder(this)
                                .setTitle("Recovery code")
                                .setMessage("Store this code safely:\n\n" + obj.optString("code"))
                                .setPositiveButton("OK", null)
                                .show();
                    } else {
                        Toast.makeText(this, obj.optString("error", "Failed"), Toast.LENGTH_LONG).show();
                    }
                } catch (JSONException ignored) {}
            });
        });
    }

    @Override
    public void requestSync() {
        if (!BuildConfig.AUTHENTICATED || !signedIn) {
            if (refreshLayout != null) refreshLayout.setRefreshing(false);
            return;
        }
        ioPool.execute(() -> {
            String raw = NoticasCore.nativeSync(
                    storageDir, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_PUBLISHABLE_KEY);
            mainHandler.post(() -> applyCoreResponse(raw));
        });
    }

    @Override
    public void requestSignOut() {
        ioPool.execute(() -> {
            String raw = NoticasCore.nativeSignOut(
                    storageDir, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_PUBLISHABLE_KEY);
            mainHandler.post(() -> {
                board = null;
                applyCoreResponse(raw);
            });
        });
    }

    @Override
    public byte[] loadImageSync(String listSharedId, JSONObject imageRef) {
        return NoticasCore.nativeLoadImage(
                storageDir, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_PUBLISHABLE_KEY,
                listSharedId, imageRef.toString());
    }

    @Override
    public JSONArray searchSync(String query) {
        try {
            JSONObject resp = new JSONObject(NoticasCore.nativeSearch(storageDir, query));
            return resp.optJSONArray("results");
        } catch (JSONException e) {
            return new JSONArray();
        }
    }

    @Override
    public JSONObject shareActionSync(JSONObject action) {
        try {
            return new JSONObject(NoticasCore.nativeShareAction(
                    storageDir, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_PUBLISHABLE_KEY, action.toString()));
        } catch (JSONException e) {
            return new JSONObject();
        }
    }

    @Override
    public void jumpToItem(String categoryId, String listId, String taskId, boolean isNote) {
        try {
            dispatch(new JSONObject().put("type", "category.select").put("id", categoryId));
        } catch (JSONException ignored) {}
        openTaskById(taskId);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (resultCode != RESULT_OK) return;
        if ((requestCode == REQ_PICK_IMAGE || requestCode == REQ_TAKE_PHOTO) && pendingImageTaskId != null) {
            final String taskId = pendingImageTaskId;
            final Uri uri = requestCode == REQ_TAKE_PHOTO && pendingPhotoFile != null
                    ? Uri.fromFile(pendingPhotoFile)
                    : (data != null ? data.getData() : null);
            if (uri == null) return;
            ioPool.execute(() -> {
                try {
                    ImageShrinker.Shrunk shrunk = ImageShrinker.shrink(getContentResolver(), uri);
                    String raw = NoticasCore.nativeAttachImage(
                            storageDir, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_PUBLISHABLE_KEY,
                            taskId, shrunk.jpeg, shrunk.width, shrunk.height, System.currentTimeMillis());
                    mainHandler.post(() -> applyCoreResponse(raw));
                } catch (IOException e) {
                    mainHandler.post(() -> Toast.makeText(this, "Could not attach image", Toast.LENGTH_SHORT).show());
                }
            });
        } else if (requestCode == REQ_SAVE_BACKUP && data != null && data.getData() != null) {
            final Uri uri = data.getData();
            final String fmt = pendingExportFormat;
            ioPool.execute(() -> {
                byte[] bytes = NoticasCore.nativeExportBackup(
                        storageDir, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_PUBLISHABLE_KEY, fmt);
                try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                    if (out != null && bytes != null) out.write(bytes);
                    mainHandler.post(() -> Toast.makeText(this, "Backup exported", Toast.LENGTH_SHORT).show());
                } catch (IOException e) {
                    mainHandler.post(() -> Toast.makeText(this, "Export failed", Toast.LENGTH_SHORT).show());
                }
            });
        } else if (requestCode == REQ_OPEN_BACKUP && data != null && data.getData() != null) {
            final Uri uri = data.getData();
            ioPool.execute(() -> {
                try (InputStream in = getContentResolver().openInputStream(uri)) {
                    if (in == null) return;
                    ByteArrayOutputStream buf = new ByteArrayOutputStream();
                    byte[] tmp = new byte[8192];
                    int n;
                    while ((n = in.read(tmp)) > 0) buf.write(tmp, 0, n);
                    String raw = NoticasCore.nativeImportBackup(storageDir, buf.toByteArray());
                    mainHandler.post(() -> {
                        applyCoreResponse(raw);
                        if (BuildConfig.AUTHENTICATED && signedIn) requestSync();
                    });
                } catch (IOException e) {
                    mainHandler.post(() -> Toast.makeText(this, "Import failed", Toast.LENGTH_SHORT).show());
                }
            });
        }
    }
}
