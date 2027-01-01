package com.grupico.noticas;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Shader;
import android.graphics.drawable.GradientDrawable;
import android.text.TextUtils;
import android.text.format.DateFormat;
import android.util.LruCache;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.core.graphics.ColorUtils;
import androidx.recyclerview.widget.DiffUtil;
import androidx.recyclerview.widget.ItemTouchHelper;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Consumer;

/**
 * Horizontal list pager (Phone Mode, paired with PagerSnapHelper) and side-by-side multi-column board
 * (Tablet Mode) matching `packages/board/src/view.js` & `styles.css`:
 * - Each list page owns its own SwipeRefreshLayout + vertical RecyclerView (SingleListAdapter) with DiffUtil
 *   and vertical ItemTouchHelper drag-to-reorder.
 * - A list's open items show in its order: consecutive tasks share one contiguous sharp 0dp `--surface` card, and
 *   every note is a sharp 0dp `--surface` card of its own, so a note always has an 8dp `--paper` gap after it.
 * - Completed tasks sit in a separate sharp `--surface` card at the bottom with a rotating triangle chevron and no
 *   text strikethrough.
 */
final class BoardAdapter extends RecyclerView.Adapter<BoardAdapter.PageHolder> {
    interface Listener {
        void onListMenu(View anchor, String listId, String listName, boolean isShared);
        void onListShare(String listId);
        /** The list's Add button; its sheet says whether it adds a task or a note. */
        void onQuickAdd(String listId);
        /** A box was ticked or unticked; its motion has started, and the last subtask ticks `lastTickMs` from now. */
        void onToggleTask(String taskId, boolean completing, long lastTickMs);
        void onOpenItem(String listId, String taskId, boolean note);
        /** The reminder chip on a task opens the reminder picker (reminderChipHTML's task.reminder). */
        void onReminderChip(String taskId);
        /** parentId: the task it becomes a subtask of, "" for the top level, null to leave as is (notes). */
        void onReorderTask(String taskId, String targetListId, String afterTaskId, boolean first, String parentId);
        /** The other list whose tab is under the finger while a card is dragged, or null; lights its tab. */
        default String dragOverListTab(float rawX, float rawY, String fromListId) { return null; }
        /** A card let go over another list's tab goes to the top of that list. */
        default void onDropOnListTab(String taskId, String targetListId) {}
        /** A task let go in its list's Completed section is completed there. */
        default void onDropInCompleted(String taskId) {}
        /** A completed task let go above Completed is reopened, after afterTaskId (or first) under parentId. */
        default void onReopenByDrag(String taskId, String listId, String afterTaskId, String parentId) {}
        void onRefreshSync();
        /** User scrolled a list vertically far enough to recenter the tab strip on the active list. */
        default void onListVerticalScroll() {}
        void loadImageAsync(String listSharedId, JSONObject imageRef, Consumer<byte[]> onLoaded);
    }

    private static final Object PAYLOAD_LIST_UPDATE = new Object();
    private final Listener listener;
    private UiStyle.Fonts fonts;
    private ThemePalette palette;
    private boolean hapticsEnabled = true;
    private boolean tabletMode = false;
    private boolean hasBottomBar = false;
    private boolean wideColumns = false;
    private boolean use24Hour = false;
    private boolean workspaceHasAnyTasks = true;
    private final List<JSONObject> lists = new ArrayList<>();
    private final Set<String> expandedCompleted = new HashSet<>();
    // How many completed tasks an open Completed section draws, beyond the first batch (view.js COMPLETED_BATCH).
    private final java.util.Map<String, Integer> completedShown = new java.util.HashMap<>();
    private static final int COMPLETED_BATCH = 100;
    private final Set<SwipeRefreshLayout> activeRefreshers = new HashSet<>();
    private final Set<RecyclerView> activeListRecyclers = new HashSet<>();
    private final Set<PageHolder> activePages = new HashSet<>();
    private final RecyclerView.RecycledViewPool sharedRowPool = new RecyclerView.RecycledViewPool();
    private final android.os.Handler mainHandler = new android.os.Handler(android.os.Looper.getMainLooper());

    void clearImageCache() {
        ImageRepository.clearBitmaps();
    }

    BoardAdapter(ThemePalette palette, UiStyle.Fonts fonts, Listener listener) {
        this.palette = palette;
        this.fonts = fonts;
        this.listener = listener;
        sharedRowPool.setMaxRecycledViews(ITEM_TASK, 36);
        sharedRowPool.setMaxRecycledViews(ITEM_NOTE, 16);
    }

    void setHasBottomBar(boolean hasBottomBar) {
        if (this.hasBottomBar == hasBottomBar) return;
        this.hasBottomBar = hasBottomBar;
        boolean fade = tabletMode || !hasBottomBar;
        for (RecyclerView rv : activeListRecyclers) {
            rv.setVerticalFadingEdgeEnabled(fade);
            rv.invalidateItemDecorations();
        }
    }

    void setHapticsEnabled(boolean haptics) {
        this.hapticsEnabled = haptics;
    }

    /** The IDs of a card's pictures, in order. */
    private static String imageIds(JSONArray images) {
        if (images == null) return "";
        StringBuilder ids = new StringBuilder();
        for (int i = 0; i < images.length(); i++) {
            JSONObject ref = images.optJSONObject(i);
            ids.append(ref != null ? ref.optString("id") : "").append(',');
        }
        return ids.toString();
    }

    private static boolean jsonEquals(Object a, Object b) {
        if (a == b) return true;
        if (a == null || b == null) return false;
        if (a instanceof JSONObject && b instanceof JSONObject) {
            JSONObject ja = (JSONObject) a;
            JSONObject jb = (JSONObject) b;
            if (ja.length() != jb.length()) return false;
            java.util.Iterator<String> keys = ja.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                if (!jb.has(k) || !jsonEquals(ja.opt(k), jb.opt(k))) return false;
            }
            return true;
        }
        if (a instanceof JSONArray && b instanceof JSONArray) {
            JSONArray aa = (JSONArray) a;
            JSONArray ab = (JSONArray) b;
            if (aa.length() != ab.length()) return false;
            for (int i = 0; i < aa.length(); i++) {
                if (!jsonEquals(aa.opt(i), ab.opt(i))) return false;
            }
            return true;
        }
        if (a instanceof Number && b instanceof Number) {
            Number na = (Number) a;
            Number nb = (Number) b;
            return na.longValue() == nb.longValue() && Double.compare(na.doubleValue(), nb.doubleValue()) == 0;
        }
        return a.equals(b);
    }

    void update(
            JSONArray categoryLists, boolean tabletMode, boolean wideColumns, boolean use24Hour,
            boolean workspaceHasAnyTasks, ThemePalette palette, UiStyle.Fonts fonts, boolean haptics) {
        boolean displayConfigChanged = this.tabletMode != tabletMode
                || this.wideColumns != wideColumns
                || this.use24Hour != use24Hour
                || this.workspaceHasAnyTasks != workspaceHasAnyTasks
                || this.palette != palette
                || this.fonts != fonts
                || this.hapticsEnabled != haptics;
        this.tabletMode = tabletMode;
        this.wideColumns = wideColumns;
        this.use24Hour = use24Hour;
        this.workspaceHasAnyTasks = workspaceHasAnyTasks;
        this.palette = palette;
        this.fonts = fonts;
        this.hapticsEnabled = haptics;

        List<JSONObject> oldLists = new ArrayList<>(lists);
        List<JSONObject> nextLists = new ArrayList<>();
        if (categoryLists != null) {
            for (int i = 0; i < categoryLists.length(); i++) {
                JSONObject l = categoryLists.optJSONObject(i);
                if (l != null) nextLists.add(l);
            }
        }
        DiffUtil.DiffResult diff = DiffUtil.calculateDiff(new DiffUtil.Callback() {
            @Override public int getOldListSize() { return oldLists.size(); }
            @Override public int getNewListSize() { return nextLists.size(); }
            @Override public boolean areItemsTheSame(int o, int n) {
                return oldLists.get(o).optString("id").equals(nextLists.get(n).optString("id"));
            }
            @Override public boolean areContentsTheSame(int o, int n) {
                return !displayConfigChanged && jsonEquals(oldLists.get(o), nextLists.get(n));
            }
            @Override public Object getChangePayload(int o, int n) {
                return PAYLOAD_LIST_UPDATE;
            }
        });
        lists.clear();
        lists.addAll(nextLists);
        diff.dispatchUpdatesTo(this);
    }

    void stopAllRefreshIndicators() {
        for (SwipeRefreshLayout srl : activeRefreshers) {
            srl.setRefreshing(false);
        }
    }

    boolean isListScrolling() {
        for (RecyclerView rv : activeListRecyclers) {
            if (rv.isAttachedToWindow() && rv.getScrollState() != RecyclerView.SCROLL_STATE_IDLE) {
                return true;
            }
        }
        return false;
    }

    JSONObject getListAt(int position) {
        if (position < 0 || position >= lists.size()) return null;
        return lists.get(position);
    }

    @Override
    public int getItemCount() {
        return lists.size();
    }

    @NonNull
    @Override
    public PageHolder onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
        Context ctx = parent.getContext();
        LinearLayout page = new LinearLayout(ctx);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setLayoutParams(new RecyclerView.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // Tablet-only list header (.list-head)
        LinearLayout tabletHead = new LinearLayout(ctx);
        tabletHead.setOrientation(LinearLayout.VERTICAL);
        tabletHead.setVisibility(View.GONE);
        page.addView(tabletHead, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        SwipeRefreshLayout srl = new SwipeRefreshLayout(ctx);
        srl.setOnRefreshListener(listener::onRefreshSync);

        RecyclerView rv = new RecyclerView(ctx) {
            @Override protected float getTopFadingEdgeStrength() { return 0f; }
            @Override protected boolean isPaddingOffsetRequired() { return true; }
            @Override protected int getBottomPaddingOffset() { return getPaddingBottom(); }
        };
        rv.setVerticalFadingEdgeEnabled(tabletMode || !hasBottomBar);
        rv.setFadingEdgeLength(UiStyle.dp(ctx, 32));
        rv.setLayoutManager(new LinearLayoutManager(ctx));
        rv.setRecycledViewPool(sharedRowPool);
        rv.setClipToPadding(false);
        rv.setOverScrollMode(View.OVER_SCROLL_IF_CONTENT_SCROLLS);
        SingleListAdapter listAdapter = new SingleListAdapter();
        rv.setAdapter(listAdapter);
        // Completed rows collapse in place while rows below glide upwards together over 260ms with EASE_MOVE
        // (matching web's animateTaskRows), while drag-and-drop moves stay at 160ms.
        TaskListItemAnimator rowAnimator = new TaskListItemAnimator();
        rv.setItemAnimator(rowAnimator);
        // While a task is carried, its card's surface stays under the rows making way for the slot.
        rv.addItemDecoration(new RecyclerView.ItemDecoration() {
            @Override
            public void onDraw(@NonNull Canvas c, @NonNull RecyclerView view, @NonNull RecyclerView.State state) {
                listAdapter.fillCarryCards(c, view);
            }
        });
        rv.addItemDecoration(new HeaderEdgeDecoration(ctx));
        FadingScrollbarDecoration scrollbar = new FadingScrollbarDecoration(ctx);
        rv.addItemDecoration(scrollbar);
        rv.addOnScrollListener(scrollbar.scrollListener);
        final int recenterThreshold = UiStyle.dp(ctx, 12);
        rv.addOnScrollListener(new RecyclerView.OnScrollListener() {
            private int draggedDistance;
            private boolean notified;

            @Override
            public void onScrollStateChanged(@NonNull RecyclerView recyclerView, int newState) {
                if (newState == RecyclerView.SCROLL_STATE_DRAGGING) {
                    draggedDistance = 0;
                    notified = false;
                }
            }

            @Override
            public void onScrolled(@NonNull RecyclerView recyclerView, int dx, int dy) {
                if (notified || dy == 0 || recyclerView.getScrollState() != RecyclerView.SCROLL_STATE_DRAGGING) return;
                draggedDistance += Math.abs(dy);
                if (draggedDistance >= recenterThreshold) {
                    notified = true;
                    listener.onListVerticalScroll();
                }
            }
        });
        activeListRecyclers.add(rv);
        liveLists.add(listAdapter);
        ItemTouchHelper dragHelper = listAdapter.createDragHelper();
        dragHelper.attachToRecyclerView(rv);
        // drag-input.js: a touch held still for 350ms picks the card up, whatever the phone's long-press delay.
        final int slop = android.view.ViewConfiguration.get(ctx).getScaledTouchSlop();
        rv.addOnItemTouchListener(new RecyclerView.SimpleOnItemTouchListener() {
            private float downX, downY;
            private Runnable hold;

            private void cancelHold() {
                if (hold != null) rv.removeCallbacks(hold);
                hold = null;
            }

            @Override
            public boolean onInterceptTouchEvent(@NonNull RecyclerView view, @NonNull android.view.MotionEvent e) {
                switch (e.getActionMasked()) {
                    case android.view.MotionEvent.ACTION_DOWN: {
                        cancelHold();
                        downX = e.getX();
                        downY = e.getY();
                        View child = view.findChildViewUnder(e.getX(), e.getY());
                        RecyclerView.ViewHolder vh = child != null ? view.getChildViewHolder(child) : null;
                        if (vh == null || !listAdapter.isDraggable(vh.getAdapterPosition())) break;
                        listAdapter.touchOffX = e.getX() - child.getLeft();
                        listAdapter.touchOffY = e.getY() - child.getTop();
                        hold = () -> {
                            hold = null;
                            if (vh.getAdapterPosition() != RecyclerView.NO_POSITION) dragHelper.startDrag(vh);
                        };
                        view.postDelayed(hold, 350);
                        break;
                    }
                    case android.view.MotionEvent.ACTION_MOVE:
                        if (Math.abs(e.getX() - downX) > slop || Math.abs(e.getY() - downY) > slop) cancelHold();
                        break;
                    case android.view.MotionEvent.ACTION_UP:
                    case android.view.MotionEvent.ACTION_CANCEL:
                    case android.view.MotionEvent.ACTION_POINTER_DOWN:
                        cancelHold();
                        break;
                }
                return false;
            }
        });

        srl.addView(rv, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        page.addView(srl, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        activeRefreshers.add(srl);
        PageHolder holder = new PageHolder(page, tabletHead, srl, rv, listAdapter);
        activePages.add(holder);
        return holder;
    }

    boolean smoothScrollListToTop(String listId) {
        if (listId == null) return false;
        for (PageHolder h : activePages) {
            if (listId.equals(h.boundListId) && h.rv != null) {
                if (h.rv.computeVerticalScrollOffset() > 0) {
                    h.rv.smoothScrollToPosition(0);
                    return true;
                }
                return false;
            }
        }
        return false;
    }

    @Override
    public void onBindViewHolder(@NonNull PageHolder h, int position, @NonNull List<Object> payloads) {
        if (payloads.isEmpty()) {
            onBindViewHolder(h, position);
            return;
        }
        bindPage(h, position, true);
    }

    @Override
    public void onBindViewHolder(@NonNull PageHolder h, int position) {
        bindPage(h, position, false);
    }

    private void bindPage(@NonNull PageHolder h, int position, boolean inPlacePayload) {
        Context ctx = h.page.getContext();
        JSONObject list = lists.get(position);
        String listId = list.optString("id");
        String listName = list.optString("name", "List");
        boolean isShared = !optNonEmpty(list, "sharedId").isEmpty();

        ViewGroup.LayoutParams lp = h.page.getLayoutParams();
        int targetWidth = tabletMode ? UiStyle.dp(ctx, wideColumns ? 438 : 334) : ViewGroup.LayoutParams.MATCH_PARENT;
        if (lp.width != targetWidth) {
            lp.width = targetWidth;
            h.page.setLayoutParams(lp);
        }
        if (tabletMode) {
            h.page.setPadding(UiStyle.dp(ctx, 9), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 9), 0);
        } else {
            h.page.setPadding(0, 0, 0, 0);
        }
        h.page.setBackgroundColor(palette.page);

        h.srl.setColorSchemeColors(palette.accent);
        h.srl.setProgressBackgroundColorSchemeColor(palette.surface);

        if (tabletMode) {
            h.tabletHead.setVisibility(View.VISIBLE);
            JSONObject sharedObj = list.optJSONObject("shared");
            boolean inSharedCategory = sharedObj != null && !optNonEmpty(sharedObj, "category").isEmpty();
            boolean unavailable = !optNonEmpty(list, "unavailable").isEmpty();
            bindTabletHeader(ctx, h.tabletHead, listId, listName, isShared, inSharedCategory, unavailable);
            UiStyle.applyExactText(h.tabletHead);
            // The gap between Add and the first card, which HeaderEdgeDecoration keeps as the list scrolls.
            h.rv.setPadding(0, UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 64));
        } else {
            h.tabletHead.setVisibility(View.GONE);
            if (h.tabletHead.getChildCount() > 0) h.tabletHead.removeAllViews();
            // 16dp top padding below list-tabs hairline, 12dp board gutter, 104dp bottom clearance above the add
            // button (24dp + 56dp, then 24dp)
            h.rv.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 104));
        }
        h.rv.setVerticalFadingEdgeEnabled(tabletMode || !hasBottomBar);

        if (h.boundListId != null && !h.boundListId.equals(listId) && pagesByList.get(h.boundListId) == h.listAdapter) {
            pagesByList.remove(h.boundListId);
        }
        h.boundListId = listId;
        h.listAdapter.recycler = h.rv;
        pagesByList.put(listId, h.listAdapter);
        h.listAdapter.bindList(list, use24Hour);
    }

    @Override
    public void onViewRecycled(@NonNull PageHolder h) {
        super.onViewRecycled(h);
        if (h.boundListId != null && pagesByList.get(h.boundListId) == h.listAdapter) {
            pagesByList.remove(h.boundListId);
        }
        h.boundListId = null;
    }

    private final java.util.Map<String, SingleListAdapter> pagesByList = new java.util.HashMap<>();

    /** Tasks that just landed from the new-task sheet, highlighted when their rows next show (markAddedTasks). */
    private final java.util.Set<String> addedTasks = new java.util.HashSet<>();
    // When each one's highlight started, so a row drawn again mid-highlight (a redraw, a sync) carries it on.
    private final java.util.Map<String, Long> addedAt = new java.util.HashMap<>();
    private static final long ADDED_GLOW_MS = 1400;

    void markAdded(java.util.Collection<String> ids) {
        if (ids.isEmpty()) return;
        addedTasks.addAll(ids);
        for (SingleListAdapter page : pagesByList.values()) page.playAddedIfShown();
        // A row that never shows soon after isn't new any more.
        mainHandler.postDelayed(() -> addedTasks.removeAll(ids), 1500);
    }

    /** Tasks and notes added or edited by another device, highlighted as sync-motion.js does (.sync-change-cue). */
    private final java.util.Set<String> syncedTasks = new java.util.HashSet<>();
    private static final int SYNC_CUE_LIMIT = 24;
    private static final long SYNC_CUE_HOLD_MS = 1400;
    private static final long SYNC_CUE_FADE_MS = 700;

    void markSyncedChanges(java.util.Collection<String> ids) {
        if (ids == null || ids.isEmpty()) return;
        int added = 0;
        java.util.List<String> accepted = new ArrayList<>();
        for (String id : ids) {
            if (added >= SYNC_CUE_LIMIT) break;
            if (id != null && !id.isEmpty() && !addedTasks.contains(id) && syncedTasks.add(id)) {
                accepted.add(id);
                added++;
            }
        }
        if (accepted.isEmpty()) return;
        for (SingleListAdapter page : pagesByList.values()) page.playSyncedIfShown();
        mainHandler.postDelayed(() -> syncedTasks.removeAll(accepted), 1500);
    }

    /** Scrolls a list to the newly added task (at the top for manual lists, or its sorted spot) so it is in view. */
    void scrollToAddedTask(String listId, String taskId) {
        SingleListAdapter page = pagesByList.get(listId);
        if (page == null || page.recycler == null || page.currentList == null
                || !listId.equals(page.currentList.optString("id"))) return;
        page.pendingScrollTaskId = taskId;
        RecyclerView rv = page.recycler;
        rv.post(() -> page.scrollToTaskIfPresent(taskId));
    }

    /** The cleared list's celebration, on its open tasks' card while the last row waits to move. */
    void celebrateCleared(String listId) {
        SingleListAdapter page = pagesByList.get(listId);
        if (page != null && page.currentList != null && listId.equals(page.currentList.optString("id"))) page.celebrate();
    }

    private void bindTabletHeader(
            Context ctx, LinearLayout head, String listId, String listName,
            boolean isShared, boolean inSharedCategory, boolean unavailable) {
        head.removeAllViews();
        LinearLayout titleRow = new LinearLayout(ctx);
        titleRow.setOrientation(LinearLayout.HORIZONTAL);
        titleRow.setGravity(Gravity.CENTER_VERTICAL);
        titleRow.setPadding(UiStyle.dp(ctx, 17), 0, 0, 0);

        LinearLayout titleSlot = new LinearLayout(ctx);
        titleSlot.setOrientation(LinearLayout.HORIZONTAL);
        titleSlot.setGravity(Gravity.CENTER_VERTICAL);

        LinearLayout titleGroup = new LinearLayout(ctx);
        titleGroup.setOrientation(LinearLayout.HORIZONTAL);
        titleGroup.setGravity(Gravity.CENTER_VERTICAL);

        TextView title = new TextView(ctx);
        title.setText(listName);
        title.setTypeface(fonts.bold);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        title.setTextColor(palette.foreground);
        title.setSingleLine(true);
        title.setEllipsize(TextUtils.TruncateAt.END);
        final int menuSize = UiStyle.dp(ctx, 44);
        titleGroup.addView(title, new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        if (isShared && !inSharedCategory) {
            NoticasIcons.IconView people = new NoticasIcons.IconView(ctx, "people", 18f, palette.quietIcon);
            people.setContentDescription("Shared list");
            people.setEnabled(!unavailable);
            people.setAlpha(unavailable ? 0.35f : 1f);
            people.setBackground(UiStyle.pressedToolbarSquare(ctx, palette));
            if (!unavailable) people.setOnClickListener(v -> listener.onListShare(listId));
            LinearLayout.LayoutParams plp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 32), UiStyle.dp(ctx, 32));
            plp.leftMargin = UiStyle.dp(ctx, 4);
            titleGroup.addView(people, plp);
        }

        titleSlot.addView(titleGroup, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        titleRow.addView(titleSlot, new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        NoticasIcons.IconView menu = new NoticasIcons.IconView(ctx, "dots-vertical", 20f, palette.quietIcon);
        menu.setContentDescription("List options");
        menu.setBackground(UiStyle.pressedToolbarSquare(ctx, palette));
        menu.setOnClickListener(v -> {
            if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
            listener.onListMenu(v, listId, listName, isShared);
        });
        titleRow.addView(menu, new LinearLayout.LayoutParams(menuSize, menuSize));
        head.addView(titleRow);

        // Tablet Add button (.task-add-button): a 48dp card of its own, right under the title's 44dp row
        LinearLayout addBtn = addButton(ctx, listId);
        if (unavailable) {
            addBtn.setEnabled(false);
            addBtn.setClickable(false);
            addBtn.setAlpha(0.35f);
        }
        head.addView(addBtn, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 48)));
    }

    private LinearLayout addButton(Context ctx, String listId) {
        LinearLayout button = new LinearLayout(ctx);
        button.setOrientation(LinearLayout.HORIZONTAL);
        button.setGravity(Gravity.CENTER_VERTICAL);
        button.setBackground(UiStyle.interactiveCardSlice(ctx, palette, palette.surface, true, true));
        button.setPadding(UiStyle.dp(ctx, 16), 0, UiStyle.dp(ctx, 17), 0);
        button.setMinimumHeight(UiStyle.dp(ctx, 48));
        button.setContentDescription("Add task or note");
        NoticasIcons.IconView plus = new NoticasIcons.IconView(ctx, "plus", 20f, palette.accentText);
        LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20));
        ilp.rightMargin = UiStyle.dp(ctx, 18);
        button.addView(plus, ilp);

        button.setOnClickListener(v -> {
            if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
            UiStyle.pulseIcon(plus);
            listener.onQuickAdd(listId);
        });

        TextView addLabel = new TextView(ctx);
        addLabel.setText("Add");
        addLabel.setTypeface(fonts.regular);
        addLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        addLabel.setTextColor(palette.accentText);
        addLabel.setSingleLine(true);
        addLabel.setEllipsize(TextUtils.TruncateAt.END);
        button.addView(addLabel);
        return button;
    }

    static final class PageHolder extends RecyclerView.ViewHolder {
        final LinearLayout page;
        final LinearLayout tabletHead;
        final SwipeRefreshLayout srl;
        final RecyclerView rv;
        final SingleListAdapter listAdapter;
        String boundListId;

        PageHolder(LinearLayout page, LinearLayout tabletHead, SwipeRefreshLayout srl,
                   RecyclerView rv, SingleListAdapter listAdapter) {
            super(page);
            this.page = page;
            this.tabletHead = tabletHead;
            this.srl = srl;
            this.rv = rv;
            this.listAdapter = listAdapter;
        }
    }

    // ---- Inner vertical adapter for a single list page ----

    private static final int ITEM_TASK = 1;
    private static final int ITEM_NOTE = 2;
    static final android.view.animation.Interpolator COMPLETED_OPEN =
            new android.view.animation.PathInterpolator(.2f, 0f, 0f, 1f);
    private static final android.view.animation.Interpolator EASE_MOVE = UiStyle.EASE_MOVE;
    private static final Object REVEAL_TAG = new Object();
    // motion.js ease (--ease), the CSS keywords ease, ease-out and ease-in, and TASK_LANDING_EASING.
    private static final android.view.animation.Interpolator EASE = UiStyle.EASE;
    private static final android.view.animation.Interpolator CSS_EASE =
            new android.view.animation.PathInterpolator(.25f, .1f, .25f, 1f);
    private static final android.view.animation.Interpolator CSS_EASE_OUT =
            new android.view.animation.PathInterpolator(0f, 0f, .58f, 1f);
    private static final android.view.animation.Interpolator CSS_EASE_IN =
            new android.view.animation.PathInterpolator(.42f, 0f, 1f, 1f);
    private static final android.view.animation.Interpolator LANDING =
            new android.view.animation.PathInterpolator(.25f, 0f, .3f, 1f);
    private static final int ITEM_COMPLETED_HEADER = 3;
    private static final int ITEM_EMPTY = 4;
    private static final int ITEM_SHOW_MORE = 5;
    // The empty slot a task carried in from another list will land in (.task-drop-placeholder).
    private static final int ITEM_SLOT = 6;

    // ---- A task carried to another list or category (task-drag.js carry, onListOpen, onCategoryOpen) ----
    static final class Carry {
        String taskId;
        String listId;
        boolean note;
        android.graphics.Bitmap shot;
        float offX, offY;
        int height;
    }

    private String carryTaskId;
    private boolean carryNote;
    private long carryEndedAt = Long.MIN_VALUE / 2;
    private String carrySlotList;
    private int carrySlotIndex = -1;
    private int carrySlotHeight;
    private final Set<SingleListAdapter> liveLists = new HashSet<>();
    private java.util.function.Supplier<Carry> handOff;

    /** Takes the task being dragged in a list out of that list's drag, to be carried on by the activity. */
    Carry handOffDrag() {
        java.util.function.Supplier<Carry> h = handOff;
        Carry c = h != null ? h.get() : null;
        if (c == null) return null;
        carryTaskId = c.taskId;
        carryNote = c.note;
        carrySlotHeight = c.height;
        for (SingleListAdapter a : new ArrayList<>(liveLists)) a.rebuild();
        return c;
    }

    private Runnable cancelDrag;

    /** Back during a drag: the held row goes back where it was and nothing moves. False with no drag. */
    boolean cancelDrag() {
        Runnable c = cancelDrag;
        if (c == null) return false;
        c.run();
        return true;
    }

    /** Returns a non-empty string value, treating JSON null and boolean false as empty (org.json optString returns "null"/"false"). */
    static String optNonEmpty(JSONObject o, String key) {
        if (o == null || key == null || o.isNull(key)) return "";
        Object val = o.opt(key);
        if (val == null || val == JSONObject.NULL || Boolean.FALSE.equals(val)) return "";
        return String.valueOf(val);
    }

    /** Opens the slot in the list shown by this page where the finger is; true when it moved. */
    boolean moveCarrySlot(RecyclerView.ViewHolder page, float rawY) {
        if (carryTaskId == null || !(page instanceof PageHolder)) return clearCarrySlot();
        SingleListAdapter a = ((PageHolder) page).listAdapter;
        if (a.currentList == null || !optNonEmpty(a.currentList, "unavailable").isEmpty()
                || (a.currentList.optJSONObject("shared") != null
                    && a.currentList.optJSONObject("shared").optBoolean("viewer", false))) return clearCarrySlot();
        String listId = a.currentList.optString("id");
        int index = a.slotIndexAt(rawY);
        if (listId.equals(carrySlotList) && index == carrySlotIndex) return false;
        String was = carrySlotList;
        carrySlotList = listId;
        carrySlotIndex = index;
        for (SingleListAdapter l : new ArrayList<>(liveLists)) {
            String id = l.currentList != null ? l.currentList.optString("id") : null;
            if (id != null && (id.equals(was) || id.equals(listId))) l.rebuild();
        }
        return true;
    }

    boolean clearCarrySlot() {
        if (carrySlotList == null) return false;
        String was = carrySlotList;
        carrySlotList = null;
        carrySlotIndex = -1;
        for (SingleListAdapter l : new ArrayList<>(liveLists)) {
            if (l.currentList != null && was.equals(l.currentList.optString("id"))) l.rebuild();
        }
        return true;
    }

    /** Where a carried task let go now lands: {listId, after task id or null}, or null when nowhere. */
    String[] carryDrop() {
        if (carryTaskId == null || carrySlotList == null) return null;
        for (SingleListAdapter l : liveLists) {
            if (l.currentList != null && carrySlotList.equals(l.currentList.optString("id"))) {
                return new String[]{carrySlotList, l.afterForSlot(carrySlotIndex)};
            }
        }
        return null;
    }

    /** Whether a carried task has just been let go, and the lists are drawing it where it landed. */
    private boolean landing() {
        return android.os.SystemClock.uptimeMillis() - carryEndedAt < 250;
    }

    void endCarry() {
        if (carryTaskId == null) return;
        carryEndedAt = android.os.SystemClock.uptimeMillis();
        carryTaskId = null;
        carrySlotList = null;
        carrySlotIndex = -1;
        for (SingleListAdapter a : new ArrayList<>(liveLists)) a.rebuild();
    }

    private static final class Row {
        final int type;
        final String key;
        final String listId;
        final String listSharedId;
        final boolean isViewer;
        final boolean firstInGroup;
        final boolean lastInGroup;
        final boolean topGap;
        final String taskId;
        final String title;
        final String details;
        final boolean done;
        final boolean isSubtask;
        final String reminderText;
        final boolean reminderOverdue;
        final boolean reminderRepeats;
        final JSONArray images;
        final int completedCount;
        final boolean completedExpanded;
        boolean canMoveUp;
        boolean canMoveDown;

        Row(int type, String key, String listId, String listSharedId, boolean isViewer,
            boolean firstInGroup, boolean lastInGroup, boolean topGap,
            String taskId, String title, String details, boolean done, boolean isSubtask,
            String reminderText, boolean reminderOverdue, boolean reminderRepeats,
            JSONArray images, int completedCount, boolean completedExpanded) {
            this.type = type;
            this.key = key;
            this.listId = listId;
            this.listSharedId = listSharedId;
            this.isViewer = isViewer;
            this.firstInGroup = firstInGroup;
            this.lastInGroup = lastInGroup;
            this.topGap = topGap;
            this.taskId = taskId;
            this.title = title;
            this.details = details;
            this.done = done;
            this.isSubtask = isSubtask;
            this.reminderText = reminderText;
            this.reminderOverdue = reminderOverdue;
            this.reminderRepeats = reminderRepeats;
            this.images = images;
            this.completedCount = completedCount;
            this.completedExpanded = completedExpanded;
        }

        /** The same row with another place in its card. */
        Row inCard(boolean first, boolean last, boolean gap) {
            return first == firstInGroup && last == lastInGroup && gap == topGap ? this
                    : new Row(type, key, listId, listSharedId, isViewer, first, last, gap, taskId, title, details, done,
                    isSubtask, reminderText, reminderOverdue, reminderRepeats, images, completedCount, completedExpanded);
        }
    }

    private final class SingleListAdapter extends RecyclerView.Adapter<SingleListAdapter.RowHolder> {
        private final List<Row> rows = new ArrayList<>();
        private String togglingList;
        private boolean togglingOpen;
        private long toggleAt;
        // The boxes and rows on screen by task, for a parent's subtasks to tick with it.
        private final java.util.Map<String, TaskCheckboxView> boxes = new java.util.HashMap<>();
        private final java.util.Map<String, View> rowViews = new java.util.HashMap<>();
        private JSONObject currentList;
        private boolean is24Hour = true;
        RecyclerView recycler;
        String pendingScrollTaskId;

        void scrollToTaskIfPresent(String taskId) {
            if (recycler == null || !recycler.isAttachedToWindow()) return;
            int pos = -1;
            if (taskId != null && !taskId.isEmpty()) {
                for (int i = 0; i < rows.size(); i++) {
                    if (taskId.equals(rows.get(i).taskId)) {
                        pos = i;
                        break;
                    }
                }
                if (pos < 0) return;
            } else {
                pos = 0;
            }
            pendingScrollTaskId = null;
            RecyclerView.LayoutManager lm = recycler.getLayoutManager();
            if (lm instanceof LinearLayoutManager) ((LinearLayoutManager) lm).scrollToPositionWithOffset(pos, 0);
            else recycler.scrollToPosition(pos);
        }

        // .list-cleared .cleared-card: a band of accent light sweeps across the open tasks' cards (480ms from 34ms),
        // then each card glows at its edge and surface (700ms from 244ms, peaking at 12%). Notes between the cards
        // are left as they are.
        void celebrate() {
            if (recycler == null || !recycler.isAttachedToWindow()) return;
            List<android.graphics.Rect> cards = new ArrayList<>();
            android.graphics.Rect card = null;
            for (Row r : rows) {
                if (r.type == ITEM_COMPLETED_HEADER) break;
                if (r.type != ITEM_TASK || r.firstInGroup) {
                    if (card != null) cards.add(card);
                    card = null;
                }
                if (r.type != ITEM_TASK) continue;
                View v = rowViews.get(r.taskId);
                if (v == null || !v.isAttachedToWindow()) continue;
                // From the card's face down, past the gap above a card that opens after a note (as fillCard).
                View face = v instanceof ViewGroup && ((ViewGroup) v).getChildCount() > 0 ? ((ViewGroup) v).getChildAt(0) : v;
                int faceTop = face == v ? 0 : Math.max(0, Math.min(face.getTop(), v.getHeight()));
                android.graphics.Rect b = new android.graphics.Rect(0, faceTop, v.getWidth(), v.getHeight());
                recycler.offsetDescendantRectToMyCoords(v, b);
                if (card == null) card = b;
                else card.union(b);
            }
            if (card != null) cards.add(card);
            if (cards.isEmpty()) return;
            float density = recycler.getResources().getDisplayMetrics().density;
            int accent = palette.accent;
            final float[] now = {0f};
            android.graphics.drawable.Drawable light = new android.graphics.drawable.Drawable() {
                final android.graphics.Paint paint = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
                final android.view.animation.PathInterpolator inOut = new android.view.animation.PathInterpolator(.42f, 0f, .58f, 1f);
                final android.view.animation.PathInterpolator out = new android.view.animation.PathInterpolator(0f, 0f, .58f, 1f);
                @Override public void draw(@NonNull android.graphics.Canvas c) {
                    for (android.graphics.Rect area : cards) drawCard(c, area);
                }
                private void drawCard(android.graphics.Canvas c, android.graphics.Rect area) {
                    float t = now[0];
                    float cr = palette.surfaceStyle.radiusCardDp * density;
                    android.graphics.RectF areaF = cr > 0f ? new android.graphics.RectF(area) : null;
                    c.save();
                    c.clipRect(area);
                    float g = (t - 244f) / 700f;
                    if (g >= 0f && g <= 1f) {
                        float e = out.getInterpolation(g);
                        float w = e < .12f ? e / .12f : 1f - (e - .12f) / .88f;
                        paint.setStyle(android.graphics.Paint.Style.FILL);
                        paint.setColor(androidx.core.graphics.ColorUtils.setAlphaComponent(accent, Math.round(255 * .07f * w)));
                        if (areaF != null) c.drawRoundRect(areaF, cr, cr, paint);
                        else c.drawRect(area, paint);
                        paint.setStyle(android.graphics.Paint.Style.STROKE);
                        paint.setStrokeWidth(density);
                        paint.setColor(androidx.core.graphics.ColorUtils.setAlphaComponent(accent, Math.round(255 * w)));
                        if (areaF != null) {
                            c.drawRoundRect(area.left + density / 2, area.top + density / 2,
                                    area.right - density / 2, area.bottom - density / 2, cr, cr, paint);
                        } else {
                            c.drawRect(area.left + density / 2, area.top + density / 2,
                                    area.right - density / 2, area.bottom - density / 2, paint);
                        }
                    }
                    float sw = (t - 34f) / 480f;
                    if (sw >= 0f && sw <= 1f) {
                        // The band is three widths wide and slides from right to left across its background.
                        float width = area.width();
                        float pos = inOut.getInterpolation(sw);
                        float bandCenter = area.left + width * (-.5f + 2f * pos);
                        float half = width * .3f;
                        int peak = androidx.core.graphics.ColorUtils.setAlphaComponent(accent, Math.round(255 * .32f));
                        android.graphics.LinearGradient lg = new android.graphics.LinearGradient(
                                bandCenter - half, 0, bandCenter + half, 0,
                                new int[]{0, peak, 0}, new float[]{0f, .5f, 1f}, android.graphics.Shader.TileMode.CLAMP);
                        paint.setStyle(android.graphics.Paint.Style.FILL);
                        paint.setShader(lg);
                        if (areaF != null) c.drawRoundRect(areaF, cr, cr, paint);
                        else c.drawRect(area, paint);
                        paint.setShader(null);
                    }
                    c.restore();
                }
                @Override public void setAlpha(int a) {}
                @Override public void setColorFilter(android.graphics.ColorFilter f) {}
                @Override public int getOpacity() { return android.graphics.PixelFormat.TRANSLUCENT; }
            };
            light.setBounds(0, 0, recycler.getWidth(), recycler.getHeight());
            recycler.getOverlay().add(light);
            android.animation.ValueAnimator va = android.animation.ValueAnimator.ofFloat(0f, 944f);
            va.setDuration(944);
            va.setInterpolator(new android.view.animation.LinearInterpolator());
            va.addUpdateListener(a -> {
                now[0] = (float) a.getAnimatedValue();
                light.invalidateSelf();
                recycler.invalidate();
            });
            va.addListener(new android.animation.AnimatorListenerAdapter() {
                @Override public void onAnimationEnd(android.animation.Animator a) {
                    recycler.getOverlay().remove(light);
                }
            });
            va.start();
        }

        void bindList(JSONObject list, boolean is24Hour) {
            // A page given another list, as when the lists are reordered, is drawn afresh: its rows' animations
            // wouldn't run while it is off screen and would leave the old list's rows showing.
            boolean otherList = currentList != null && list != null
                    && !currentList.optString("id").equals(list.optString("id"));
            this.currentList = list;
            this.is24Hour = is24Hour;
            if (otherList && recycler != null && recycler.getItemAnimator() != null) {
                recycler.getItemAnimator().endAnimations();
            }
            freshRebuild = otherList;
            rebuild();
            freshRebuild = false;
            // An off-screen page told of the change lays itself out again once it is back on screen.
            if (otherList && recycler != null) {
                RecyclerView rv = recycler;
                rv.scrollToPosition(0);
                rv.requestLayout();
                rv.post(rv::requestLayout);
            }
        }

        private boolean freshRebuild;
        private boolean dragging;
        private boolean pendingRebuild;
        private Runnable pendingCloseCompleted;
        private String closingCompletedListId;
        // The theme the rows on screen were drawn with.
        private ThemePalette drawnPalette;

        private boolean inCompletedSection(int position) {
            for (int i = position - 1; i >= 0; i--) {
                int t = rows.get(i).type;
                if (t == ITEM_COMPLETED_HEADER) return true;
                if (t != ITEM_TASK && t != ITEM_SHOW_MORE) return false;
            }
            return false;
        }

        // Opening eases in and settles (300ms cubic(.2,0,0,1)); closing fades the rows first, then folds (240ms).
        private void toggleCompleted(String listId) {
            if (listId.equals(closingCompletedListId) && pendingCloseCompleted != null) {
                if (recycler != null) recycler.removeCallbacks(pendingCloseCompleted);
                pendingCloseCompleted = null;
                closingCompletedListId = null;
                togglingList = listId;
                togglingOpen = true;
                toggleAt = android.os.SystemClock.uptimeMillis();
                if (recycler != null) {
                    for (int i = 0; i < recycler.getChildCount(); i++) {
                        View child = recycler.getChildAt(i);
                        int pos = recycler.getChildAdapterPosition(child);
                        if (pos < 0 || pos >= rows.size() || !rows.get(pos).listId.equals(listId) || !inCompletedSection(pos)) continue;
                        RecyclerView.ViewHolder vh = recycler.getChildViewHolder(child);
                        if (vh instanceof RowHolder) {
                            startFade((RowHolder) vh, 1f, 0f, 0, 150, COMPLETED_OPEN);
                        }
                    }
                }
                return;
            }
            boolean opening = !expandedCompleted.contains(listId);
            togglingList = listId;
            togglingOpen = opening;
            toggleAt = android.os.SystemClock.uptimeMillis();
            if (opening) {
                expandedCompleted.add(listId);
                rebuild();
                scrollToOpenedCompleted(listId);
                return;
            }
            if (recycler != null) {
                for (int i = 0; i < recycler.getChildCount(); i++) {
                    View child = recycler.getChildAt(i);
                    int pos = recycler.getChildAdapterPosition(child);
                    if (pos < 0 || pos >= rows.size() || !rows.get(pos).listId.equals(listId) || !inCompletedSection(pos)) continue;
                    RecyclerView.ViewHolder vh = recycler.getChildViewHolder(child);
                    if (!(vh instanceof RowHolder)) continue;
                    startFade((RowHolder) vh, 0f, -UiStyle.dp(child.getContext(), 8), 0, 150,
                            new android.view.animation.PathInterpolator(.42f, 0f, 1f, 1f));
                }
            }
            closingCompletedListId = listId;
            Runnable closeTask = () -> {
                pendingCloseCompleted = null;
                closingCompletedListId = null;
                expandedCompleted.remove(listId);
                completedShown.remove(listId);
                rebuild();
            };
            pendingCloseCompleted = closeTask;
            recyclerPost(closeTask, 150);
        }

        // Scrolls the list down when Completed expands so the newly revealed tasks come into view
        // without pushing the Completed header past the top of the list.
        private void scrollToOpenedCompleted(String listId) {
            if (recycler == null) return;
            recycler.post(() -> {
                if (recycler == null || !expandedCompleted.contains(listId)) return;
                int headerPos = -1;
                int lastCompletedPos = -1;
                for (int i = 0; i < rows.size(); i++) {
                    Row r = rows.get(i);
                    if (!listId.equals(r.listId)) continue;
                    if (r.type == ITEM_COMPLETED_HEADER) headerPos = i;
                    else if (headerPos >= 0 && inCompletedSection(i)) lastCompletedPos = i;
                }
                if (headerPos < 0 || lastCompletedPos < 0) return;
                RecyclerView.LayoutManager lm = recycler.getLayoutManager();
                if (!(lm instanceof androidx.recyclerview.widget.LinearLayoutManager)) return;
                androidx.recyclerview.widget.LinearLayoutManager llm = (androidx.recyclerview.widget.LinearLayoutManager) lm;
                View headerView = llm.findViewByPosition(headerPos);
                if (headerView == null) return;
                int visibleBottom = recycler.getHeight() - recycler.getPaddingBottom();
                int maxScroll = Math.max(0, headerView.getTop() - recycler.getPaddingTop());
                if (maxScroll <= 0) return;
                View lastView = llm.findViewByPosition(lastCompletedPos);
                int overflow = lastView != null ? lastView.getBottom() - visibleBottom : maxScroll;
                int dy = Math.min(overflow, maxScroll);
                if (dy > 0) recycler.smoothScrollBy(0, dy);
            });
        }

        // The completed section's fades run on an animator of their own, held by the row, never view.animate():
        // the list moves its rows with view.animate(), and cancelling that from a bind ended the list's move
        // mid-layout, so it recycled a row it had only set aside and crashed the app.
        private void startFade(RowHolder h, float alpha, float translationY, long delay, long duration,
                               android.view.animation.Interpolator interpolator) {
            cancelFade(h);
            android.animation.ObjectAnimator fade = android.animation.ObjectAnimator.ofPropertyValuesHolder(h.root,
                    android.animation.PropertyValuesHolder.ofFloat(View.ALPHA, alpha),
                    android.animation.PropertyValuesHolder.ofFloat(View.TRANSLATION_Y, translationY));
            fade.setStartDelay(delay);
            fade.setDuration(duration);
            fade.setInterpolator(interpolator);
            h.fade = fade;
            fade.start();
        }

        private void cancelFade(RowHolder h) {
            android.animation.Animator fade = h.fade;
            h.fade = null;
            if (fade != null) fade.cancel();
        }

        private void recyclerPost(Runnable r, long delay) {
            if (recycler != null) recycler.postDelayed(r, delay);
            else r.run();
        }

        private void rebuild() {
            if (dragging) {
                pendingRebuild = true;
                return;
            }
            List<Row> next = new ArrayList<>();
            if (currentList != null) {
                long nowMs = System.currentTimeMillis();
                String listId = currentList.optString("id");
                String listName = currentList.optString("name", "List");
                String listSharedId = optNonEmpty(currentList, "sharedId");
                JSONObject sh = currentList.optJSONObject("shared");
                boolean isViewer = sh != null && sh.optBoolean("viewer", false);
                String unavailable = optNonEmpty(currentList, "unavailable");

                if (!unavailable.isEmpty()) {
                    String msg;
                    if ("loading".equals(unavailable)) msg = "Loading this shared list…";
                    else if ("clash".equals(unavailable)) msg = "This shared list can’t be shown beside another one of your shared lists.";
                    else msg = "This shared list isn’t available right now.";
                    next.add(new Row(ITEM_EMPTY, "unav:" + listId, listId, listSharedId, isViewer,
                            true, true, false, "", msg, "", false, false, "", false, false, null, 0, false));
                } else {
                    // In the list's own order (TaskOrder mirrors the web's sortedTaskGroups).
                    TaskOrder.Groups groups = TaskOrder.sortedTaskGroups(currentList);
                    List<JSONObject> open = groups.active;
                    List<JSONObject> completed = groups.completed;
                    java.util.Map<String, String> parents = groups.parents;

                    if (open.isEmpty() && completed.isEmpty()) {
                        if (!tabletMode || !workspaceHasAnyTasks) {
                            String emptyMsg;
                            if (!workspaceHasAnyTasks) emptyMsg = "Nothing here yet. Add a task or note to get started.";
                            else emptyMsg = "No tasks or notes in “" + listName + "” yet.";
                            next.add(new Row(ITEM_EMPTY, "empty:" + listId, listId, listSharedId, isViewer,
                                    true, true, false, "", emptyMsg, "", false, false, "", false, false, null, 0, false));
                        }
                    } else {
                        // Consecutive tasks share one card; every note is a card of its own. So a note always has a
                        // gap before and after it, and a task opens a card only after a note (or at the top).
                        for (int i = 0; i < open.size(); i++) {
                            JSONObject item = open.get(i);
                            boolean afterNote = i > 0 && TaskOrder.isNote(open.get(i - 1));
                            if (TaskOrder.isNote(item)) {
                                JSONObject rem = item.optJSONObject("reminder");
                                next.add(new Row(ITEM_NOTE, "note:" + item.optString("id"), listId, listSharedId, isViewer,
                                        true, true, i > 0, item.optString("id"),
                                        item.optString("title", ""), item.optString("details", ""),
                                        false, false, ReminderFormatter.format(rem, nowMs, is24Hour),
                                        ReminderFormatter.isOverdue(rem, false, nowMs),
                                        rem != null && rem.optJSONObject("repeat") != null,
                                        item.optJSONArray("images"), 0, false));
                                continue;
                            }
                            boolean beforeNote = i + 1 < open.size() && TaskOrder.isNote(open.get(i + 1));
                            next.add(buildTaskRow(listId, listSharedId, isViewer,
                                    i == 0 || afterNote, i == open.size() - 1 || beforeNote, afterNote, item, nowMs, parents));
                        }
                        if (!completed.isEmpty()) {
                            boolean expanded = expandedCompleted.contains(listId);
                            next.add(new Row(ITEM_COMPLETED_HEADER, "cmp:" + listId, listId, listSharedId, isViewer,
                                    true, !expanded, !open.isEmpty(), "", "", "", false, false,
                                    "", false, false, null, completed.size(), expanded));
                            if (expanded) {
                                int want = completedShown.containsKey(listId) ? completedShown.get(listId) : COMPLETED_BATCH;
                                int limit = Math.min(completed.size(), want);
                                // Subtasks stay with their parent, so a few more than the batch can be drawn.
                                while (limit > 0 && limit < completed.size()
                                        && parents.containsKey(completed.get(limit).optString("id"))) limit++;
                                boolean hasMore = limit < completed.size();
                                for (int i = 0; i < limit; i++) {
                                    next.add(buildTaskRow(listId, listSharedId, isViewer,
                                            false, i == limit - 1 && !hasMore, false, completed.get(i), nowMs, parents));
                                }
                                if (hasMore) {
                                    final int drawn = limit;
                                    next.add(new Row(ITEM_SHOW_MORE, "more:" + listId + ":" + drawn, listId, listSharedId, isViewer,
                                            false, true, false, "", "Show more", "", false, false,
                                            "", false, false, null, drawn, true));
                                }
                            }
                        }
                    }
                }
            }

            applyCarry(next);
            computeCanMove(next);
            // Rows are coloured when they are bound, so after a theme change every row is bound again, not only
            // those whose content changed: unchanged rows would keep the colours of an earlier theme.
            boolean themeChanged = drawnPalette != palette;
            drawnPalette = palette;
            if (freshRebuild || themeChanged) {
                rows.clear();
                rows.addAll(next);
                notifyDataSetChanged();
                if (recycler != null) recycler.post(this::updateNoteClamps);
                return;
            }
            DiffUtil.DiffResult diff = DiffUtil.calculateDiff(new DiffUtil.Callback() {
                @Override public int getOldListSize() { return rows.size(); }
                @Override public int getNewListSize() { return next.size(); }
                @Override public boolean areItemsTheSame(int o, int n) {
                    return rows.get(o).key.equals(next.get(n).key);
                }
                @Override public boolean areContentsTheSame(int o, int n) {
                    Row a = rows.get(o), b = next.get(n);
                    return a.type == b.type
                            && a.firstInGroup == b.firstInGroup
                            && a.lastInGroup == b.lastInGroup
                            && a.topGap == b.topGap
                            && a.title.equals(b.title)
                            && a.details.equals(b.details)
                            && a.done == b.done
                            && a.isSubtask == b.isSubtask
                            && a.reminderText.equals(b.reminderText)
                            && a.reminderOverdue == b.reminderOverdue
                            && a.reminderRepeats == b.reminderRepeats
                            // By ID, so an edited picture, which takes another's place, is drawn.
                            && imageIds(a.images).equals(imageIds(b.images))
                            && a.completedCount == b.completedCount
                            && a.completedExpanded == b.completedExpanded
                            && a.isViewer == b.isViewer
                            && a.canMoveUp == b.canMoveUp
                            && a.canMoveDown == b.canMoveDown;
                }
            });
            rows.clear();
            rows.addAll(next);
            diff.dispatchUpdatesTo(this);
            if (pendingScrollTaskId != null && recycler != null) {
                String pendingId = pendingScrollTaskId;
                recycler.post(() -> scrollToTaskIfPresent(pendingId));
            }
            if (recycler != null) recycler.post(this::updateNoteClamps);
        }

        // The carried task, and its subtasks, leave the list they came from; the list it is over opens a slot.
        private void applyCarry(List<Row> next) {
            if (carryTaskId == null) return;
            for (int i = 0; i < next.size(); i++) {
                Row r = next.get(i);
                if ((r.type != ITEM_TASK && r.type != ITEM_NOTE) || !carryTaskId.equals(r.taskId)) continue;
                int end = i + 1;
                if (!r.isSubtask) {
                    while (end < next.size() && next.get(end).type == ITEM_TASK && next.get(end).isSubtask
                            && next.get(end).done == r.done) end++;
                }
                next.subList(i, end).clear();
                break;
            }
            if (currentList == null || carrySlotIndex < 0 || !currentList.optString("id").equals(carrySlotList)) return;
            next.removeIf(r -> r.type == ITEM_EMPTY);
            int open = 0;
            while (open < next.size() && (next.get(open).type == ITEM_TASK || next.get(open).type == ITEM_NOTE)
                    && !next.get(open).done) open++;
            int at = Math.min(carrySlotIndex, open);
            Row above = at > 0 ? next.get(at - 1) : null, below = at < open ? next.get(at) : null;
            // A task joins the card of the tasks beside it; a note, or a task beside none, is a card of its own.
            boolean joinsAbove = !carryNote && above != null && above.type == ITEM_TASK;
            boolean joinsBelow = !carryNote && below != null && below.type == ITEM_TASK;
            next.add(at, new Row(ITEM_SLOT, "carry-slot", carrySlotList, "", false,
                    !joinsAbove, !joinsBelow, above != null && !joinsAbove, "", "", "", false, false, "", false, false,
                    null, carrySlotHeight, false));
            // The rows beside the slot take the edges and gaps they will have once the task is there.
            if (above != null && above.type == ITEM_TASK) next.set(at - 1, above.inCard(above.firstInGroup, !joinsAbove, above.topGap));
            if (below != null && below.type == ITEM_TASK) next.set(at + 1, below.inCard(!joinsBelow, below.lastInGroup, !joinsBelow));
            else if (below != null) next.set(at + 1, below.inCard(true, true, true));
        }

        /** The surface under each card of open tasks with a carried task's slot, which the rows sliding apart bare. */
        void fillCarryCards(Canvas c, RecyclerView rv) {
            if (carryTaskId == null && !landing()) return;
            fillCards(c, rv, r -> (r.type == ITEM_TASK && !r.done)
                    || (r.type == ITEM_SLOT && !(r.firstInGroup && r.lastInGroup)), null, null);
            // Moving rows don't redraw the list by themselves.
            for (int k = 0; k < rv.getChildCount(); k++) {
                if (rv.getChildAt(k).getTranslationY() != 0f) {
                    rv.postInvalidateOnAnimation();
                    break;
                }
            }
        }

        private final Paint cardPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final android.graphics.Path cardPath = new android.graphics.Path();
        private final float[] cardRadii = new float[8];

        private void drawCardFill(Canvas c, float left, float top, float right, float bottom, float topR, float botR) {
            if (top >= bottom || right <= left) return;
            if (topR <= 0f && botR <= 0f) {
                c.drawRect(left, top, right, bottom, cardPaint);
                return;
            }
            if (topR == botR) {
                c.drawRoundRect(left, top, right, bottom, topR, topR, cardPaint);
                return;
            }
            cardRadii[0] = cardRadii[1] = cardRadii[2] = cardRadii[3] = topR;
            cardRadii[4] = cardRadii[5] = cardRadii[6] = cardRadii[7] = botR;
            cardPath.reset();
            cardPath.addRoundRect(left, top, right, bottom, cardRadii, android.graphics.Path.Direction.CW);
            c.drawPath(cardPath, cardPaint);
        }

        private void flushCard(
                Canvas c, float left, float top, float right, float bottom,
                int first, int last, float r, boolean doneCard,
                java.util.function.Predicate<Row> inCard, Row held) {
            if (first < 0 || top >= bottom || right <= left) return;
            boolean roundTop = !doneCard && (first == 0 || !inCard.test(rows.get(first - 1))
                    || (rows.get(first).topGap && rows.get(first) != held));
            boolean roundBot = doneCard
                    ? (last == rows.size() - 1 || (rows.get(last + 1).type != ITEM_SHOW_MORE && !inCard.test(rows.get(last + 1))))
                    : (last == rows.size() - 1 || !inCard.test(rows.get(last + 1))
                    || (rows.get(last + 1).topGap && rows.get(last + 1) != held));
            drawCardFill(c, left, top, right, bottom, roundTop ? r : 0f, roundBot ? r : 0f);
        }

        /** Fills every run of rows that share a card, over the space they take now and where they are sliding from.
         *  `held` is the row lifted by the finger and `heldView` its view, whose own place is filled, not the finger's. */
        private void fillCards(Canvas c, RecyclerView rv, java.util.function.Predicate<Row> inCard, Row held, View heldView) {
            java.util.TreeMap<Integer, View> shown = new java.util.TreeMap<>();
            for (int k = 0; k < rv.getChildCount(); k++) {
                View child = rv.getChildAt(k);
                int pos = rv.getChildAdapterPosition(child);
                if (pos >= 0 && pos < rows.size()) shown.put(pos, child);
            }
            float top = Float.MAX_VALUE, bottom = -Float.MAX_VALUE, left = 0, right = 0;
            int first = -1, last = -2;
            boolean doneCard = held != null && held.done;
            float r = UiStyle.dp(rv.getContext(), palette.surfaceStyle.radiusCardDp);
            cardPaint.setColor(palette.surface);
            for (java.util.Map.Entry<Integer, View> e : shown.entrySet()) {
                int pos = e.getKey();
                View child = e.getValue();
                Row row = rows.get(pos);
                boolean in = inCard.test(row);
                // A card ends at a row that isn't one of its tasks, or where a task opens a card after a note.
                if (!in || pos != last + 1 || (row.topGap && row != held)) {
                    flushCard(c, left, top, right, bottom, first, last, r, doneCard, inCard, held);
                    top = Float.MAX_VALUE;
                    bottom = -Float.MAX_VALUE;
                    first = -1;
                }
                last = in ? pos : -2;
                if (!in) continue;
                if (first < 0) first = pos;
                View face = child instanceof ViewGroup && ((ViewGroup) child).getChildCount() > 0
                        ? ((ViewGroup) child).getChildAt(0) : child;
                float ty = child == heldView ? 0f : child.getTranslationY();
                // From the card's face down, past the gap above a card that opens after a note.
                int faceTop = child.getTop() + (face == child ? 0 : face.getTop());
                top = Math.min(top, Math.min(faceTop, faceTop + ty));
                bottom = Math.max(bottom, Math.max(child.getBottom(), child.getBottom() + ty));
                left = child.getLeft() + (face == child ? 0 : face.getLeft());
                right = left + face.getWidth();
            }
            flushCard(c, left, top, right, bottom, first, last, r, doneCard, inCard, held);
        }

        /** Updates visible task slices' corner radii to match their current positions in {@code rows}
         *  without mutating {@code Row.firstInGroup}/{@code lastInGroup} so a later DiffUtil rebuild still
         *  adjusts padding and margins. */
        private void syncCardCorners(RecyclerView rv, View liftedView, boolean liftedHasChildren) {
            if (rv == null || palette.surfaceStyle.radiusCardDp <= 0f) return;
            Context ctx = rv.getContext();
            for (int k = 0; k < rv.getChildCount(); k++) {
                View child = rv.getChildAt(k);
                RecyclerView.ViewHolder vh = rv.getChildViewHolder(child);
                if (!(vh instanceof TaskRowHolder)) continue;
                int pos = vh.getAdapterPosition();
                if (pos < 0 || pos >= rows.size()) continue;
                Row row = rows.get(pos);
                if (row.type != ITEM_TASK) continue;
                boolean roundTop, roundBottom;
                if (child == liftedView) {
                    roundTop = true;
                    roundBottom = !liftedHasChildren;
                } else {
                    boolean underCompleted = pos > 0 && (rows.get(pos - 1).type == ITEM_COMPLETED_HEADER
                            || (rows.get(pos - 1).type == ITEM_TASK && rows.get(pos - 1).done));
                    if (row.done || underCompleted) {
                        roundTop = false;
                        roundBottom = pos == rows.size() - 1
                                || (rows.get(pos + 1).type != ITEM_TASK && rows.get(pos + 1).type != ITEM_SHOW_MORE);
                    } else {
                        roundTop = pos == 0
                                || (pos > 0 && (rows.get(pos - 1).type != ITEM_TASK || rows.get(pos - 1).done));
                        roundBottom = pos == rows.size() - 1 || rows.get(pos + 1).type != ITEM_TASK || rows.get(pos + 1).done;
                    }
                }
                ((TaskRowHolder) vh).slice.setBackground(
                        UiStyle.interactiveCardSlice(ctx, palette, palette.surface, roundTop, roundBottom));
            }
        }

        private List<Row> openRows() {
            List<Row> open = new ArrayList<>();
            for (Row r : rows) {
                if (r.type == ITEM_SLOT) continue;
                if ((r.type != ITEM_TASK && r.type != ITEM_NOTE) || r.done) break;
                open.add(r);
            }
            return open;
        }

        /** How many open rows lie above the screen height rawY; never between a parent and its subtasks. */
        int slotIndexAt(float rawY) {
            if (recycler == null) return 0;
            int[] loc = new int[2];
            recycler.getLocationOnScreen(loc);
            float y = rawY - loc[1];
            RecyclerView.LayoutManager lm = recycler.getLayoutManager();
            int firstVisible = lm instanceof LinearLayoutManager
                    ? ((LinearLayoutManager) lm).findFirstVisibleItemPosition() : 0;
            int idx = 0;
            for (int pos = 0; pos < rows.size(); pos++) {
                Row r = rows.get(pos);
                if (r.type == ITEM_SLOT) continue;
                if ((r.type != ITEM_TASK && r.type != ITEM_NOTE) || r.done) break;
                View v = lm != null ? lm.findViewByPosition(pos) : null;
                if (v == null) {
                    if (pos < firstVisible) { idx++; continue; }
                    break;
                }
                if (y > v.getTop() + v.getHeight() / 2f) idx++;
                else break;
            }
            List<Row> open = openRows();
            while (idx < open.size() && open.get(idx).isSubtask) idx++;
            return idx;
        }

        /** The row the slot follows, the last subtask of a group included, or null at the top. Subtasks belong to
         *  the task just above them, so following the group's parent would land between it and them. */
        String afterForSlot(int idx) {
            List<Row> open = openRows();
            int k = Math.min(idx, open.size()) - 1;
            return k >= 0 ? open.get(k).taskId : null;
        }

        // note-clamp.js: a list shares its height among its notes' text and single images, after what its other rows
        // take. Blocks that fit show whole; when they don't all fit, the taller ones share what's left equally,
        // never below 6 lines (text) or 120dp (image). -1 means unclamped.
        private java.util.Map<String, Integer> noteLines = new java.util.HashMap<>();
        private java.util.Map<String, Integer> noteImageHeights = new java.util.HashMap<>();
        private boolean watchingSize;

        private void updateNoteClamps() {
            RecyclerView rv = recycler;
            if (rv == null || currentList == null) return;
            boolean anyNote = false;
            for (Row row : rows) if (row.type == ITEM_NOTE) { anyNote = true; break; }
            if (!anyNote) return;
            if (!watchingSize) {
                watchingSize = true;
                rv.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {
                    if (r - l != or - ol || b - t != ob - ot) v.post(this::updateNoteClamps);
                });
            }
            Context ctx = rv.getContext();
            int padSide = UiStyle.dp(ctx, tabletMode ? 17 : 12);
            int w = rv.getWidth() - rv.getPaddingLeft() - rv.getPaddingRight() - 2 * padSide;
            int budget = rv.getHeight() - rv.getPaddingTop() - rv.getPaddingBottom();
            if (w <= 0 || budget <= 0) return;
            float density = ctx.getResources().getDisplayMetrics().scaledDensity;
            android.text.TextPaint titlePaint = new android.text.TextPaint(android.graphics.Paint.ANTI_ALIAS_FLAG);
            UiStyle.exactPaint(titlePaint);
            titlePaint.setTypeface(fonts.bold);
            titlePaint.setTextSize(15 * density);
            android.text.TextPaint bodyPaint = new android.text.TextPaint(android.graphics.Paint.ANTI_ALIAS_FLAG);
            UiStyle.exactPaint(bodyPaint);
            bodyPaint.setTypeface(fonts.regular);
            bodyPaint.setTextSize(15 * density);
            float lineHeight = bodyPaint.getFontSpacing() + UiStyle.dp(ctx, 3);
            final int minLines = 6;
            final int minImageH = UiStyle.dp(ctx, 132);
            final int capImageH = Math.min(UiStyle.dp(ctx, 640),
                    Math.round(ctx.getResources().getDisplayMetrics().heightPixels * 0.7f));
            List<String> blockIds = new ArrayList<>();
            List<Boolean> blockIsImage = new ArrayList<>();
            List<Integer> blockHeights = new ArrayList<>();
            int total = 0, totalFlex = 0;
            int fixedLowerBound = 0;
            int minTitleH = Math.round(titlePaint.getFontSpacing()) + UiStyle.dp(ctx, 3);
            RecyclerView.LayoutManager lm = rv.getLayoutManager();
            int[] nonNoteHeights = new int[rows.size()];
            for (int pos = 0; pos < rows.size(); pos++) {
                Row row = rows.get(pos);
                if (row.type != ITEM_NOTE) {
                    View v = lm != null ? lm.findViewByPosition(pos) : null;
                    int h = v != null && v.getHeight() > 0 ? v.getHeight() : UiStyle.dp(ctx, 48);
                    nonNoteHeights[pos] = h;
                    fixedLowerBound += h;
                    continue;
                }
                boolean hasImages = row.images != null && row.images.length() > 0;
                boolean onlyImages = hasImages && row.title.isEmpty() && row.details.isEmpty();
                boolean titleOnly = !row.title.isEmpty() && row.details.isEmpty() && !hasImages;
                fixedLowerBound += UiStyle.dp(ctx, onlyImages ? 24 : 32) + (row.topGap ? UiStyle.dp(ctx, 8) : 0);
                if (!row.title.isEmpty()) fixedLowerBound += minTitleH;
                if (!Links.distinct(row.title, row.details).isEmpty()) fixedLowerBound += UiStyle.dp(ctx, 34);
                if (hasImages) {
                    fixedLowerBound += onlyImages ? 0 : UiStyle.dp(ctx, 6);
                    if (row.images.length() > 1) fixedLowerBound += minImageH;
                }
                if (!row.details.isEmpty() && !row.title.isEmpty()) {
                    fixedLowerBound += UiStyle.dp(ctx, 4);
                }
            }
            java.util.Map<String, Integer> nextLines = new java.util.HashMap<>();
            java.util.Map<String, Integer> nextImages = new java.util.HashMap<>();
            if (fixedLowerBound >= budget) {
                for (Row row : rows) {
                    if (row.type != ITEM_NOTE) continue;
                    if (row.images != null && row.images.length() == 1) nextImages.put(row.taskId, minImageH);
                    if (!row.details.isEmpty()) nextLines.put(row.taskId, minLines);
                }
                if (nextLines.equals(noteLines) && nextImages.equals(noteImageHeights)) return;
                noteLines = nextLines;
                noteImageHeights = nextImages;
                for (int i = 0; i < rows.size(); i++) if (rows.get(i).type == ITEM_NOTE) notifyItemChanged(i);
                return;
            }
            for (int pos = 0; pos < rows.size(); pos++) {
                Row row = rows.get(pos);
                if (row.type != ITEM_NOTE) {
                    // Tasks and the Completed header keep their height: as drawn, or a row's least before then.
                    total += nonNoteHeights[pos];
                    continue;
                }
                boolean hasImages = row.images != null && row.images.length() > 0;
                boolean onlyImages = hasImages && row.title.isEmpty() && row.details.isEmpty();
                boolean titleOnly = !row.title.isEmpty() && row.details.isEmpty() && !hasImages;
                int card = UiStyle.dp(ctx, onlyImages ? 24 : 32) + (row.topGap ? UiStyle.dp(ctx, 8) : 0);
                if (!row.title.isEmpty()) {
                    card += titleOnly
                            ? layoutHeight(Links.plainLinkify(row.title, w), bodyPaint, w, UiStyle.dp(ctx, 3))
                            : layoutHeight(Links.plainLinkify(row.title, w), titlePaint, w, UiStyle.dp(ctx, 3));
                }
                if (!Links.distinct(row.title, row.details).isEmpty()) card += UiStyle.dp(ctx, 34);
                if (hasImages) {
                    card += onlyImages ? 0 : UiStyle.dp(ctx, 6);
                    if (row.images.length() == 1) {
                        JSONObject only = row.images.optJSONObject(0);
                        double iw = only != null ? only.optDouble("width", 0) : 0;
                        double ih = only != null ? only.optDouble("height", 0) : 0;
                        int imgH = (iw > 0 && ih > 0) ? (int) Math.min(capImageH, Math.round(w * ih / iw)) : minImageH;
                        card += imgH;
                        totalFlex += imgH;
                        blockIds.add(row.taskId);
                        blockIsImage.add(true);
                        blockHeights.add(imgH);
                    } else {
                        card += minImageH;
                    }
                }
                if (!row.details.isEmpty()) {
                    int h = layoutHeight(Links.plainLinkify(formatBullets(row.details), w), bodyPaint, w, UiStyle.dp(ctx, 3));
                    card += h + (row.title.isEmpty() ? 0 : UiStyle.dp(ctx, 4));
                    totalFlex += h;
                    blockIds.add(row.taskId);
                    blockIsImage.add(false);
                    blockHeights.add(h);
                }
                total += card;
            }
            if (total > budget) {
                int remaining = budget - (total - totalFlex);
                Integer[] order = new Integer[blockIds.size()];
                for (int i = 0; i < order.length; i++) order[i] = i;
                java.util.Arrays.sort(order, (a, b) -> Integer.compare(blockHeights.get(a), blockHeights.get(b)));
                int left = order.length;
                for (int k = 0; k < order.length; k++) {
                    int i = order[k];
                    if (remaining <= 0) {
                        if (blockIsImage.get(i)) nextImages.put(blockIds.get(i), minImageH);
                        else nextLines.put(blockIds.get(i), minLines);
                        continue;
                    }
                    float fair = remaining / (float) left;
                    if (blockHeights.get(i) <= fair) {
                        if (blockIsImage.get(i)) nextImages.put(blockIds.get(i), -1);
                        else nextLines.put(blockIds.get(i), -1);
                        remaining -= blockHeights.get(i);
                        left--;
                    } else {
                        for (int j = k; j < order.length; j++) {
                            int idx = order[j];
                            if (blockIsImage.get(idx)) {
                                nextImages.put(blockIds.get(idx), Math.max(minImageH, (int) Math.floor(fair)));
                            } else {
                                nextLines.put(blockIds.get(idx), Math.max(minLines, (int) Math.floor(fair / lineHeight)));
                            }
                        }
                        break;
                    }
                }
            } else {
                for (int i = 0; i < blockIds.size(); i++) {
                    if (blockIsImage.get(i)) nextImages.put(blockIds.get(i), -1);
                    else nextLines.put(blockIds.get(i), -1);
                }
            }
            if (nextLines.equals(noteLines) && nextImages.equals(noteImageHeights)) return;
            noteLines = nextLines;
            noteImageHeights = nextImages;
            for (int i = 0; i < rows.size(); i++) if (rows.get(i).type == ITEM_NOTE) notifyItemChanged(i);
        }

        private int layoutHeight(CharSequence text, android.text.TextPaint paint, int width, int spacingAdd) {
            return android.text.StaticLayout.Builder.obtain(text, 0, text.length(), paint, width)
                    .setLineSpacing(spacingAdd, 1f).setIncludePad(true).build().getHeight();
        }

        // The task's open subtasks tick in turn from the top, 70ms apart, closer for many so all fit in 400ms
        // (app.js subtaskCascade). Returns when the last one ticks.
        private long cascadeSubtasks(Row parent) {
            if (parent.isSubtask) return 0;
            int at = -1;
            // The rows are rebuilt on every redraw, so the parent's row is found by its task, not as the bound object.
            for (int i = 0; i < rows.size(); i++) {
                Row r = rows.get(i);
                if (r.type == ITEM_TASK && parent.taskId.equals(r.taskId)) { at = i; break; }
            }
            if (at < 0) return 0;
            List<Row> open = new ArrayList<>();
            for (int i = at + 1; i < rows.size() && rows.get(i).type == ITEM_TASK && rows.get(i).isSubtask; i++) {
                if (!rows.get(i).done) open.add(rows.get(i));
            }
            if (open.isEmpty()) return 0;
            float step = Math.min(70f, 400f / open.size());
            long last = 0;
            for (int i = 0; i < open.size(); i++) {
                long delay = Math.round((i + 1) * step);
                TaskCheckboxView box = boxes.get(open.get(i).taskId);
                View rowView = rowViews.get(open.get(i).taskId);
                if (box != null && box.isAttachedToWindow()) box.playCompletion(delay);
                if (rowView != null && rowView.isAttachedToWindow()) glowRow(rowView, delay);
                last = delay;
            }
            return last;
        }

        void playAddedIfShown() {
            for (String id : new ArrayList<>(addedTasks)) {
                View rowView = rowViews.get(id);
                TaskCheckboxView box = boxes.get(id);
                if (rowView != null && rowView.isAttachedToWindow()) {
                    addedTasks.remove(id);
                    playAdded(id, rowView, box);
                }
            }
        }

        void playSyncedIfShown() {
            for (String id : new ArrayList<>(syncedTasks)) {
                View rowView = rowViews.get(id);
                if (rowView != null && rowView.isAttachedToWindow()) {
                    syncedTasks.remove(id);
                    playSyncCue(rowView);
                }
            }
        }

        private final java.util.WeakHashMap<View, Runnable> activeSyncCues = new java.util.WeakHashMap<>();
        private final java.util.WeakHashMap<View, android.animation.ValueAnimator> activePops = new java.util.WeakHashMap<>();

        private void cancelSyncCue(View host) {
            Runnable cleanup = activeSyncCues.remove(host);
            if (cleanup != null) cleanup.run();
        }

        private void cancelPop(View box) {
            android.animation.ValueAnimator pop = activePops.remove(box);
            if (pop != null) pop.cancel();
            box.setScaleX(1f);
            box.setScaleY(1f);
        }

        /** Matches web `.sync-change-cue`: 22% accent fill + 3dp start bar, held 1400ms then faded over 700ms. */
        private void playSyncCue(View host) {
            cancelSyncCue(host);
            int accent = palette.accent;
            int fillColor = androidx.core.graphics.ColorUtils.setAlphaComponent(accent, Math.round(255 * 0.22f));
            int barPx = UiStyle.dp(host.getContext(), 3);
            float radiusPx = UiStyle.dp(host.getContext(), palette.surfaceStyle.radiusCardDp);
            boolean rtl = host.getLayoutDirection() == View.LAYOUT_DIRECTION_RTL;
            android.graphics.drawable.Drawable cue = new android.graphics.drawable.Drawable() {
                private final android.graphics.Paint paint = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
                private final android.graphics.Path clipPath = new android.graphics.Path();
                private int alpha = 255;

                @Override public void draw(@NonNull android.graphics.Canvas canvas) {
                    int w = host.getWidth();
                    int h = host.getHeight();
                    if (w <= 0 || h <= 0 || alpha <= 0) return;
                    if (radiusPx > 0f) {
                        canvas.save();
                        clipPath.reset();
                        clipPath.addRoundRect(0, 0, w, h, radiusPx, radiusPx, android.graphics.Path.Direction.CW);
                        canvas.clipPath(clipPath);
                    }
                    paint.setColor(androidx.core.graphics.ColorUtils.setAlphaComponent(
                            fillColor, (android.graphics.Color.alpha(fillColor) * alpha) / 255));
                    canvas.drawRect(0, 0, w, h, paint);
                    paint.setColor(androidx.core.graphics.ColorUtils.setAlphaComponent(accent, alpha));
                    if (rtl) canvas.drawRect(w - barPx, 0, w, h, paint);
                    else canvas.drawRect(0, 0, barPx, h, paint);
                    if (radiusPx > 0f) canvas.restore();
                }

                @Override public void setAlpha(int a) { alpha = a; invalidateSelf(); }
                @Override public void setColorFilter(android.graphics.ColorFilter cf) {}
                @Override public int getOpacity() { return android.graphics.PixelFormat.TRANSLUCENT; }
            };
            cue.setBounds(0, 0, host.getWidth(), host.getHeight());
            host.getOverlay().add(cue);
            if (!android.animation.ValueAnimator.areAnimatorsEnabled()) {
                Runnable remove = () -> {
                    activeSyncCues.remove(host);
                    host.getOverlay().remove(cue);
                };
                activeSyncCues.put(host, () -> {
                    host.removeCallbacks(remove);
                    host.getOverlay().remove(cue);
                });
                host.postDelayed(remove, SYNC_CUE_HOLD_MS);
                return;
            }
            android.animation.ValueAnimator fade = android.animation.ValueAnimator.ofInt(255, 0);
            fade.setStartDelay(SYNC_CUE_HOLD_MS);
            fade.setDuration(SYNC_CUE_FADE_MS);
            fade.setInterpolator(CSS_EASE_OUT);
            fade.addUpdateListener(a -> {
                cue.setBounds(0, 0, host.getWidth(), host.getHeight());
                cue.setAlpha((int) a.getAnimatedValue());
            });
            Runnable cleanup = () -> {
                fade.cancel();
                host.getOverlay().remove(cue);
            };
            activeSyncCues.put(host, cleanup);
            fade.addListener(new android.animation.AnimatorListenerAdapter() {
                @Override public void onAnimationEnd(android.animation.Animator a) {
                    host.getOverlay().remove(cue);
                    if (activeSyncCues.get(host) == cleanup) activeSyncCues.remove(host);
                }
                @Override public void onAnimationCancel(android.animation.Animator a) {
                    host.getOverlay().remove(cue);
                    if (activeSyncCues.get(host) == cleanup) activeSyncCues.remove(host);
                }
            });
            fade.start();
        }

        // task-saved-settle: the row holds 22% accent over the highlight for 45% of 1400ms, then eases back; the box
        // pops to 1.12 at 35% of 260ms after a 150ms wait for the sheet to be gone.
        private void playAdded(String id, View slice, TaskCheckboxView box) {
            addedAt.put(id, android.os.SystemClock.uptimeMillis());
            glowAdded(slice, 0);
            if (box != null) popAdded(box);
        }

        private void resumeAdded(String id, View slice) {
            Long at = addedAt.get(id);
            if (at == null) return;
            long elapsed = android.os.SystemClock.uptimeMillis() - at;
            if (elapsed >= ADDED_GLOW_MS) {
                addedAt.remove(id);
                return;
            }
            glowAdded(slice, elapsed);
        }

        private final java.util.WeakHashMap<View, android.animation.ValueAnimator> activeGlows = new java.util.WeakHashMap<>();

        private void cancelGlow(View slice) {
            android.animation.ValueAnimator prev = activeGlows.remove(slice);
            if (prev != null) prev.cancel();
        }

        private void glowAdded(View slice, long elapsed) {
            cancelGlow(slice);
            int accent = palette.accent;
            int fg = palette.foreground;
            int litOverlay = androidx.core.graphics.ColorUtils.blendARGB(
                    androidx.core.graphics.ColorUtils.setAlphaComponent(fg, 26),
                    androidx.core.graphics.ColorUtils.setAlphaComponent(accent, 56), 0.7f);
            float radiusPx = UiStyle.dp(slice.getContext(), palette.surfaceStyle.radiusCardDp);
            android.graphics.drawable.GradientDrawable overlay = UiStyle.surfaceBox(litOverlay, 0, 0, 0, radiusPx);
            overlay.setBounds(0, 0, slice.getWidth(), slice.getHeight());
            slice.getOverlay().add(overlay);
            android.animation.ValueAnimator glow = android.animation.ValueAnimator.ofFloat(0f, 1f);
            glow.setDuration(ADDED_GLOW_MS);
            glow.addUpdateListener(a -> {
                float f = (float) a.getAnimatedValue();
                float w = f < .45f ? 1f : 1f - (f - .45f) / .55f;
                w = w * w * (3f - 2f * w);
                overlay.setBounds(0, 0, slice.getWidth(), slice.getHeight());
                overlay.setAlpha(Math.round(255f * w));
            });
            glow.addListener(new android.animation.AnimatorListenerAdapter() {
                @Override public void onAnimationEnd(android.animation.Animator a) {
                    slice.getOverlay().remove(overlay);
                    if (activeGlows.get(slice) == a) activeGlows.remove(slice);
                }
                @Override public void onAnimationCancel(android.animation.Animator a) {
                    slice.getOverlay().remove(overlay);
                    if (activeGlows.get(slice) == a) activeGlows.remove(slice);
                }
            });
            activeGlows.put(slice, glow);
            glow.start();
            if (elapsed > 0) glow.setCurrentPlayTime(elapsed);
        }

        // A note has no box to pop: its card only glows.
        private void popAdded(TaskCheckboxView box) {
            cancelPop(box);
            android.animation.ValueAnimator pop = android.animation.ValueAnimator.ofFloat(0f, 1f);
            pop.setDuration(260);
            pop.setStartDelay(120);
            pop.addUpdateListener(a -> {
                float f = (float) a.getAnimatedValue();
                float k = f < .35f ? UiStyle.EASE.getInterpolation(f / .35f)
                        : 1f - UiStyle.EASE.getInterpolation((f - .35f) / .65f);
                float sc = 1f + .12f * k;
                box.setScaleX(sc);
                box.setScaleY(sc);
            });
            pop.addListener(new android.animation.AnimatorListenerAdapter() {
                @Override public void onAnimationEnd(android.animation.Animator a) {
                    box.setScaleX(1f);
                    box.setScaleY(1f);
                    if (activePops.get(box) == a) activePops.remove(box);
                }
                @Override public void onAnimationCancel(android.animation.Animator a) {
                    box.setScaleX(1f);
                    box.setScaleY(1f);
                    if (activePops.get(box) == a) activePops.remove(box);
                }
            });
            activePops.put(box, pop);
            pop.start();
        }

        private android.graphics.drawable.Drawable pressedBackground(Context ctx) {
            return UiStyle.pressedControl(ctx, palette);
        }

        // completion-glow: the row warms to 5% ink at 27% of 540ms and back.
        private void glowRow(View slice, long delay) {
            cancelGlow(slice);
            int warmOverlay = androidx.core.graphics.ColorUtils.setAlphaComponent(palette.foreground, 13);
            float radiusPx = UiStyle.dp(slice.getContext(), palette.surfaceStyle.radiusCardDp);
            android.graphics.drawable.GradientDrawable overlay = UiStyle.surfaceBox(warmOverlay, 0, 0, 0, radiusPx);
            overlay.setBounds(0, 0, slice.getWidth(), slice.getHeight());
            slice.getOverlay().add(overlay);
            android.animation.ValueAnimator glow = android.animation.ValueAnimator.ofFloat(0f, 1f);
            glow.setDuration(540);
            glow.setStartDelay(delay);
            glow.setInterpolator(new android.view.animation.PathInterpolator(0f, 0f, .58f, 1f));
            glow.addUpdateListener(a -> {
                float f = (float) a.getAnimatedValue();
                float w = f < .27f ? f / .27f : 1f - (f - .27f) / .73f;
                overlay.setBounds(0, 0, slice.getWidth(), slice.getHeight());
                overlay.setAlpha(Math.round(255f * w));
            });
            glow.addListener(new android.animation.AnimatorListenerAdapter() {
                @Override public void onAnimationEnd(android.animation.Animator a) {
                    slice.getOverlay().remove(overlay);
                    if (activeGlows.get(slice) == a) activeGlows.remove(slice);
                }
                @Override public void onAnimationCancel(android.animation.Animator a) {
                    slice.getOverlay().remove(overlay);
                    if (activeGlows.get(slice) == a) activeGlows.remove(slice);
                }
            });
            activeGlows.put(slice, glow);
            glow.start();
        }

        private Row buildTaskRow(
                String listId, String listSharedId, boolean isViewer,
                boolean first, boolean last, boolean topGap, JSONObject t, long nowMs, java.util.Map<String, String> parents) {
            boolean done = t.optBoolean("done");
            JSONObject rem = t.optJSONObject("reminder");
            String remText = ReminderFormatter.format(rem, nowMs, is24Hour);
            boolean overdue = ReminderFormatter.isOverdue(rem, done, nowMs);
            boolean repeats = rem != null && rem.optJSONObject("repeat") != null;
            // Open and completed rows have distinct DiffUtil keys so completing/reopening a task while Completed is
            // expanded collapses it out of its old section and reveals it in its new one instead of flying across rows.
            return new Row(ITEM_TASK, (done ? "done:" : "tsk:") + t.optString("id"), listId, listSharedId, isViewer,
                    first, last, topGap, t.optString("id"),
                    t.optString("title", ""), t.optString("details", ""),
                    done, parents.containsKey(t.optString("id")),
                    remText, overdue, repeats, t.optJSONArray("images"), 0, false);
        }

        @Override
        public int getItemViewType(int position) {
            return rows.get(position).type;
        }
        @Override public int getItemCount() { return rows.size(); }

        @NonNull
        @Override
        public RowHolder onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
            Context ctx = parent.getContext();
            LinearLayout root = new LinearLayout(ctx);
            root.setOrientation(LinearLayout.VERTICAL);
            root.setLayoutParams(new RecyclerView.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            if (viewType == ITEM_TASK) {
                return new TaskRowHolder(ctx, root, false);
            } else if (viewType == ITEM_NOTE) {
                return new NoteRowHolder(ctx, root);
            } else if (viewType == ITEM_COMPLETED_HEADER) {
                return new CompletedHeaderHolder(ctx, root);
            } else if (viewType == ITEM_SHOW_MORE) {
                return new ShowMoreHolder(ctx, root);
            } else if (viewType == ITEM_EMPTY) {
                return new EmptyRowHolder(ctx, root);
            } else {
                return new SlotRowHolder(ctx, root);
            }
        }

        @Override
        public void onViewRecycled(@NonNull RowHolder h) {
            super.onViewRecycled(h);
            cancelFade(h);
            if (h.boundRowView != null) {
                cancelGlow(h.boundRowView);
                cancelSyncCue(h.boundRowView);
            }
            if (h instanceof TaskRowHolder) {
                cancelPop(((TaskRowHolder) h).cb);
            }
            h.root.setClipBounds(null);
            if (h.boundTaskId != null) {
                if (rowViews.get(h.boundTaskId) == h.boundRowView) {
                    rowViews.remove(h.boundTaskId);
                    boxes.remove(h.boundTaskId);
                }
                h.boundTaskId = null;
                h.boundRowView = null;
            }
        }

        @Override
        public void onBindViewHolder(@NonNull RowHolder h, int position) {
            Row row = rows.get(position);
            Context ctx = h.root.getContext();
            cancelFade(h);
            // Clean up any prior task registration before rebinding this recycled holder.
            if (h.boundTaskId != null && !h.boundTaskId.equals(row.taskId)) {
                if (rowViews.get(h.boundTaskId) == h.boundRowView) {
                    rowViews.remove(h.boundTaskId);
                    boxes.remove(h.boundTaskId);
                }
            }
            h.root.setTag(null);
            h.boundTaskId = row.taskId;
            h.boundRowView = null;
            h.root.setAlpha(1f);
            // A row that was held or collapsed is drawn at rest again, whatever its animation had reached.
            h.root.setClipBounds(null);
            h.root.setScaleX(1f);
            h.root.setScaleY(1f);
            h.root.setTranslationY(0f);
            if (togglingOpen && row.listId.equals(togglingList) && inCompletedSection(position)
                    && android.os.SystemClock.uptimeMillis() - toggleAt < 200) {
                // The rows fade in and drift down just behind the opening height.
                h.root.setTag(REVEAL_TAG);
                h.root.setAlpha(0f);
                h.root.setTranslationY(-UiStyle.dp(ctx, 8));
                startFade(h, 1f, 0f, 40, 260, COMPLETED_OPEN);
            }

            if (h instanceof SlotRowHolder) {
                SlotRowHolder sh = (SlotRowHolder) h;
                // The card of the tasks beside it, or, with none, the page, a gap where the card will be.
                if (row.firstInGroup && row.lastInGroup) {
                    sh.slot.setBackgroundColor(palette.page);
                } else {
                    boolean roundTop = row.firstInGroup;
                    sh.slot.setBackground(UiStyle.cardSliceBox(ctx, palette, palette.surface, roundTop, row.lastInGroup));
                }
                int targetH = Math.max(UiStyle.dp(ctx, 48), row.completedCount);
                int gap = row.topGap ? UiStyle.dp(ctx, 8) : 0;
                if (sh.slotLp.height != targetH || sh.slotLp.topMargin != gap) {
                    sh.slotLp.height = targetH;
                    sh.slotLp.topMargin = gap;
                    sh.slot.setLayoutParams(sh.slotLp);
                }
            } else if (h instanceof EmptyRowHolder) {
                EmptyRowHolder eh = (EmptyRowHolder) h;
                eh.empty.setText(row.title);
                eh.empty.setTypeface(fonts.regular);
                eh.empty.setTextColor(palette.muted);
            } else if (h instanceof NoteRowHolder) {
                bindNoteCard(ctx, (NoteRowHolder) h, row);
            } else if (h instanceof CompletedHeaderHolder) {
                bindCompletedHeader(ctx, (CompletedHeaderHolder) h, row);
            } else if (h instanceof ShowMoreHolder) {
                ShowMoreHolder mh = (ShowMoreHolder) h;
                mh.more.setText(row.title);
                mh.more.setTypeface(fonts.regular);
                mh.more.setTextColor(palette.muted);
                mh.more.setBackground(UiStyle.interactiveCardSlice(ctx, palette, palette.surface, false, true));
                int padL = UiStyle.dp(ctx, tabletMode ? 54 : 49);
                int padR = UiStyle.dp(ctx, tabletMode ? 17 : 12);
                if (mh.more.getPaddingLeft() != padL || mh.more.getPaddingRight() != padR) {
                    mh.more.setPadding(padL, 0, padR, 0);
                }
                mh.more.setOnClickListener(v -> {
                    completedShown.put(row.listId, row.completedCount + COMPLETED_BATCH);
                    rebuild();
                });
            } else if (h instanceof TaskRowHolder) {
                bindTaskRow(ctx, (TaskRowHolder) h, row);
            }
        }

        private void bindTaskRow(Context ctx, TaskRowHolder h, Row row) {
            LinearLayout slice = h.slice;
            cancelGlow(slice);
            slice.setClipToPadding(true);
            h.cb.animate().cancel();
            h.cb.setTranslationX(0f);
            h.textCol.animate().cancel();
            h.textCol.setTranslationX(0f);
            boolean roundTop = row.firstInGroup;
            slice.setBackground(UiStyle.interactiveCardSlice(ctx, palette, palette.surface, roundTop, row.lastInGroup));
            int padTop = UiStyle.dp(ctx, row.firstInGroup ? 10 : 2);
            int padBot = UiStyle.dp(ctx, row.lastInGroup ? 10 : 2);
            int padStart = UiStyle.dp(ctx, tabletMode ? (row.isSubtask ? 43 : 6) : (row.isSubtask ? 38 : 1));
            int padEnd = UiStyle.dp(ctx, tabletMode ? 17 : 12);
            if (slice.getPaddingLeft() != padStart || slice.getPaddingTop() != padTop
                    || slice.getPaddingRight() != padEnd || slice.getPaddingBottom() != padBot) {
                slice.setPadding(padStart, padTop, padEnd, padBot);
            }
            int topMargin = row.topGap ? UiStyle.dp(ctx, 8) : 0;
            if (h.sliceLp.topMargin != topMargin) {
                h.sliceLp.topMargin = topMargin;
                slice.setLayoutParams(h.sliceLp);
            }

            TaskCheckboxView cb = h.cb;
            cb.setSubtask(row.isSubtask);
            cancelSyncCue(slice);
            cancelPop(cb);
            cb.bind(row.done, palette, row.isViewer, hapticsEnabled);
            boxes.put(row.taskId, cb);
            rowViews.put(row.taskId, slice);
            h.boundRowView = slice;
            if (addedTasks.contains(row.taskId)) {
                slice.post(() -> {
                    if (!row.taskId.equals(h.boundTaskId) || !slice.isAttachedToWindow()) return;
                    if (addedTasks.remove(row.taskId)) playAdded(row.taskId, slice, cb);
                });
            } else {
                resumeAdded(row.taskId, slice);
                if (syncedTasks.contains(row.taskId)) {
                    slice.post(() -> {
                        if (!row.taskId.equals(h.boundTaskId) || !slice.isAttachedToWindow()) return;
                        if (syncedTasks.remove(row.taskId)) playSyncCue(slice);
                    });
                }
            }
            if (!row.isViewer) {
                cb.setOnClickListener(v -> {
                    boolean completing = !cb.isChecked();
                    long lastTick = 0;
                    if (completing) {
                        if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.CONFIRM);
                        cb.playCompletion(0);
                        glowRow(slice, 0);
                        lastTick = cascadeSubtasks(row);
                    } else {
                        cb.playReopen();
                    }
                    listener.onToggleTask(row.taskId, completing, lastTick);
                });
            } else {
                cb.setOnClickListener(null);
                cb.setClickable(false);
            }

            String primary = !row.title.isEmpty() ? row.title
                    : (row.images != null && row.images.length() > 0 ? "" : row.details);
            if (!primary.isEmpty()) {
                h.title.setVisibility(View.VISIBLE);
                h.title.setTypeface(fonts.regular);
                h.title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
                h.title.setPlainText(primary);
                android.graphics.Paint.FontMetrics fm = h.title.getPaint().getFontMetrics();
                float content = fm.descent - fm.ascent;
                float pitch = Math.max(UiStyle.dp(ctx, 22), content);
                h.title.setLineSpacing(pitch - content, 1f);
                int colTop = Math.max(0, Math.round(UiStyle.dp(ctx, 22) - UiStyle.capCenterFromTop(h.title.getPaint())));
                int colBot = UiStyle.dp(ctx, 10);
                if (h.textCol.getPaddingTop() != colTop || h.textCol.getPaddingBottom() != colBot) {
                    h.textCol.setPadding(0, colTop, 0, colBot);
                }
                h.title.setTextColor(palette.foreground);
                h.title.setTag(!row.title.isEmpty() ? UiStyle.PART_TITLE : null);
            } else {
                h.title.setVisibility(View.GONE);
                int colPad = UiStyle.dp(ctx, 10);
                if (h.textCol.getPaddingTop() != colPad || h.textCol.getPaddingBottom() != colPad) {
                    h.textCol.setPadding(0, colPad, 0, colPad);
                }
            }

            if (!row.details.isEmpty() && !row.title.isEmpty()) {
                h.det.setVisibility(View.VISIBLE);
                h.det.setTypeface(fonts.regular);
                h.det.setPlainText(formatBullets(row.details));
                h.det.setTextColor(palette.detailInk);
                int detTop = UiStyle.dp(ctx, tabletMode ? 8 : 6);
                LinearLayout.LayoutParams dlp = (LinearLayout.LayoutParams) h.det.getLayoutParams();
                if (dlp.topMargin != detTop) {
                    dlp.topMargin = detTop;
                    h.det.setLayoutParams(dlp);
                }
            } else {
                h.det.setVisibility(View.GONE);
            }

            if (row.images != null && row.images.length() > 0) {
                float imgAlpha = row.done ? 0.6f : 1f;
                String imgKey = row.taskId + "|" + row.listSharedId + "|" + imageIds(row.images) + "|" + palette.card;
                h.imageSlot.setVisibility(View.VISIBLE);
                if (!imgKey.equals(h.boundImageKey)) {
                    h.boundImageKey = imgKey;
                    h.imageSlot.removeAllViews();
                    h.imageSlot.addView(buildImageStrip(ctx, row.listSharedId, row.images, UiStyle.dp(ctx, 66), imgAlpha, 6));
                } else if (h.imageSlot.getChildCount() > 0) {
                    h.imageSlot.getChildAt(0).setAlpha(imgAlpha);
                }
            } else {
                if (h.boundImageKey != null) {
                    h.boundImageKey = null;
                    h.imageSlot.removeAllViews();
                }
                h.imageSlot.setVisibility(View.GONE);
            }

            h.links.bind(ctx, row);
            h.reminder.bind(ctx, row);

            UiStyle.applyCardHiddenState(row.taskId, slice);
            slice.setOnClickListener(v -> {
                UiStyle.noteCard(v, row.taskId);
                listener.onOpenItem(row.listId, row.taskId, false);
            });
            bindReorderAccessibility(slice, row);
        }

        private void bindNoteCard(Context ctx, NoteRowHolder h, Row row) {
            LinearLayout card = h.card;
            cancelGlow(card);
            cancelSyncCue(card);
            card.setBackground(UiStyle.interactiveCardSlice(ctx, palette, palette.surface, true, true));
            card.setElevation(UiStyle.dp(ctx, palette.surfaceStyle.cardElevationDp));
            int topMargin = row.topGap ? UiStyle.dp(ctx, 8) : 0;
            if (h.cardLp.topMargin != topMargin) {
                h.cardLp.topMargin = topMargin;
                card.setLayoutParams(h.cardLp);
            }
            // A note just saved from its sheet glows as a new task does (markAddedTasks applies to every card).
            rowViews.put(row.taskId, card);
            h.boundRowView = card;
            if (addedTasks.contains(row.taskId)) {
                card.post(() -> {
                    if (!row.taskId.equals(h.boundTaskId) || !card.isAttachedToWindow()) return;
                    if (addedTasks.remove(row.taskId)) playAdded(row.taskId, card, null);
                });
            } else {
                resumeAdded(row.taskId, card);
                if (syncedTasks.contains(row.taskId)) {
                    card.post(() -> {
                        if (!row.taskId.equals(h.boundTaskId) || !card.isAttachedToWindow()) return;
                        if (syncedTasks.remove(row.taskId)) playSyncCue(card);
                    });
                }
            }

            boolean hasImages = row.images != null && row.images.length() > 0;
            // A note with only a title (no description or images) stays at regular weight so quick notes don't
            // become a wall of bold text; adding a description or image promotes the title back to a bold heading.
            boolean titleOnly = !row.title.isEmpty() && row.details.isEmpty() && !hasImages;
            if (!row.title.isEmpty()) {
                h.title.setVisibility(View.VISIBLE);
                h.title.setTypeface(titleOnly ? fonts.regular : fonts.bold);
                h.title.setPlainText(row.title);
                h.title.setTextColor(palette.foreground);
            } else {
                h.title.setVisibility(View.GONE);
            }

            if (!row.details.isEmpty()) {
                h.body.setVisibility(View.VISIBLE);
                h.body.setTypeface(fonts.regular);
                // With no title the text names the note, in the title's ink.
                boolean promoted = row.title.isEmpty();
                int bodyColor = promoted ? palette.foreground : palette.detailInk;
                Integer lines = noteLines.get(row.taskId);
                boolean unclamped = lines != null && lines < 0;
                String formatted = formatBullets(row.details);
                h.body.setPlainText(unclamped ? formatted : formatted.replaceAll("\\n{2,}", "\n"));
                h.body.setMaxLines(lines == null ? 6 : unclamped ? Integer.MAX_VALUE : lines);
                h.body.setTextColor(bodyColor);
                int bodyTop = promoted ? 0 : UiStyle.dp(ctx, 8);
                LinearLayout.LayoutParams blp = (LinearLayout.LayoutParams) h.body.getLayoutParams();
                if (blp.topMargin != bodyTop) {
                    blp.topMargin = bodyTop;
                    h.body.setLayoutParams(blp);
                }
                // A note with pictures keeps its text in its face: on the page the pictures sit above it.
                h.body.setTag((row.images == null || row.images.length() == 0) ? UiStyle.PART_TEXT : null);
            } else {
                h.body.setVisibility(View.GONE);
            }

            // A note that is only images wraps them evenly, with no room above for words.
            boolean onlyImages = row.images != null && row.images.length() > 0 && row.title.isEmpty() && row.details.isEmpty();
            int padSide = UiStyle.dp(ctx, tabletMode ? 17 : 12), padBlock = UiStyle.dp(ctx, onlyImages ? 12 : 16);
            if (card.getPaddingTop() != padBlock || card.getPaddingLeft() != padSide) {
                card.setPadding(padSide, padBlock, padSide, padBlock);
            }
            if (row.images != null && row.images.length() > 0) {
                int minStripPx = UiStyle.dp(ctx, 132);
                int capStripPx = Math.min(UiStyle.dp(ctx, 640),
                        Math.round(ctx.getResources().getDisplayMetrics().heightPixels * 0.7f));
                int stripMaxPx;
                if (row.images.length() == 1) {
                    Integer allocated = noteImageHeights.get(row.taskId);
                    stripMaxPx = allocated == null ? minStripPx : allocated < 0 ? capStripPx : allocated;
                } else {
                    stripMaxPx = minStripPx;
                }
                String imgKey = row.taskId + "|" + row.listSharedId + "|" + imageIds(row.images) + "|" + palette.card
                        + "|" + palette.surfaceStyle.radiusCardDp + "|" + onlyImages + "|" + stripMaxPx;
                h.imageSlot.setVisibility(View.VISIBLE);
                if (!imgKey.equals(h.boundImageKey)) {
                    h.boundImageKey = imgKey;
                    h.imageSlot.removeAllViews();
                    h.imageSlot.addView(buildImageStrip(ctx, row.listSharedId, row.images, stripMaxPx, 1f, onlyImages ? 0 : 6));
                }
            } else {
                if (h.boundImageKey != null) {
                    h.boundImageKey = null;
                    h.imageSlot.removeAllViews();
                }
                h.imageSlot.setVisibility(View.GONE);
            }

            h.links.bind(ctx, row);
            h.reminder.bind(ctx, row);

            UiStyle.applyCardHiddenState(row.taskId, card);
            card.setOnClickListener(v -> {
                UiStyle.noteCard(v, row.taskId);
                listener.onOpenItem(row.listId, row.taskId, true);
            });
            bindReorderAccessibility(card, row);
        }

        private void computeCanMove(List<Row> list) {
            for (Row r : list) {
                r.canMoveUp = false;
                r.canMoveDown = false;
            }
            if (currentList == null || !"manual".equals(TaskOrder.sortOrderOf(currentList))) return;
            Row prevTop = null;
            Row prevSub = null;
            for (int i = 0; i < list.size(); i++) {
                Row r = list.get(i);
                if (r.isViewer) continue;
                if (!r.isSubtask) {
                    prevSub = null;
                    if (!r.done && (r.type == ITEM_TASK || r.type == ITEM_NOTE)) {
                        if (prevTop != null) {
                            prevTop.canMoveDown = true;
                            r.canMoveUp = true;
                        }
                        prevTop = r;
                    }
                } else if (!r.done && r.type == ITEM_TASK) {
                    if (prevSub != null) {
                        prevSub.canMoveDown = true;
                        r.canMoveUp = true;
                    }
                    prevSub = r;
                }
            }
        }

        private void moveTaskByAccessibility(String taskId, int delta) {
            if (!"manual".equals(TaskOrder.sortOrderOf(currentList))) return;
            int rowPos = -1;
            for (int i = 0; i < rows.size(); i++) {
                if (taskId.equals(rows.get(i).taskId)) {
                    rowPos = i;
                    break;
                }
            }
            if (rowPos < 0) return;
            Row row = rows.get(rowPos);
            if (row.isViewer || row.done || (row.type != ITEM_TASK && row.type != ITEM_NOTE)) return;
            List<Row> siblings = new ArrayList<>();
            int idx = -1;
            String parentId = "";
            if (row.isSubtask) {
                int parentPos = rowPos - 1;
                while (parentPos >= 0 && rows.get(parentPos).isSubtask) parentPos--;
                if (parentPos >= 0) parentId = rows.get(parentPos).taskId;
                for (int i = parentPos + 1; i < rows.size(); i++) {
                    Row r = rows.get(i);
                    if (!r.isSubtask) break;
                    if (r.done || r.type != ITEM_TASK) continue;
                    if (row.taskId.equals(r.taskId)) idx = siblings.size();
                    siblings.add(r);
                }
            } else {
                for (Row r : rows) {
                    if (r.done || r.isSubtask || (r.type != ITEM_TASK && r.type != ITEM_NOTE)) continue;
                    if (row.taskId.equals(r.taskId)) idx = siblings.size();
                    siblings.add(r);
                }
            }
            int target = idx + delta;
            if (idx < 0 || target < 0 || target >= siblings.size()) return;
            String parentArg = row.type == ITEM_TASK ? (row.isSubtask ? parentId : "") : null;
            if (delta < 0) {
                String afterId = idx >= 2 ? siblings.get(idx - 2).taskId : null;
                listener.onReorderTask(row.taskId, row.listId, afterId, idx == 1, parentArg);
            } else {
                listener.onReorderTask(row.taskId, row.listId, siblings.get(idx + 1).taskId, false, parentArg);
            }
        }

        private void bindReorderAccessibility(View view, Row row) {
            boolean canUp = row.canMoveUp;
            boolean canDown = row.canMoveDown;
            if (!canUp && !canDown) {
                UiStyle.setReorderAccessibilityActions(view, null, null, null);
                return;
            }
            String label = !row.title.isEmpty() ? row.title : row.details;
            String taskId = row.taskId;
            UiStyle.setReorderAccessibilityActions(
                    view,
                    label,
                    canUp ? () -> moveTaskByAccessibility(taskId, -1) : null,
                    canDown ? () -> moveTaskByAccessibility(taskId, 1) : null);
        }

        private void bindCompletedHeader(Context ctx, CompletedHeaderHolder h, Row row) {
            h.hdr.setBackground(UiStyle.interactiveCardSlice(ctx, palette, palette.surface, true, !row.completedExpanded));
            int padL = UiStyle.dp(ctx, tabletMode ? 16 : 11);
            int padR = UiStyle.dp(ctx, tabletMode ? 17 : 12);
            int padV = UiStyle.dp(ctx, 6);
            if (h.hdr.getPaddingLeft() != padL || h.hdr.getPaddingRight() != padR) {
                h.hdr.setPadding(padL, padV, padR, padV);
            }
            int topMargin = row.topGap ? UiStyle.dp(ctx, 8) : 0;
            if (h.hdrLp.topMargin != topMargin) {
                h.hdrLp.topMargin = topMargin;
                h.hdr.setLayoutParams(h.hdrLp);
            }
            h.chevron.bind(palette.quietIcon, row.completedExpanded);
            // A header redrawn mid-turn carries on turning from where the tapped one was.
            if (row.listId.equals(togglingList) && togglingOpen == row.completedExpanded) {
                h.chevron.turn(togglingOpen, toggleAt);
            }
            h.label.setText("Completed tasks (" + row.completedCount + ")");
            h.label.setTypeface(fonts.regular);
            h.label.setTextColor(palette.subtle);
            h.hdr.setOnClickListener(v -> {
                if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                Sounds.play(expandedCompleted.contains(row.listId) ? "completedClose" : "completedOpen");
                boolean opening = !expandedCompleted.contains(row.listId);
                h.chevron.turn(opening, android.os.SystemClock.uptimeMillis());
                toggleCompleted(row.listId);
            });
        }

        private View buildImageStrip(Context ctx, String listSharedId, JSONArray images, int maxHeightPx, float alpha, int topDp) {
            int total = images.length();
            // One image keeps its own shape until it would be taller than the crop. It is measured at that height
            // from the start, so the row doesn't settle a frame after it scrolls into view.
            JSONObject only = total == 1 ? images.optJSONObject(0) : null;
            double iw = only != null ? only.optDouble("width", 0) : 0, ih = only != null ? only.optDouble("height", 0) : 0;
            int max = maxHeightPx;
            LinearLayout strip = new LinearLayout(ctx) {
                @Override
                protected void onMeasure(int widthSpec, int heightSpec) {
                    int w = MeasureSpec.getSize(widthSpec);
                    if (iw > 0 && ih > 0 && w > 0) {
                        int h = (int) Math.min(max, Math.round(w * ih / iw));
                        heightSpec = MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY);
                    }
                    super.onMeasure(widthSpec, heightSpec);
                }
            };
            strip.setOrientation(LinearLayout.HORIZONTAL);
            strip.setAlpha(alpha);
            LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, maxHeightPx);
            slp.topMargin = UiStyle.dp(ctx, topDp);
            strip.setLayoutParams(slp);

            int shown = Math.min(total, 3);
            int gap = UiStyle.dp(ctx, 4);

            for (int i = 0; i < shown; i++) {
                JSONObject ref = images.optJSONObject(i);
                if (ref == null) continue;
                String cacheKey = listSharedId + ":" + ref.optString("id");

                FrameLayout tile = new FrameLayout(ctx);
                float cardR = UiStyle.dp(ctx, palette.surfaceStyle.radiusCardDp);
                tile.setBackground(UiStyle.surfaceBox(palette.card, 0, 0, 0, cardR));
                if (cardR > 0f) tile.setClipToOutline(true);
                ImageView iv = new ImageView(ctx);
                iv.setScaleType(ImageView.ScaleType.CENTER_CROP);
                tile.addView(iv, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

                final int thumbPx = Math.max(maxHeightPx, UiStyle.dp(ctx, 160));
                final String thumbKey = cacheKey + "@" + thumbPx;
                Bitmap cached = ImageRepository.getBitmap(thumbKey);
                if (cached != null) {
                    iv.setImageBitmap(cached);
                } else {
                    iv.setTag(thumbKey);
                    listener.loadImageAsync(listSharedId, ref, bytes -> {
                        if (bytes == null || bytes.length == 0) {
                            mainHandler.post(() -> {
                                if (!thumbKey.equals(iv.getTag())) return;
                                android.graphics.drawable.GradientDrawable missing = new android.graphics.drawable.GradientDrawable();
                                missing.setColor(palette.card);
                                missing.setCornerRadius(cardR);
                                missing.setStroke(UiStyle.dp(ctx, 1), palette.line, UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 3));
                                tile.setBackground(missing);
                            });
                            return;
                        }
                        if (!thumbKey.equals(iv.getTag())) return;
                        ImageRepository.runDecode(() -> {
                            Bitmap bmp = ImageShrinker.decodeSampled(bytes, thumbPx);
                            if (bmp == null) return;
                            ImageRepository.putBitmap(thumbKey, bmp);
                            mainHandler.post(() -> {
                                if (thumbKey.equals(iv.getTag())) {
                                    if (android.animation.ValueAnimator.areAnimatorsEnabled()) {
                                        iv.setAlpha(0f);
                                        iv.setImageBitmap(bmp);
                                        iv.animate().alpha(1f).setDuration(320).setInterpolator(CSS_EASE_OUT).start();
                                    } else {
                                        iv.setImageBitmap(bmp);
                                    }
                                }
                            });
                        });
                    });
                }

                if (i == 2 && total > 3) {
                    TextView more = new TextView(ctx);
                    more.setText("+" + (total - 3));
                    more.setTypeface(fonts.semiBold);
                    more.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
                    more.setTextColor(0xFFFFFFFF);
                    more.setGravity(Gravity.CENTER);
                    more.setBackgroundColor(0x80000000);
                    tile.addView(more, new FrameLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                }

                // A tap goes to the card, which opens the item; a tap on the image there shows it whole.
                LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f);
                if (i > 0) tlp.leftMargin = gap;
                strip.addView(tile, tlp);
            }
            return strip;
        }

        private String formatBullets(String text) {
            if (text == null || text.isEmpty()) return "";
            String[] lines = text.split("\n", -1);
            StringBuilder sb = new StringBuilder(text.length());
            for (int i = 0; i < lines.length; i++) {
                if (i > 0) sb.append('\n');
                String line = lines[i];
                if (line.startsWith("- ") || line.startsWith("* ")) {
                    sb.append("• ").append(line.substring(2));
                } else {
                    sb.append(line);
                }
            }
            return sb.toString();
        }

        /** Where the finger held the card being dragged, from its top left. */
        float touchOffX, touchOffY;

        boolean isDraggable(int pos) {
            if (pos < 0 || pos >= rows.size()) return false;
            Row r = rows.get(pos);
            return (r.type == ITEM_TASK || r.type == ITEM_NOTE) && (!r.done || r.type == ITEM_TASK) && !r.isViewer
                    && !doneWithSubtasks(pos) && !isSorted();
        }

        // A sorted list places its items itself, so none is put in place by hand (app.js isSortedList).
        private boolean isSorted() {
            return !"manual".equals(TaskOrder.sortOrderOf(currentList));
        }

        // A completed parent stays in Completed with its subtasks; reopening it alone would split them.
        private boolean doneWithSubtasks(int pos) {
            Row r = rows.get(pos);
            return r.done && !r.isSubtask && pos + 1 < rows.size() && rows.get(pos + 1).type == ITEM_TASK
                    && rows.get(pos + 1).isSubtask;
        }

        ItemTouchHelper createDragHelper() {
            return new ItemTouchHelper(new ItemTouchHelper.SimpleCallback(
                    ItemTouchHelper.UP | ItemTouchHelper.DOWN, 0) {
                @Override public boolean isLongPressDragEnabled() { return false; }

                private int dragFrom = -1;
                private int dragTo = -1;
                private Row dragRow;
                // task-drag.js: a task dragged 40px right nests under the task above, 20px left comes out to the top.
                private float dragDx;
                private String origParent;
                private String targetParent;
                // task-drag.js: the lifted card follows the finger both ways; the slot keeps its place and indent.
                // Let go, the card glides from where the finger left it to the indent it lands at, taking that
                // indent's shape on the way, in 160ms (settleDragGhost, TASK_LAYOUT_MOTION).
                private long landStart = -1;
                private boolean landNests;
                private float landFromX, landGoalX, landShapeFrom, landShapeTo;
                // How much the card has a subtask's shape (.task-drag-ghost[data-parent-task]): 0, a top-level
                // task's, the card's full width; 1, a subtask's, starting at its check.
                private float shape;
                private int shownCut = -1;
                private final Paint outlinePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
                private final Paint fadePaint = new Paint();
                private int fadeColor;
                private float fadeHeight;
                private final Paint badgeBgPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
                private final Paint badgeTextPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
                private android.animation.ObjectAnimator scaleSettle;
                // Tall cards compact to 112dp during drag (when taller than 136dp) so target slots stay visible.
                private boolean dragCompact;
                private int origHeight = ViewGroup.LayoutParams.WRAP_CONTENT;
                private float compactOffsetY;
                private long compactStart = -1;
                private float curCompactOffsetY;
                private float landFromOffsetY;
                // A parent's subtasks fold into a +N badge while dragging and come back where it lands.
                private final List<Row> carried = new ArrayList<>();
                // The other list whose tab the finger is over.
                private String overTab;
                // .task-drop-nesting-arrow: shown, in muted, at the parent's check column while a sideways drag nests.
                private NoticasIcons.IconView nestArrow;
                private final Paint slotPaint = new Paint();
                // When the arrow began to show, or -1 while it is hidden; and where it was last drawn.
                private long arrowStart = -1;
                private float arrowLeft, arrowTop;
                private View draggedView;
                private boolean handedOff;
                private boolean cancelled;

                // The row, compacted if tall and badged if carrying subtasks, drawn as the activity's floating card.
                private Carry doHandOff() {
                    if (dragRow == null || draggedView == null || dragRow.done || handedOff) return null;
                    View v = draggedView;
                    int w = v.getWidth(), h = v.getHeight();
                    if (w <= 0 || h <= 0) return null;
                    android.graphics.Bitmap shot = android.graphics.Bitmap.createBitmap(w, h, android.graphics.Bitmap.Config.ARGB_8888);
                    Canvas c = new Canvas(shot);
                    // A subtask's card starts at its check: what applyShape cuts off the row stays off its picture.
                    int save = c.save();
                    if (v.getClipBounds() != null) c.clipRect(v.getClipBounds());
                    v.draw(c);
                    c.restoreToCount(save);
                    Context ctx = v.getContext();
                    drawCardChrome(c, ctx, Math.max(0, shownCut), faceTop(v), w, h, 1f);
                    Carry carry = new Carry();
                    carry.taskId = dragRow.taskId;
                    carry.listId = dragRow.listId;
                    carry.note = dragRow.type == ITEM_NOTE;
                    carry.shot = shot;
                    carry.offX = touchOffX;
                    carry.offY = dragCompact ? Math.min(touchOffY, Math.max(UiStyle.dp(ctx, 24), h / 2f)) : touchOffY;
                    carry.height = h;
                    handedOff = true;
                    v.setAlpha(0f);
                    return carry;
                }

                private boolean isOpenTask(int i) {
                    return i >= 0 && i < rows.size() && rows.get(i).type == ITEM_TASK && !rows.get(i).done;
                }

                // The top-level task a row belongs to: itself, or the parent above a subtask.
                private String rootOf(int i) {
                    for (int k = i; k >= 0; k--) {
                        Row r = rows.get(k);
                        if (r == dragRow) continue;
                        if (r.type != ITEM_TASK) return null;
                        if (!r.isSubtask) return r.taskId;
                    }
                    return null;
                }

                private String computeTarget(int at, Context ctx) {
                    if (dragRow == null || dragRow.type != ITEM_TASK || !carried.isEmpty()) return null;
                    String root = isOpenTask(at - 1) && rows.get(at - 1).listId.equals(dragRow.listId) ? rootOf(at - 1) : null;
                    if (root == null || root.equals(dragRow.taskId)) return null;
                    boolean belowInGroup = isOpenTask(at + 1) && rows.get(at + 1).isSubtask && root.equals(rootOf(at + 1));
                    float distance = UiStyle.dp(ctx, dragDx > 0 ? 40 : 20);
                    int indent = Math.abs(dragDx) < distance ? 0 : (dragDx > 0 ? 1 : -1);
                    return belowInGroup || indent > 0 || (indent == 0 && root.equals(origParent)) ? root : null;
                }

                @Override
                public int getMovementFlags(@NonNull RecyclerView rv, @NonNull RecyclerView.ViewHolder vh) {
                    int pos = vh.getAdapterPosition();
                    if (pos < 0 || pos >= rows.size()) return 0;
                    Row r = rows.get(pos);
                    if ((r.type != ITEM_TASK && r.type != ITEM_NOTE) || r.isViewer || isSorted()) return 0;
                    if (r.done && (r.type != ITEM_TASK || doneWithSubtasks(pos))) return 0;
                    // Open tasks and notes can move sideways (to nest a task, or carry either to another list).
                    int sideways = !r.done ? ItemTouchHelper.LEFT | ItemTouchHelper.RIGHT : 0;
                    return makeMovementFlags(ItemTouchHelper.UP | ItemTouchHelper.DOWN | sideways, 0);
                }

                @Override
                public RecyclerView.ViewHolder chooseDropTarget(@NonNull RecyclerView.ViewHolder selected,
                                                                @NonNull List<RecyclerView.ViewHolder> dropTargets,
                                                                int curX, int curY) {
                    return super.chooseDropTarget(selected, dropTargets, curX, curY + Math.round(curCompactOffsetY));
                }

                @Override
                public void onSelectedChanged(RecyclerView.ViewHolder viewHolder, int actionState) {
                    super.onSelectedChanged(viewHolder, actionState);
                    if (actionState == ItemTouchHelper.ACTION_STATE_DRAG && viewHolder != null) {
                        dragging = true;
                        // The held row lifts like the web's drag ghost: a 2px accent outline at its own size, over the others.
                        View v = viewHolder.itemView;
                        if (hapticsEnabled) v.performHapticFeedback(UiStyle.haptic("pickup"));
                        int pos = viewHolder.getAdapterPosition();
                        dragRow = pos >= 0 && pos < rows.size() ? rows.get(pos) : null;
                        draggedView = v;
                        handedOff = false;
                        cancelled = false;
                        handOff = this::doHandOff;
                        cancelDrag = () -> cancelled = true;
                        dragDx = 0;
                        landStart = -1;
                        arrowStart = -1;
                        shownCut = -1;
                        shape = dragRow != null && dragRow.isSubtask ? 1f : 0f;
                        applyShape(v);
                        origParent = dragRow != null && dragRow.isSubtask ? rootOf(pos) : null;
                        targetParent = origParent;
                        carried.clear();
                        dragCompact = false;
                        compactOffsetY = 0f;
                        curCompactOffsetY = 0f;
                        compactStart = -1;
                        Context ctx = v.getContext();
                        int ft = faceTop(v);
                        int faceH = v.getHeight() - ft;
                        int compactFaceH = UiStyle.dp(ctx, 112);
                        if (faceH > UiStyle.dp(ctx, 136) && v.getLayoutParams() != null) {
                            dragCompact = true;
                            origHeight = v.getLayoutParams().height;
                            int compactTotalH = ft + compactFaceH;
                            v.getLayoutParams().height = compactTotalH;
                            v.requestLayout();
                            float targetOffY = Math.min(touchOffY, Math.max(UiStyle.dp(ctx, 24), compactTotalH / 2f));
                            compactOffsetY = Math.max(0f, touchOffY - targetOffY);
                            compactStart = android.view.animation.AnimationUtils.currentAnimationTimeMillis();
                        }
                        if (dragRow != null && dragRow.type == ITEM_TASK && !dragRow.isSubtask && !dragRow.done
                                && v.getParent() instanceof RecyclerView) {
                            int n = 0;
                            while (pos + 1 + n < rows.size() && rows.get(pos + 1 + n).type == ITEM_TASK
                                    && rows.get(pos + 1 + n).isSubtask) {
                                carried.add(rows.get(pos + 1 + n));
                                n++;
                            }
                            if (n > 0) {
                                rows.subList(pos + 1, pos + 1 + n).clear();
                                notifyItemRangeRemoved(pos + 1, n);
                            }
                        }
                        if (v.getParent() instanceof RecyclerView) {
                            syncCardCorners((RecyclerView) v.getParent(), v, !carried.isEmpty());
                        }
                    }
                }

                @Override
                public void onChildDraw(@NonNull Canvas c, @NonNull RecyclerView rv, @NonNull RecyclerView.ViewHolder vh,
                                        float dX, float dY, int actionState, boolean isActive) {
                    if (actionState == ItemTouchHelper.ACTION_STATE_DRAG && dragRow != null && !isActive
                            && !handedOff) {
                        // Let go, the card glides into the indent it lands at, a subtask's or the top level's, not the
                        // one it was picked up at, so the list drawn again afterwards doesn't move it.
                        Context ctx = rv.getContext();
                        View v = vh.itemView;
                        long now = android.view.animation.AnimationUtils.currentAnimationTimeMillis();
                        if (landStart < 0) {
                            landStart = now;
                            landFromX = dragDx;
                            landFromOffsetY = curCompactOffsetY;
                            float indent = UiStyle.dp(ctx, 38);
                            boolean nested = !cancelled && targetParent != null;
                            landNests = nested && !targetParent.equals(origParent);
                            landGoalX = cancelled ? 0f : (nested ? indent : 0) - (dragRow.isSubtask ? indent : 0);
                            landShapeFrom = shape;
                            landShapeTo = cancelled ? (dragRow.isSubtask ? 1f : 0f) : (nested ? 1f : 0f);
                            // Only a drop that nests keeps the arrow through the landing.
                            if (!landNests) arrowStart = -1;
                            // The lift settles as it lands, as the web's ghost scales down on its way into the slot.
                            settleScale(v);
                        }
                        float f = Math.min(1f, (now - landStart) / 160f);
                        float e = LANDING.getInterpolation(f);
                        shape = landShapeFrom + (landShapeTo - landShapeFrom) * e;
                        applyShape(v);
                        if (f < 1f) rv.postInvalidateOnAnimation();
                        fillCard(c, rv);
                        drawSlot(c, vh.itemView);
                        float landOffY = landFromOffsetY * (1f - e);
                        super.onChildDraw(c, rv, vh, landFromX + (landGoalX - landFromX) * e, dY + landOffY, actionState, isActive);
                        return;
                    }
                    if (actionState != ItemTouchHelper.ACTION_STATE_DRAG || dragRow == null || !isActive) {
                        super.onChildDraw(c, rv, vh, dX, dY, actionState, isActive);
                        return;
                    }
                    Context ctx = rv.getContext();
                    dragDx = dX;
                    curCompactOffsetY = 0f;
                    if (dragCompact && compactOffsetY > 0f && compactStart >= 0) {
                        long now = android.view.animation.AnimationUtils.currentAnimationTimeMillis();
                        float cf = Math.min(1f, (now - compactStart) / 160f);
                        curCompactOffsetY = compactOffsetY * EASE.getInterpolation(cf);
                        if (cf < 1f) rv.postInvalidateOnAnimation();
                    }
                    int[] at0 = new int[2];
                    rv.getLocationOnScreen(at0);
                    float fingerX = at0[0] + vh.itemView.getLeft() + dX + touchOffX;
                    float fingerY = at0[1] + vh.itemView.getTop() + dY + touchOffY;
                    String tab = listener.dragOverListTab(fingerX, fingerY, dragRow.listId);
                    if (!java.util.Objects.equals(tab, overTab)) {
                        overTab = tab;
                        if (tab != null && hapticsEnabled) rv.performHapticFeedback(UiStyle.haptic("slot"));
                    }
                    int at = vh.getAdapterPosition();
                    if (at >= 0) {
                        String t = computeTarget(at, ctx);
                        if (!java.util.Objects.equals(t, targetParent)) {
                            targetParent = t;
                            if (hapticsEnabled) rv.performHapticFeedback(UiStyle.haptic("slot"));
                        }
                    }
                    // .task-drop-placeholder: the slot it will land in shows the card it will be part of, or, where no
                    // other task shares that card, the page, a gap where the card will be (.task-drop-alone).
                    fillCard(c, rv);
                    drawSlot(c, vh.itemView);
                    // The card stays under the finger, sideways too, and keeps the shape it was picked up with until
                    // it lands; the arrow in the slot shows where it will nest.
                    super.onChildDraw(c, rv, vh, dX, dY + curCompactOffsetY, actionState, isActive);
                }

                // The card's left edge, a subtask's at its check or a top-level task's at the card's edge, clips the
                // row and its outline.
                private void applyShape(View v) {
                    if (dragRow == null || dragRow.type != ITEM_TASK) return;
                    View cb = v.findViewWithTag(UiStyle.PART_CHECK);
                    if (cb == null) return;
                    int cut = Math.max(0, Math.round(leftIn(v, cb) - UiStyle.dp(v.getContext(), 4) * (1f - shape)));
                    if (cut == shownCut && v.getWidth() > 0) return;
                    shownCut = cut;
                    v.setClipBounds(cut > 0 ? new android.graphics.Rect(cut, 0, v.getWidth(), v.getHeight()) : null);
                }

                private int leftIn(View root, View part) {
                    int x = 0;
                    for (View p = part; p != null && p != root; p = (View) p.getParent()) x += p.getLeft();
                    return x;
                }

                private int topIn(View root, View part) {
                    int y = 0;
                    for (View p = part; p != null && p != root; p = (View) p.getParent()) y += p.getTop();
                    return y;
                }

                private void settleScale(View v) {
                    if (scaleSettle != null && scaleSettle.isRunning()) return;
                    // Its own animator, so the row's move animation (view.animate()) can't cut the settle short.
                    scaleSettle = android.animation.ObjectAnimator.ofPropertyValuesHolder(v,
                            android.animation.PropertyValuesHolder.ofFloat(View.SCALE_X, 1f),
                            android.animation.PropertyValuesHolder.ofFloat(View.SCALE_Y, 1f));
                    scaleSettle.setDuration(160);
                    scaleSettle.setInterpolator(LANDING);
                    scaleSettle.start();
                }

                // .task-drop-nesting-arrow sits in the slot, in the top level's check column, level with the row's
                // check, whatever the indent of the row.
                private void placeArrow(View v, int size) {
                    Context ctx = v.getContext();
                    View face = v instanceof ViewGroup && ((ViewGroup) v).getChildCount() > 0 ? ((ViewGroup) v).getChildAt(0) : v;
                    View cb = v.findViewWithTag(UiStyle.PART_CHECK);
                    arrowLeft = v.getLeft() + leftIn(v, face) + UiStyle.dp(ctx, 4 + 20) - size / 2f;
                    arrowTop = cb != null ? v.getTop() + topIn(v, cb) + (cb.getHeight() - size) / 2f
                            : v.getTop() + (Math.min(v.getHeight(), UiStyle.dp(ctx, 48)) - size) / 2f;
                }

                private void drawArrow(Canvas c, Context ctx, float left, float top, float alpha) {
                    int size = UiStyle.dp(ctx, 22);
                    if (nestArrow == null) {
                        nestArrow = new NoticasIcons.IconView(ctx, "subtask", 22f, palette.muted);
                        nestArrow.measure(View.MeasureSpec.makeMeasureSpec(size, View.MeasureSpec.EXACTLY),
                                View.MeasureSpec.makeMeasureSpec(size, View.MeasureSpec.EXACTLY));
                        nestArrow.layout(0, 0, size, size);
                    }
                    int save = c.save();
                    c.translate(left, top);
                    c.saveLayerAlpha(0, 0, size, size, Math.round(255 * alpha));
                    nestArrow.draw(c);
                    c.restoreToCount(save);
                }

                // confirmNesting: dropped as a subtask, the arrow turns to ink, dips, and fades out in 420ms. It is drawn
                // over the window, as the list is drawn again, in a new view, while it plays.
                private void confirmNesting(RecyclerView rv, float listLeft, float listTop) {
                    Context ctx = rv.getContext();
                    View window = rv.getRootView();
                    int[] at = new int[2], origin = new int[2];
                    rv.getLocationInWindow(at);
                    window.getLocationInWindow(origin);
                    float left = listLeft + at[0] - origin[0], top = listTop + at[1] - origin[1];
                    int size = UiStyle.dp(ctx, 22);
                    NoticasIcons.IconView icon = new NoticasIcons.IconView(ctx, "subtask", 22f, palette.foreground);
                    icon.measure(View.MeasureSpec.makeMeasureSpec(size, View.MeasureSpec.EXACTLY),
                            View.MeasureSpec.makeMeasureSpec(size, View.MeasureSpec.EXACTLY));
                    icon.layout(0, 0, size, size);
                    float dip = UiStyle.dp(ctx, 3);
                    final float[] now = {1f, 0f, 1f};
                    android.graphics.drawable.Drawable mark = new android.graphics.drawable.Drawable() {
                        @Override public void draw(@NonNull Canvas c) {
                            int save = c.save();
                            c.translate(left, top + now[1]);
                            c.scale(now[0], now[0], size / 2f, size / 2f);
                            c.saveLayerAlpha(0, 0, size, size, Math.round(255 * now[2]));
                            icon.draw(c);
                            c.restoreToCount(save);
                        }
                        @Override public void setAlpha(int alpha) {}
                        @Override public void setColorFilter(android.graphics.ColorFilter filter) {}
                        @Override public int getOpacity() { return android.graphics.PixelFormat.TRANSLUCENT; }
                    };
                    mark.setBounds(0, 0, window.getWidth(), window.getHeight());
                    window.getOverlay().add(mark);
                    android.animation.ValueAnimator run = android.animation.ValueAnimator.ofFloat(0f, 1f);
                    run.setDuration(420);
                    run.setInterpolator(new android.view.animation.LinearInterpolator());
                    run.addUpdateListener(a -> {
                        float t = a.getAnimatedFraction();
                        float dipped;
                        if (t < .17f) dipped = CSS_EASE_OUT.getInterpolation(t / .17f);
                        else if (t < .46f) dipped = 1f - CSS_EASE_OUT.getInterpolation((t - .17f) / .29f);
                        else dipped = 0f;
                        now[0] = 1f - .12f * dipped;
                        now[1] = dip * dipped;
                        now[2] = t < .64f ? 1f : 1f - CSS_EASE_IN.getInterpolation((t - .64f) / .36f);
                        mark.invalidateSelf();
                    });
                    run.addListener(new android.animation.AnimatorListenerAdapter() {
                        @Override public void onAnimationEnd(android.animation.Animator a) {
                            window.getOverlay().remove(mark);
                        }
                    });
                    run.start();
                }

                // The rows making way slide apart for a moment; the card's surface stays under them, so the page
                // never shows through between them, as on the web, where the rows move inside the card.
                // Each card of tasks is filled on its own: the gaps around the notes between them stay the page's.
                // The slot under the lifted row, until the row has landed in it: the page over its face when no other
                // task shares its card, and otherwise the card fillCard has drawn.
                private void drawSlot(Canvas c, View item) {
                    if (dragRow == null || dragRow.type != ITEM_TASK) return;
                    RecyclerView rv = item.getParent() instanceof RecyclerView ? (RecyclerView) item.getParent() : null;
                    int at = rv != null ? rv.getChildAdapterPosition(item) : RecyclerView.NO_POSITION;
                    if (at == RecyclerView.NO_POSITION || sharesCard(at - 1) || sharesCard(at + 1)) return;
                    View face = item instanceof ViewGroup && ((ViewGroup) item).getChildCount() > 0
                            ? ((ViewGroup) item).getChildAt(0) : item;
                    slotPaint.setColor(palette.page);
                    float fl = face == item ? item.getLeft() : item.getLeft() + face.getLeft();
                    float ft = face == item ? item.getTop() : item.getTop() + face.getTop();
                    c.drawRect(fl, ft, fl + face.getWidth(), ft + face.getHeight(), slotPaint);
                }

                // Whether the row at `at` is a task on the slot's card: open or completed alike, in the same list.
                private boolean sharesCard(int at) {
                    if (at < 0 || at >= rows.size()) return false;
                    Row r = rows.get(at);
                    return r != dragRow && r.type == ITEM_TASK && r.done == dragRow.done && r.listId.equals(dragRow.listId);
                }

                private void fillCard(Canvas c, RecyclerView rv) {
                    if (dragRow == null || dragRow.type != ITEM_TASK) return;
                    Row held = dragRow;
                    fillCards(c, rv, r -> r.type == ITEM_TASK && r.done == held.done && r.listId.equals(held.listId), held, draggedView);
                }

                private int faceTop(View v) {
                    return v instanceof ViewGroup && ((ViewGroup) v).getChildCount() > 0
                            ? ((ViewGroup) v).getChildAt(0).getTop() : 0;
                }

                private void drawBottomFade(Canvas c, Context ctx, float left, float bottom, float right, int surfaceColor, float alpha) {
                    if (right <= left || alpha <= 0f) return;
                    float stroke = UiStyle.dp(ctx, 2);
                    float fadeH = UiStyle.dp(ctx, 24);
                    if (fadePaint.getShader() == null || fadeColor != surfaceColor || fadeHeight != fadeH) {
                        fadeColor = surfaceColor;
                        fadeHeight = fadeH;
                        fadePaint.setShader(new android.graphics.LinearGradient(
                                0f, 0f, 0f, fadeH,
                                androidx.core.graphics.ColorUtils.setAlphaComponent(surfaceColor, 0),
                                surfaceColor, android.graphics.Shader.TileMode.CLAMP));
                    }
                    fadePaint.setAlpha(Math.round(255f * Math.max(0f, Math.min(1f, alpha))));
                    int save = c.save();
                    c.translate(0f, bottom - stroke - fadeH);
                    c.drawRect(left + stroke, 0f, right - stroke, fadeH, fadePaint);
                    c.restoreToCount(save);
                }

                private void drawCardChrome(Canvas c, Context ctx, float left, float top, float right, float bottom, float alpha) {
                    if (dragCompact) {
                        drawBottomFade(c, ctx, left, bottom, right, palette.surface, alpha);
                    }
                    if (!carried.isEmpty()) drawCountBadge(c, ctx, right, top, bottom, carried.size(), dragCompact, alpha);
                    drawOutline(c, ctx, left, top, right, bottom, alpha);
                }

                // .task-drag-count: shows +N on a dragged parent carrying subtasks.
                private void drawCountBadge(Canvas c, Context ctx, float right, float top, float bottom, int count, boolean compact, float alpha) {
                    if (count <= 0 || alpha <= 0f) return;
                    int a = Math.round(255f * Math.max(0f, Math.min(1f, alpha)));
                    String text = "+" + count;
                    badgeTextPaint.setTypeface(fonts.bold);
                    badgeTextPaint.setTextSize(TypedValue.applyDimension(
                            TypedValue.COMPLEX_UNIT_SP, 12f, ctx.getResources().getDisplayMetrics()));
                    badgeTextPaint.setColor(androidx.core.graphics.ColorUtils.setAlphaComponent(palette.primaryInk, a));
                    badgeTextPaint.setTextAlign(Paint.Align.CENTER);
                    float padX = UiStyle.dp(ctx, 5);
                    float badgeH = UiStyle.dp(ctx, 20);
                    float badgeW = Math.max(badgeH, badgeTextPaint.measureText(text) + padX * 2f);
                    float badgeR = right - UiStyle.dp(ctx, 12);
                    float badgeL = badgeR - badgeW;
                    float badgeT = compact ? top + UiStyle.dp(ctx, 8) : top + (bottom - top - badgeH) / 2f;
                    float badgeB = badgeT + badgeH;
                    badgeBgPaint.setColor(androidx.core.graphics.ColorUtils.setAlphaComponent(palette.primaryFill, a));
                    float cr = UiStyle.dp(ctx, palette.surfaceStyle.radiusChipDp);
                    if (cr > 0f) c.drawRoundRect(badgeL, badgeT, badgeR, badgeB, cr, cr, badgeBgPaint);
                    else c.drawRect(badgeL, badgeT, badgeR, badgeB, badgeBgPaint);
                    Paint.FontMetrics fm = badgeTextPaint.getFontMetrics();
                    float baseline = (badgeT + badgeB) / 2f - (fm.ascent + fm.descent) / 2f;
                    c.drawText(text, (badgeL + badgeR) / 2f, baseline, badgeTextPaint);
                }

                // The lifted card's 2dp accent outline, starting at the card's left edge (a subtask's at its check).
                private void drawOutline(Canvas c, Context ctx, float left, float top, float right, float bottom, float alpha) {
                    if (right <= left || bottom <= top || alpha <= 0f) return;
                    float stroke = UiStyle.dp(ctx, 2);
                    float half = stroke / 2f;
                    float r = UiStyle.dp(ctx, palette.surfaceStyle.radiusCardDp);
                    outlinePaint.setStyle(Paint.Style.STROKE);
                    outlinePaint.setStrokeWidth(stroke);
                    outlinePaint.setColor(androidx.core.graphics.ColorUtils.setAlphaComponent(
                            palette.accent, Math.round(255f * Math.max(0f, Math.min(1f, alpha)))));
                    if (r > 0f) c.drawRoundRect(left + half, top + half, right - half, bottom - half, r, r, outlinePaint);
                    else c.drawRect(left + half, top + half, right - half, bottom - half, outlinePaint);
                }

                @Override
                public void onChildDrawOver(@NonNull Canvas c, @NonNull RecyclerView rv, RecyclerView.ViewHolder vh,
                                            float dX, float dY, int actionState, boolean isActive) {
                    super.onChildDrawOver(c, rv, vh, dX, dY, actionState, isActive);
                    if (actionState != ItemTouchHelper.ACTION_STATE_DRAG || vh == null) return;
                    View v = vh.itemView;
                    Context ctx = rv.getContext();
                    // Shown while a sideways drag nests, and through the landing of a drop that nests; it hides at
                    // once, as the web's transition runs only as it shows.
                    boolean nesting = landStart >= 0 ? arrowStart >= 0
                            : !cancelled && targetParent != null && dragDx >= UiStyle.dp(ctx, 40);
                    long now = android.view.animation.AnimationUtils.currentAnimationTimeMillis();
                    if (!nesting) arrowStart = -1;
                    else if (arrowStart < 0) arrowStart = now;
                    if (arrowStart >= 0) {
                        // Fades in over 150ms as it slides 4px in (--duration-fast, ease for opacity, --ease to move).
                        float f = Math.min(1f, (now - arrowStart) / 150f);
                        if (f < 1f) rv.postInvalidateOnAnimation();
                        placeArrow(v, UiStyle.dp(ctx, 22));
                        float slide = -UiStyle.dp(ctx, 4) * (1f - EASE.getInterpolation(f));
                        drawArrow(c, ctx, arrowLeft + slide, arrowTop, CSS_EASE.getInterpolation(f));
                    }
                    if (dragRow == null || handedOff) return;
                    float x = v.getLeft() + v.getTranslationX();
                    float top = v.getTop() + v.getTranslationY() + faceTop(v);
                    float bottom = v.getBottom() + v.getTranslationY();
                    float left = x + Math.max(0, shownCut);
                    float right = x + v.getWidth();
                    float outlineAlpha = 1f;
                    if (landStart >= 0) {
                        float lf = Math.min(1f, (now - landStart) / 150f);
                        outlineAlpha = 1f - EASE.getInterpolation(lf);
                        if (lf < 1f) rv.postInvalidateOnAnimation();
                    }
                    drawCardChrome(c, ctx, left, top, right, bottom, outlineAlpha);
                }

                @Override
                public boolean onMove(@NonNull RecyclerView rv, @NonNull RecyclerView.ViewHolder src,
                                      @NonNull RecyclerView.ViewHolder dst) {
                    if (handedOff || cancelled) return false;
                    int from = src.getAdapterPosition();
                    int to = dst.getAdapterPosition();
                    if (from < 0 || to < 0 || from >= rows.size() || to >= rows.size()) return false;
                    Row target = rows.get(to);
                    // A task can cross its list's Completed header, to be completed where it is let go, but only
                    // while the section is open: a collapsed one takes no drops, as its tasks are out of sight.
                    boolean crossing = target.type == ITEM_COMPLETED_HEADER && target.completedExpanded
                            && dragRow != null && dragRow.type == ITEM_TASK && Math.abs(to - from) == 1;
                    boolean amongDone = target.done && target.type == ITEM_TASK && dragRow != null && dragRow.done;
                    if (!crossing && !amongDone && ((target.type != ITEM_TASK && target.type != ITEM_NOTE) || target.done)) return false;
                    if (dragFrom == -1) dragFrom = from;
                    dragTo = to;
                    if (hapticsEnabled) rv.performHapticFeedback(UiStyle.haptic(crossing ? "step" : "slot"));
                    rows.add(to, rows.remove(from));
                    notifyItemMoved(from, to);
                    syncCardCorners(rv, draggedView, !carried.isEmpty());
                    return true;
                }

                @Override public void onSwiped(@NonNull RecyclerView.ViewHolder vh, int direction) {}

                // Handed off, the row doesn't glide back to its place: it is already the floating card.
                @Override
                public long getAnimationDuration(@NonNull RecyclerView rv, int type, float dx, float dy) {
                    if (handedOff) return 0;
                    return type == ItemTouchHelper.ANIMATION_TYPE_DRAG ? 160 : super.getAnimationDuration(rv, type, dx, dy);
                }

                @Override
                public void clearView(@NonNull RecyclerView rv, @NonNull RecyclerView.ViewHolder vh) {
                    super.clearView(rv, vh);
                    vh.itemView.setClipBounds(null);
                    if (dragCompact && vh.itemView.getLayoutParams() != null) {
                        carryEndedAt = android.os.SystemClock.uptimeMillis();
                        vh.itemView.getLayoutParams().height = origHeight;
                        vh.itemView.requestLayout();
                        rv.invalidate();
                    }
                    settleScale(vh.itemView);
                    if (cancelled) {
                        if (!carried.isEmpty()) carryEndedAt = android.os.SystemClock.uptimeMillis();
                        resetDrag(rv);
                        rebuild();
                        return;
                    }
                    if (handedOff) {
                        // The activity carries the task on; this list only puts its rows back. The row stays
                        // hidden: binding it again shows it.
                        vh.itemView.animate().cancel();
                        vh.itemView.setScaleX(1f);
                        vh.itemView.setScaleY(1f);
                        resetDrag(rv);
                        rebuild();
                        return;
                    }
                    int at = vh.getAdapterPosition();
                    Row moved = dragRow;
                    if (at < 0 || moved == null || at >= rows.size() || rows.get(at) != moved) {
                        resetDrag(rv);
                        return;
                    }
                    if (overTab != null) {
                        String target = overTab;
                        listener.dragOverListTab(-1, -1, null);
                        if (!carried.isEmpty()) {
                            carryEndedAt = android.os.SystemClock.uptimeMillis();
                            rows.addAll(at + 1, carried);
                            notifyItemRangeInserted(at + 1, carried.size());
                        }
                        if (hapticsEnabled) vh.itemView.performHapticFeedback(HapticFeedbackConstants.GESTURE_END);
                        listener.onDropOnListTab(moved.taskId, target);
                        resetDrag(rv);
                        return;
                    }
                    if (moved.done) {
                        // Let go above its list's Completed header, a completed task is reopened there.
                        boolean stillDone = false;
                        for (int k = at - 1; k >= 0; k--) {
                            int t = rows.get(k).type;
                            if (t == ITEM_COMPLETED_HEADER) { stillDone = true; break; }
                            if (t != ITEM_TASK || !rows.get(k).done) break;
                        }
                        if (!stillDone && dragFrom != -1 && dragTo != -1 && dragFrom != dragTo) {
                            String parent = computeTarget(at, rv.getContext());
                            // Let go below a note, it reopens after that note.
                            Row prev = isOpenTask(at - 1) || (at > 0 && rows.get(at - 1).type == ITEM_NOTE)
                                    ? rows.get(at - 1) : null;
                            if (hapticsEnabled) vh.itemView.performHapticFeedback(UiStyle.haptic("confirm"));
                            listener.onReopenByDrag(moved.taskId, moved.listId, prev != null ? prev.taskId : null,
                                    parent != null ? parent : "");
                        } else if (dragFrom != dragTo) {
                            rebuild();
                        }
                        resetDrag(rv);
                        return;
                    }
                    if (moved.type == ITEM_TASK && at > 0 && rows.get(at - 1).type == ITEM_COMPLETED_HEADER) {
                        if (!carried.isEmpty()) {
                            carryEndedAt = android.os.SystemClock.uptimeMillis();
                            rows.addAll(at + 1, carried);
                            notifyItemRangeInserted(at + 1, carried.size());
                        }
                        if (hapticsEnabled) vh.itemView.performHapticFeedback(UiStyle.haptic("confirm"));
                        listener.onDropInCompleted(moved.taskId);
                        resetDrag(rv);
                        return;
                    }
                    String parent = computeTarget(at, rv.getContext());
                    // A parent moves as a group: dropped between another parent and its subtasks, it goes past them. So
                    // does a note, which never comes between a task and its subtasks.
                    int anchor = at - 1;
                    if ((!carried.isEmpty() || moved.type == ITEM_NOTE) && isOpenTask(at + 1) && rows.get(at + 1).isSubtask) {
                        boolean down = dragFrom != -1 && at > dragFrom;
                        if (down) {
                            anchor = at + 1;
                            while (isOpenTask(anchor + 1) && rows.get(anchor + 1).isSubtask) anchor++;
                        } else {
                            while (anchor >= 0 && isOpenTask(anchor) && rows.get(anchor).isSubtask) anchor--;
                            anchor--;
                        }
                    }
                    if (!carried.isEmpty()) {
                        // Keep the card surface filled and avoid DefaultItemAnimator's delayed fade leaving a blank hole.
                        carryEndedAt = android.os.SystemClock.uptimeMillis();
                        rows.addAll(at + 1, carried);
                        notifyItemRangeInserted(at + 1, carried.size());
                        rv.invalidate();
                    }
                    boolean placeChanged = dragFrom != -1 && dragTo != -1 && dragFrom != dragTo;
                    boolean parentChanged = moved.type == ITEM_TASK && !java.util.Objects.equals(parent, origParent);
                    if (parentChanged && vh.itemView instanceof ViewGroup) {
                        // Its contents stay where they settled until the row is drawn again with its new indent,
                        // which replaces them; the list's own move animation would slide the row itself back
                        // first. Should the new indent not come, they slide back.
                        float indent = UiStyle.dp(rv.getContext(), 38);
                        float landed = (parent != null ? indent : 0) - (moved.isSubtask ? indent : 0);
                        // A row's surface stays put, so the card's colour fills the indent the contents leave.
                        ViewGroup row = (ViewGroup) vh.itemView;
                        List<View> parts = new ArrayList<>();
                        for (int k = 0; k < row.getChildCount(); k++) {
                            View part = row.getChildAt(k);
                            if (part instanceof ViewGroup && part.getBackground() != null) {
                                // Coming out to the top level, the check moves into the row's padding.
                                ((ViewGroup) part).setClipToPadding(false);
                                for (int j = 0; j < ((ViewGroup) part).getChildCount(); j++) parts.add(((ViewGroup) part).getChildAt(j));
                            } else {
                                parts.add(part);
                            }
                        }
                        for (View part : parts) {
                            part.setTranslationX(landed);
                            part.animate().translationX(0f).setStartDelay(1500).setDuration(160)
                                    .setInterpolator(EASE_MOVE).start();
                        }
                    }
                    if (parentChanged && parent != null) {
                        placeArrow(vh.itemView, UiStyle.dp(rv.getContext(), 22));
                        confirmNesting(rv, arrowLeft, arrowTop);
                    }
                    if (placeChanged || parentChanged) {
                        if (hapticsEnabled) vh.itemView.performHapticFeedback(HapticFeedbackConstants.GESTURE_END);
                        String parentArg = moved.type == ITEM_TASK ? (parent != null ? parent : "") : null;
                        Row prev = anchor >= 0 && anchor < rows.size() ? rows.get(anchor) : null;
                        if (prev != null && prev != moved && (prev.type == ITEM_TASK || prev.type == ITEM_NOTE) && !prev.done) {
                            listener.onReorderTask(moved.taskId, moved.listId, prev.taskId, false, parentArg);
                        } else {
                            listener.onReorderTask(moved.taskId, moved.listId, null, true, parentArg);
                        }
                    }
                    resetDrag(rv);
                }

                private void resetDrag(RecyclerView rv) {
                    if (dragCompact && draggedView != null && draggedView.getLayoutParams() != null) {
                        draggedView.getLayoutParams().height = origHeight;
                        draggedView.requestLayout();
                    }
                    syncCardCorners(rv, null, false);
                    arrowStart = -1;
                    landStart = -1;
                    shownCut = -1;
                    scaleSettle = null;
                    handedOff = false;
                    cancelled = false;
                    draggedView = null;
                    handOff = null;
                    cancelDrag = null;
                    if (overTab != null) listener.dragOverListTab(-1, -1, null);
                    overTab = null;
                    dragFrom = -1;
                    dragTo = -1;
                    dragRow = null;
                    origParent = null;
                    targetParent = null;
                    dragCompact = false;
                    origHeight = ViewGroup.LayoutParams.WRAP_CONTENT;
                    compactOffsetY = 0f;
                    curCompactOffsetY = 0f;
                    compactStart = -1;
                    landFromOffsetY = 0f;
                    carried.clear();
                    dragging = false;
                    if (pendingRebuild) {
                        pendingRebuild = false;
                        rebuild();
                    }
                }
            });
        }

        class RowHolder extends RecyclerView.ViewHolder {
            final LinearLayout root;
            android.animation.Animator fade;
            String boundTaskId;
            View boundRowView;
            RowHolder(LinearLayout root) {
                super(root);
                this.root = root;
            }
        }

        /** Compact clickable link pills under a task's or note's text (cardLinkPillsHTML). */
        final class LinkPills {
            private static final int LIMIT = 3;
            final WrapRow rowView;
            private String boundKey;

            LinkPills(Context ctx, LinearLayout column) {
                rowView = new WrapRow(ctx, UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 6));
                rowView.setPadding(0, UiStyle.dp(ctx, 8), 0, 0);
                rowView.setVisibility(View.GONE);
                column.addView(rowView, new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            }

            void bind(Context ctx, Row row) {
                List<Links.Found> found = Links.distinct(row.title, row.details);
                if (found.isEmpty()) {
                    if (boundKey != null) {
                        boundKey = null;
                        rowView.removeAllViews();
                    }
                    rowView.setVisibility(View.GONE);
                    return;
                }
                int shownCount = Math.min(LIMIT, found.size());
                int extra = found.size() - shownCount;
                int ink = row.done ? palette.subtle : palette.foreground;
                StringBuilder sig = new StringBuilder();
                sig.append(palette.selection).append('|').append(palette.hoverHighlight).append('|')
                        .append(ink).append('|').append(palette.muted).append('|').append(extra);
                for (int i = 0; i < shownCount; i++) sig.append('\n').append(found.get(i).href);
                String key = sig.toString();
                rowView.setVisibility(View.VISIBLE);
                if (key.equals(boundKey)) return;
                boundKey = key;
                rowView.removeAllViews();

                int minH = UiStyle.dp(ctx, 26);
                for (int i = 0; i < shownCount; i++) {
                    View pill = Links.createPill(ctx, found.get(i).href, palette, fonts, ink, 26);
                    rowView.addView(pill, new LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
                }
                if (extra > 0) {
                    TextView more = new TextView(ctx);
                    UiStyle.applyExactText(more);
                    more.setText("+" + extra);
                    more.setTypeface(fonts.regular);
                    more.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                    more.setTextColor(palette.muted);
                    more.setGravity(Gravity.CENTER_VERTICAL);
                    more.setMinimumHeight(minH);
                    more.setPadding(UiStyle.dp(ctx, 4), 0, UiStyle.dp(ctx, 4), 0);
                    rowView.addView(more, new LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
                }
            }
        }

        /** The reminder under a task's or a note's text (reminderChipHTML); pressing it opens the reminder picker. */
        final class ReminderChip {
            final LinearLayout remRow;
            final NoticasIcons.IconView bell;
            final TextView rLabel;
            final NoticasIcons.IconView rep;

            ReminderChip(Context ctx, LinearLayout column) {
                remRow = new LinearLayout(ctx);
                remRow.setOrientation(LinearLayout.HORIZONTAL);
                remRow.setGravity(Gravity.CENTER_VERTICAL);
                remRow.setPadding(0, UiStyle.dp(ctx, 4), 0, 0);
                bell = new NoticasIcons.IconView(ctx, "bell", 15f, palette.detailInk);
                LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 15), UiStyle.dp(ctx, 15));
                blp.rightMargin = UiStyle.dp(ctx, 6);
                remRow.addView(bell, blp);

                rLabel = new TextView(ctx);
                UiStyle.applyExactText(rLabel);
                rLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                rLabel.setSingleLine(true);
                rLabel.setEllipsize(TextUtils.TruncateAt.END);
                remRow.addView(rLabel);

                rep = new NoticasIcons.IconView(ctx, "repeat", 15f, palette.detailInk);
                LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 15), UiStyle.dp(ctx, 15));
                rlp.leftMargin = UiStyle.dp(ctx, 6);
                rep.setVisibility(View.GONE);
                remRow.addView(rep, rlp);

                remRow.setVisibility(View.GONE);
                column.addView(remRow, new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            }

            void bind(Context ctx, Row row) {
                if (row.reminderText.isEmpty()) {
                    remRow.setVisibility(View.GONE);
                    return;
                }
                remRow.setVisibility(View.VISIBLE);
                int remColor = row.done ? palette.subtle
                        : (row.reminderOverdue ? palette.danger : palette.detailInk);
                bell.setTint(remColor);
                rLabel.setText(row.reminderText);
                rLabel.setTypeface(fonts.regular);
                rLabel.setTextColor(remColor);
                rep.setVisibility(row.reminderRepeats ? View.VISIBLE : View.GONE);
                if (row.reminderRepeats) rep.setTint(remColor);
                if (!row.isViewer) {
                    remRow.setBackground(pressedBackground(ctx));
                    remRow.setMinimumHeight(UiStyle.dp(ctx, 32));
                    remRow.setOnClickListener(v -> listener.onReminderChip(row.taskId));
                } else {
                    remRow.setBackground(null);
                    remRow.setMinimumHeight(0);
                    remRow.setOnClickListener(null);
                    remRow.setClickable(false);
                }
            }
        }

        final class TaskRowHolder extends RowHolder {
            final LinearLayout slice;
            final LinearLayout.LayoutParams sliceLp;
            final TaskCheckboxView cb;
            final LinearLayout textCol;
            final Links.PlainTextView title;
            final Links.PlainTextView det;
            final FrameLayout imageSlot;
            final LinkPills links;
            final ReminderChip reminder;
            String boundImageKey;

            TaskRowHolder(Context ctx, LinearLayout root, boolean isSubtask) {
                super(root);
                slice = new LinearLayout(ctx);
                slice.setOrientation(LinearLayout.HORIZONTAL);
                slice.setGravity(Gravity.TOP);
                slice.setMinimumHeight(UiStyle.dp(ctx, 48));

                cb = new TaskCheckboxView(ctx, isSubtask);
                cb.setTag(UiStyle.PART_CHECK);
                LinearLayout.LayoutParams cblp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                cblp.rightMargin = UiStyle.dp(ctx, 8);
                slice.addView(cb, cblp);

                textCol = new LinearLayout(ctx);
                textCol.setOrientation(LinearLayout.VERTICAL);
                textCol.setPadding(0, UiStyle.dp(ctx, 10), 0, UiStyle.dp(ctx, 10));

                title = new Links.PlainTextView(ctx);
                UiStyle.applyExactText(title);
                title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
                title.setIncludeFontPadding(false);
                title.setMaxLines(6);
                title.setEllipsize(TextUtils.TruncateAt.END);
                textCol.addView(title);

                det = new Links.PlainTextView(ctx);
                UiStyle.applyExactText(det);
                det.setTag(UiStyle.PART_TEXT);
                det.setTypeface(fonts.regular);
                det.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                UiStyle.cssLines(det, 20f);
                det.setMaxLines(3);
                det.setEllipsize(TextUtils.TruncateAt.END);
                det.setVisibility(View.GONE);
                LinearLayout.LayoutParams detLp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                detLp.topMargin = UiStyle.dp(ctx, 6);
                textCol.addView(det, detLp);

                imageSlot = new FrameLayout(ctx);
                imageSlot.setVisibility(View.GONE);
                textCol.addView(imageSlot, new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

                links = new LinkPills(ctx, textCol);
                reminder = new ReminderChip(ctx, textCol);

                slice.addView(textCol, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                sliceLp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                root.addView(slice, sliceLp);
            }
        }

        final class NoteRowHolder extends RowHolder {
            final LinearLayout card;
            final LinearLayout.LayoutParams cardLp;
            final Links.PlainTextView title;
            final Links.PlainTextView body;
            final FrameLayout imageSlot;
            final LinkPills links;
            final ReminderChip reminder;
            String boundImageKey;

            NoteRowHolder(Context ctx, LinearLayout root) {
                super(root);
                card = new LinearLayout(ctx);
                card.setOrientation(LinearLayout.VERTICAL);
                card.setPadding(UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 16));

                title = new Links.PlainTextView(ctx);
                UiStyle.applyExactText(title);
                title.setTypeface(fonts.bold);
                title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
                UiStyle.cssLines(title, 22f);
                title.setTag(UiStyle.PART_TITLE);
                title.setVisibility(View.GONE);
                card.addView(title);

                body = new Links.PlainTextView(ctx);
                UiStyle.applyExactText(body);
                body.setTypeface(fonts.regular);
                body.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
                UiStyle.cssLines(body, 22f);
                body.setEllipsize(TextUtils.TruncateAt.END);
                body.setVisibility(View.GONE);
                card.addView(body);

                imageSlot = new FrameLayout(ctx);
                imageSlot.setVisibility(View.GONE);
                card.addView(imageSlot, new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
                links = new LinkPills(ctx, card);
                reminder = new ReminderChip(ctx, card);

                cardLp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                root.addView(card, cardLp);
            }
        }

        final class CompletedHeaderHolder extends RowHolder {
            final LinearLayout hdr;
            final LinearLayout.LayoutParams hdrLp;
            final TriangleChevronView chevron;
            final TextView label;

            CompletedHeaderHolder(Context ctx, LinearLayout root) {
                super(root);
                hdr = new LinearLayout(ctx);
                hdr.setOrientation(LinearLayout.HORIZONTAL);
                hdr.setGravity(Gravity.CENTER_VERTICAL);
                hdr.setMinimumHeight(UiStyle.dp(ctx, 44));
                hdr.setPadding(UiStyle.dp(ctx, 11), UiStyle.dp(ctx, 6), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 6));

                chevron = new TriangleChevronView(ctx, palette.quietIcon, false);
                LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20));
                clp.rightMargin = UiStyle.dp(ctx, 18);
                hdr.addView(chevron, clp);

                label = new TextView(ctx);
                UiStyle.applyExactText(label);
                label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                hdr.addView(label);

                hdrLp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                root.addView(hdr, hdrLp);
            }
        }

        final class ShowMoreHolder extends RowHolder {
            final TextView more;
            ShowMoreHolder(Context ctx, LinearLayout root) {
                super(root);
                more = new TextView(ctx);
                UiStyle.applyExactText(more);
                more.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                more.setGravity(Gravity.CENTER_VERTICAL);
                more.setPadding(UiStyle.dp(ctx, 49), 0, UiStyle.dp(ctx, 12), 0);
                root.addView(more, new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 44)));
            }
        }

        final class EmptyRowHolder extends RowHolder {
            final TextView empty;
            EmptyRowHolder(Context ctx, LinearLayout root) {
                super(root);
                empty = new TextView(ctx);
                UiStyle.applyExactText(empty);
                empty.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                empty.setLineSpacing(UiStyle.dp(ctx, 4), 1f);
                empty.setGravity(Gravity.CENTER);
                empty.setMinHeight(UiStyle.dp(ctx, 120));
                empty.setPadding(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 16), UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 16));
                root.addView(empty, new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            }
        }

        final class SlotRowHolder extends RowHolder {
            final View slot;
            final LinearLayout.LayoutParams slotLp;
            SlotRowHolder(Context ctx, LinearLayout root) {
                super(root);
                slot = new View(ctx);
                slotLp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 48));
                root.addView(slot, slotLp);
            }
        }
    }

    /** Tablets keep the gap under Add as the list scrolls, with a card's top edge below it where rows fade into the cards' colour. Phones get soft scroll-linked chrome shadows: below the list tabs, and above the bottom nav bar. */
    private final class HeaderEdgeDecoration extends RecyclerView.ItemDecoration {
        private final int gap, cardGap, blur, drop;
        private final Path edge = new Path();
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private LinearGradient fadeShader;
        private int fadeShaderTop = Integer.MIN_VALUE;
        private int fadeShaderSurface;

        HeaderEdgeDecoration(Context ctx) {
            gap = UiStyle.dp(ctx, 32);
            cardGap = UiStyle.dp(ctx, 8);
            blur = UiStyle.dp(ctx, 4);
            drop = UiStyle.dp(ctx, 1);
        }

        private LinearGradient fadeShader(int top, int surface) {
            if (fadeShader == null || fadeShaderTop != top || fadeShaderSurface != surface) {
                int solid = ColorUtils.setAlphaComponent(surface, 255);
                fadeShader = new LinearGradient(0f, top, 0f, top + gap, new int[]{solid, solid,
                        ColorUtils.setAlphaComponent(surface, 0)}, new float[]{0f, .25f, 1f}, Shader.TileMode.CLAMP);
                fadeShaderTop = top;
                fadeShaderSurface = surface;
            }
            return fadeShader;
        }

        /** Draws the fade over each card that starts above {@code end}, leaving the gaps between cards clear. */
        private void fadeCards(Canvas c, RecyclerView rv, int end, float r) {
            if (!(rv.getAdapter() instanceof SingleListAdapter) || rv.getLayoutManager() == null) return;
            List<Row> rows = ((SingleListAdapter) rv.getAdapter()).rows;
            int first = ((LinearLayoutManager) rv.getLayoutManager()).findFirstVisibleItemPosition();
            float cardTop = 0f, cardBottom = 0f;
            for (int pos = Math.max(0, first); first >= 0 && pos < rows.size(); pos++) {
                View child = rv.getLayoutManager().findViewByPosition(pos);
                if (child == null) break;
                Row row = rows.get(pos);
                if (row.type == ITEM_EMPTY || row.type == ITEM_SLOT) {
                    if (cardBottom > cardTop) {
                        c.drawRoundRect(0f, cardTop, rv.getWidth(), cardBottom, r, r, paint);
                        cardTop = cardBottom = 0f;
                    }
                    if (child.getTop() >= end) return;
                    continue;
                }
                boolean starts = row.topGap;
                if (starts || cardBottom == cardTop) {
                    if (cardBottom > cardTop) c.drawRoundRect(0f, cardTop, rv.getWidth(), cardBottom, r, r, paint);
                    cardTop = child.getTop() + (starts ? cardGap : 0);
                }
                cardBottom = child.getBottom();
                if (cardTop >= end) return;
                if (cardBottom >= end + r) break;
            }
            if (cardBottom > cardTop) c.drawRoundRect(0f, cardTop, rv.getWidth(), cardBottom, r, r, paint);
        }

        @Override
        public void onDrawOver(@NonNull Canvas c, @NonNull RecyclerView rv, @NonNull RecyclerView.State state) {
            int offset = rv.computeVerticalScrollOffset();
            if (tabletMode) {
                if (offset <= 0) return;
                int top = rv.getPaddingTop(), width = rv.getWidth();
                float r = UiStyle.dp(rv.getContext(), palette.surfaceStyle.radiusCardDp);
                paint.clearShadowLayer();
                paint.setShader(fadeShader(top, palette.surface));
                paint.setAlpha(Math.round(255 * Math.min(1f, offset / (gap / 2f))));
                fadeCards(c, rv, top + gap, r);
                paint.setShader(null);
                edge.reset();
                edge.setFillType(Path.FillType.EVEN_ODD);
                edge.addRect(0f, 0f, width, top + r, Path.Direction.CW);
                edge.addRoundRect(0f, top, width, top + r, new float[]{r, r, r, r, 0f, 0f, 0f, 0f}, Path.Direction.CW);
                paint.setColor(palette.page);
                c.drawPath(edge, paint);
                return;
            }
            if (ThemePalette.isOmarchy(palette.id)) return;
            int maxAlpha = palette.dark ? 64 : 18;
            if (offset > 0) {
                float strength = Math.min(1f, offset / (float) gap);
                paint.setColor(palette.page);
                paint.setShadowLayer(blur, 0f, drop, Math.round(maxAlpha * strength) << 24);
                // It reaches past the sides, so the shadow is even from edge to edge.
                float past = 2f * blur;
                c.drawRect(-past, -4f * blur, rv.getWidth() + past, 0f, paint);
            }
            if (hasBottomBar) {
                int remaining = Math.max(0, rv.computeVerticalScrollRange() - rv.computeVerticalScrollExtent() - offset);
                if (remaining > 0) {
                    float strength = Math.min(1f, remaining / (float) gap);
                    paint.setColor(palette.page);
                    paint.setShadowLayer(blur, 0f, -drop, Math.round(maxAlpha * strength) << 24);
                    float past = 2f * blur;
                    c.drawRect(-past, rv.getHeight(), rv.getWidth() + past, rv.getHeight() + 4f * blur, paint);
                }
            }
        }
    }

    /** Thin theme-matched overlay scrollbar that fades in while scrolling and fades out after idle. */
    private final class FadingScrollbarDecoration extends RecyclerView.ItemDecoration {
        private static final long FADE_IN_MS = 120L;
        private static final long HIDE_DELAY_MS = 600L;
        private static final long FADE_OUT_MS = 250L;

        private final float thumbW;
        private final float insetEnd;
        private final float minThumbH;
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final android.graphics.RectF rect = new android.graphics.RectF();
        private float alpha = 0f;
        private float targetAlpha = 0f;
        private android.animation.ValueAnimator fadeAnim;
        private Runnable pendingHide;

        final RecyclerView.OnScrollListener scrollListener = new RecyclerView.OnScrollListener() {
            @Override
            public void onScrolled(@NonNull RecyclerView rv, int dx, int dy) {
                if (dy != 0 && isScrollable(rv)) {
                    fadeIn(rv);
                    if (rv.getScrollState() == RecyclerView.SCROLL_STATE_IDLE) scheduleFadeOut(rv);
                }
            }

            @Override
            public void onScrollStateChanged(@NonNull RecyclerView rv, int newState) {
                if (newState == RecyclerView.SCROLL_STATE_DRAGGING || newState == RecyclerView.SCROLL_STATE_SETTLING) {
                    if (isScrollable(rv)) fadeIn(rv);
                } else if (newState == RecyclerView.SCROLL_STATE_IDLE) {
                    scheduleFadeOut(rv);
                }
            }
        };

        FadingScrollbarDecoration(Context ctx) {
            thumbW = UiStyle.dp(ctx, 3);
            insetEnd = UiStyle.dp(ctx, 3);
            minThumbH = UiStyle.dp(ctx, 24);
            paint.setStyle(Paint.Style.FILL);
        }

        private boolean isScrollable(RecyclerView rv) {
            int extent = rv.computeVerticalScrollExtent();
            return extent > 0 && rv.computeVerticalScrollRange() > extent;
        }

        private void cancelPendingHide(RecyclerView rv) {
            if (pendingHide != null) {
                rv.removeCallbacks(pendingHide);
                pendingHide = null;
            }
        }

        private void animateTo(RecyclerView rv, float target, long durationMs) {
            targetAlpha = target;
            if (fadeAnim != null) {
                fadeAnim.cancel();
                fadeAnim = null;
            }
            if (Math.abs(alpha - target) < 0.005f) {
                alpha = target;
                rv.invalidate();
                return;
            }
            fadeAnim = android.animation.ValueAnimator.ofFloat(alpha, target);
            fadeAnim.setDuration(durationMs);
            fadeAnim.setInterpolator(new android.view.animation.DecelerateInterpolator());
            fadeAnim.addUpdateListener(a -> {
                alpha = (float) a.getAnimatedValue();
                rv.invalidate();
            });
            fadeAnim.start();
        }

        private void fadeIn(RecyclerView rv) {
            cancelPendingHide(rv);
            if (targetAlpha < 1f) animateTo(rv, 1f, FADE_IN_MS);
        }

        private void scheduleFadeOut(RecyclerView rv) {
            cancelPendingHide(rv);
            if (alpha <= 0.005f) return;
            pendingHide = () -> {
                pendingHide = null;
                animateTo(rv, 0f, FADE_OUT_MS);
            };
            rv.postDelayed(pendingHide, HIDE_DELAY_MS);
        }

        @Override
        public void onDrawOver(@NonNull Canvas c, @NonNull RecyclerView rv, @NonNull RecyclerView.State state) {
            if (alpha <= 0.005f) return;
            int range = rv.computeVerticalScrollRange();
            int extent = rv.computeVerticalScrollExtent();
            if (extent <= 0 || range <= extent) return;
            int offset = rv.computeVerticalScrollOffset();
            float trackTop = rv.getPaddingTop();
            float trackH = Math.max(0f, rv.getHeight() - rv.getPaddingBottom() - trackTop);
            if (trackH <= 0f) return;
            float thumbH = Math.min(trackH, Math.max(minThumbH, trackH * (extent / (float) range)));
            float fraction = Math.max(0f, Math.min(1f, offset / (float) (range - extent)));
            float top = trackTop + (trackH - thumbH) * fraction;
            float right = rv.getWidth() - insetEnd;
            float left = right - thumbW;
            int baseColor = androidx.core.graphics.ColorUtils.blendARGB(palette.background, palette.foreground, 0.32f);
            paint.setColor(androidx.core.graphics.ColorUtils.setAlphaComponent(baseColor, Math.round(255 * alpha)));
            rect.set(left, top, right, top + thumbH);
            float radius = palette.surfaceStyle.radiusCheckDp > 0 ? thumbW / 2f : 0f;
            if (radius > 0f) c.drawRoundRect(rect, radius, radius, paint);
            else c.drawRect(rect, paint);
        }
    }

    /** 6x8dp filled triangle chevron matching `summary.completed-toggle::before` (rotates 90° when expanded). */
    private static final class TriangleChevronView extends View {
        private final float density;
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path path = new Path();
        private boolean expanded;
        private long turnStart = -1;

        TriangleChevronView(Context ctx, int color, boolean expanded) {
            super(ctx);
            this.density = ctx.getResources().getDisplayMetrics().density;
            this.expanded = expanded;
            paint.setStyle(Paint.Style.FILL);
            paint.setColor(color);
        }

        void bind(int color, boolean expanded) {
            paint.setColor(color);
            this.expanded = expanded;
            this.turnStart = -1;
            invalidate();
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float cx = getWidth() * 0.5f;
            float cy = getHeight() * 0.5f;
            float w = 6f * density;
            float h = 8f * density;
            canvas.save();
            float angle = expanded ? 90f : 0f;
            if (turnStart >= 0) {
                long dur = expanded ? 300 : 240;
                float t = Math.min(1f, (android.os.SystemClock.uptimeMillis() - turnStart) / (float) dur);
                float k = (expanded ? COMPLETED_OPEN : EASE_MOVE).getInterpolation(t);
                angle = expanded ? 90f * k : 90f * (1f - k);
                if (t < 1f) postInvalidateOnAnimation();
                else turnStart = -1;
            }
            canvas.rotate(angle, cx, cy);
            path.reset();
            path.moveTo(cx - w * 0.5f, cy - h * 0.5f);
            path.lineTo(cx + w * 0.5f, cy);
            path.lineTo(cx - w * 0.5f, cy + h * 0.5f);
            path.close();
            canvas.drawPath(path, paint);
            canvas.restore();
        }

        void turn(boolean open, long startedAt) {
            expanded = open;
            long dur = open ? 300 : 240;
            turnStart = android.os.SystemClock.uptimeMillis() - startedAt < dur ? startedAt : -1;
            invalidate();
        }
    }

    /**
     * ItemAnimator for a list's vertical RecyclerView matching web's `animateTaskRows` (`taskMoveTiming`: 260ms,
     * `easeMove`): removed rows collapse in height (`clipBounds`) while rows below glide upwards simultaneously,
     * with zero fade-out pause or background gap. Pure moves (such as dragging a row) stay at 160ms.
     */
    private final class TaskListItemAnimator extends androidx.recyclerview.widget.SimpleItemAnimator {
        private static final long TASK_MOVE_MS = 260L;
        private static final long DRAG_MOVE_MS = 160L;
        private static final long ADD_FADE_MS = 120L;

        private final List<RecyclerView.ViewHolder> pendingRemovals = new ArrayList<>();
        private final List<RecyclerView.ViewHolder> pendingMoves = new ArrayList<>();
        private final List<RecyclerView.ViewHolder> pendingAdditions = new ArrayList<>();
        private final java.util.Map<RecyclerView.ViewHolder, android.animation.ValueAnimator> running = new java.util.HashMap<>();

        TaskListItemAnimator() {
            // A changed row redraws in place, as the web's do, without cross-fading two copies of it.
            setSupportsChangeAnimations(false);
            setMoveDuration(DRAG_MOVE_MS);
            setRemoveDuration(TASK_MOVE_MS);
            setAddDuration(ADD_FADE_MS);
        }

        private void resetView(View view) {
            view.setClipBounds(null);
            view.setTranslationX(0f);
            view.setTranslationY(0f);
            view.setAlpha(1f);
        }

        @Override
        public boolean animateRemove(RecyclerView.ViewHolder holder) {
            endAnimation(holder);
            if (holder instanceof SingleListAdapter.SlotRowHolder) {
                dispatchRemoveFinished(holder);
                return false;
            }
            pendingRemovals.add(holder);
            return true;
        }

        @Override
        public boolean animateAdd(RecyclerView.ViewHolder holder) {
            endAnimation(holder);
            if (holder.itemView.getTag() == REVEAL_TAG) {
                holder.itemView.setTag(null);
                dispatchAddFinished(holder);
                return false;
            }
            // The slot of a carried task shows at once, and so does the task let go in it: fading in, either would
            // leave the page showing where the card is.
            if (holder instanceof SingleListAdapter.SlotRowHolder || landing()) {
                dispatchAddFinished(holder);
                return false;
            }
            holder.itemView.setAlpha(0f);
            pendingAdditions.add(holder);
            return true;
        }

        @Override
        public boolean animateMove(RecyclerView.ViewHolder holder, int fromX, int fromY, int toX, int toY) {
            View view = holder.itemView;
            fromX += (int) view.getTranslationX();
            fromY += (int) view.getTranslationY();
            endAnimation(holder);
            int deltaX = toX - fromX;
            int deltaY = toY - fromY;
            if (deltaX == 0 && deltaY == 0) {
                dispatchMoveFinished(holder);
                return false;
            }
            if (deltaX != 0) view.setTranslationX(-deltaX);
            if (deltaY != 0) view.setTranslationY(-deltaY);
            pendingMoves.add(holder);
            return true;
        }

        @Override
        public boolean animateChange(
                RecyclerView.ViewHolder oldHolder, RecyclerView.ViewHolder newHolder,
                int fromX, int fromY, int toX, int toY) {
            if (oldHolder == newHolder) return animateMove(oldHolder, fromX, fromY, toX, toY);
            endAnimation(oldHolder);
            dispatchChangeFinished(oldHolder, true);
            if (newHolder != null) {
                endAnimation(newHolder);
                dispatchChangeFinished(newHolder, false);
            }
            return false;
        }

        @Override
        public void runPendingAnimations() {
            boolean hasRemovals = !pendingRemovals.isEmpty();
            boolean hasMoves = !pendingMoves.isEmpty();
            boolean hasAdditions = !pendingAdditions.isEmpty();
            if (!hasRemovals && !hasMoves && !hasAdditions) return;

            if (hasRemovals) {
                List<RecyclerView.ViewHolder> removals = new ArrayList<>(pendingRemovals);
                pendingRemovals.clear();
                // Sort top-to-bottom so each collapsing row shifts up by the cumulative height of rows
                // collapsing above it, keeping adjacent rows flush with zero gaps or overlap.
                removals.sort((a, b) -> Integer.compare(a.itemView.getTop(), b.itemView.getTop()));
                int removedAbove = 0;
                for (RecyclerView.ViewHolder holder : removals) {
                    animateCollapseRemove(holder, removedAbove);
                    removedAbove += holder.itemView.getHeight();
                }
            }

            if (hasMoves) {
                long moveDur = hasRemovals ? TASK_MOVE_MS : DRAG_MOVE_MS;
                android.view.animation.Interpolator moveInterp = hasRemovals ? EASE_MOVE : null;
                List<RecyclerView.ViewHolder> moves = new ArrayList<>(pendingMoves);
                pendingMoves.clear();
                for (RecyclerView.ViewHolder holder : moves) {
                    animateMoveImpl(holder, moveDur, moveInterp);
                }
            }

            if (hasAdditions) {
                List<RecyclerView.ViewHolder> additions = new ArrayList<>(pendingAdditions);
                pendingAdditions.clear();
                long baseDelay = hasRemovals ? TASK_MOVE_MS : (hasMoves ? DRAG_MOVE_MS : 0L);
                long addDur = hasRemovals ? TASK_MOVE_MS : ADD_FADE_MS;
                for (RecyclerView.ViewHolder holder : additions) {
                    boolean firstCompletedHeader = hasRemovals && holder instanceof SingleListAdapter.CompletedHeaderHolder;
                    animateAddImpl(holder, firstCompletedHeader ? 0L : baseDelay, addDur, hasRemovals);
                }
            }
        }

        private void startHolderAnim(
                RecyclerView.ViewHolder holder, long delay, long duration,
                android.view.animation.Interpolator interpolator,
                Runnable onStart, java.util.function.Consumer<Float> onUpdate, Runnable onFinish) {
            android.animation.ValueAnimator anim = android.animation.ValueAnimator.ofFloat(0f, 1f);
            anim.setStartDelay(delay);
            anim.setDuration(duration);
            if (interpolator != null) anim.setInterpolator(interpolator);
            anim.addUpdateListener(a -> onUpdate.accept((float) a.getAnimatedValue()));
            anim.addListener(new android.animation.AnimatorListenerAdapter() {
                @Override public void onAnimationStart(android.animation.Animator a) { onStart.run(); }
                @Override public void onAnimationCancel(android.animation.Animator a) { resetView(holder.itemView); }
                @Override public void onAnimationEnd(android.animation.Animator a) {
                    resetView(holder.itemView);
                    if (running.get(holder) == anim) running.remove(holder);
                    onFinish.run();
                    dispatchFinishedWhenDone();
                }
            });
            running.put(holder, anim);
            anim.start();
        }

        private void animateCollapseRemove(RecyclerView.ViewHolder holder, int removedAbove) {
            View view = holder.itemView;
            int w = view.getWidth();
            int h = view.getHeight();
            if (h <= 0 || view.getAlpha() == 0f) {
                resetView(view);
                dispatchRemoveStarting(holder);
                dispatchRemoveFinished(holder);
                dispatchFinishedWhenDone();
                return;
            }
            android.graphics.Rect clip = new android.graphics.Rect(0, 0, w, h);
            startHolderAnim(holder, 0L, TASK_MOVE_MS, EASE_MOVE,
                    () -> dispatchRemoveStarting(holder),
                    t -> {
                        clip.set(0, 0, w, Math.max(0, Math.round(h * (1f - t))));
                        view.setClipBounds(clip);
                        if (removedAbove != 0) view.setTranslationY(-removedAbove * t);
                    },
                    () -> dispatchRemoveFinished(holder));
        }

        private void animateMoveImpl(
                RecyclerView.ViewHolder holder, long duration, android.view.animation.Interpolator interpolator) {
            View view = holder.itemView;
            float startX = view.getTranslationX();
            float startY = view.getTranslationY();
            startHolderAnim(holder, 0L, duration, interpolator,
                    () -> dispatchMoveStarting(holder),
                    t -> {
                        if (startX != 0f) view.setTranslationX(startX * (1f - t));
                        if (startY != 0f) view.setTranslationY(startY * (1f - t));
                    },
                    () -> dispatchMoveFinished(holder));
        }

        private void animateAddImpl(RecyclerView.ViewHolder holder, long delay, long duration, boolean clipReveal) {
            View view = holder.itemView;
            int w = view.getWidth();
            int h = view.getHeight();
            boolean useClip = clipReveal && w > 0 && h > 0;
            android.graphics.Rect clip = useClip ? new android.graphics.Rect(0, 0, w, 0) : null;
            startHolderAnim(holder, delay, duration, useClip ? EASE_MOVE : null,
                    () -> {
                        if (useClip) {
                            view.setAlpha(1f);
                            view.setClipBounds(clip);
                        }
                        dispatchAddStarting(holder);
                    },
                    t -> {
                        if (useClip) {
                            clip.set(0, 0, w, Math.max(0, Math.round(h * t)));
                            view.setClipBounds(clip);
                        } else {
                            view.setAlpha(t);
                        }
                    },
                    () -> dispatchAddFinished(holder));
        }

        @Override
        public void endAnimation(@NonNull RecyclerView.ViewHolder item) {
            android.animation.ValueAnimator anim = running.get(item);
            if (anim != null) anim.cancel();
            if (pendingRemovals.remove(item)) {
                resetView(item.itemView);
                dispatchRemoveFinished(item);
            }
            if (pendingMoves.remove(item)) {
                resetView(item.itemView);
                dispatchMoveFinished(item);
            }
            if (pendingAdditions.remove(item)) {
                resetView(item.itemView);
                dispatchAddFinished(item);
            }
            dispatchFinishedWhenDone();
        }

        @Override
        public void endAnimations() {
            for (int i = pendingRemovals.size() - 1; i >= 0; i--) {
                RecyclerView.ViewHolder h = pendingRemovals.remove(i);
                resetView(h.itemView);
                dispatchRemoveFinished(h);
            }
            for (int i = pendingMoves.size() - 1; i >= 0; i--) {
                RecyclerView.ViewHolder h = pendingMoves.remove(i);
                resetView(h.itemView);
                dispatchMoveFinished(h);
            }
            for (int i = pendingAdditions.size() - 1; i >= 0; i--) {
                RecyclerView.ViewHolder h = pendingAdditions.remove(i);
                resetView(h.itemView);
                dispatchAddFinished(h);
            }
            for (android.animation.ValueAnimator a : new ArrayList<>(running.values())) a.cancel();
            dispatchAnimationsFinished();
        }

        @Override
        public boolean isRunning() {
            return !pendingRemovals.isEmpty()
                    || !pendingMoves.isEmpty()
                    || !pendingAdditions.isEmpty()
                    || !running.isEmpty();
        }

        private void dispatchFinishedWhenDone() {
            if (!isRunning()) dispatchAnimationsFinished();
        }
    }
}
