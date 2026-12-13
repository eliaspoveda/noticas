package com.grupico.noticas;

import android.content.Context;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.ViewGroup;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.recyclerview.widget.DiffUtil;
import androidx.recyclerview.widget.ItemTouchHelper;
import androidx.recyclerview.widget.RecyclerView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Polished native RecyclerView adapter for Noticas boards:
 * - Portrait phone mode: virtualized per-row DiffUtil list with cohesive card framing & ItemTouchHelper drag.
 * - Landscape / foldable / tablet mode: multi-column list cards paired with StaggeredGridLayoutManager.
 */
final class BoardAdapter extends RecyclerView.Adapter<BoardAdapter.Holder> {
    static final int TYPE_LIST_HEADER = 0;
    static final int TYPE_TASK = 1;
    static final int TYPE_ADD_ROW = 2;
    static final int TYPE_COMPLETED_HEADER = 3;
    static final int TYPE_UNAVAILABLE = 4;
    static final int TYPE_LIST_COLUMN = 5;

    static final class Row {
        final int type;
        final String key;
        final String listId;
        final String listName;
        final boolean isNotes;
        final boolean isShared;
        final boolean isViewer;
        final boolean isUnavailable;
        final boolean isLastInCard;
        final String taskId;
        final String title;
        final String details;
        final boolean done;
        final boolean isSubtask;
        final String reminderBadge;
        final int imageCount;
        final int openCount;
        final int completedCount;
        final boolean completedExpanded;
        final JSONObject listObj;

        Row(int type, String key, String listId, String listName, boolean isNotes, boolean isShared,
            boolean isViewer, boolean isUnavailable, boolean isLastInCard, String taskId, String title,
            String details, boolean done, boolean isSubtask, String reminderBadge, int imageCount,
            int openCount, int completedCount, boolean completedExpanded, JSONObject listObj) {
            this.type = type;
            this.key = key;
            this.listId = listId;
            this.listName = listName;
            this.isNotes = isNotes;
            this.isShared = isShared;
            this.isViewer = isViewer;
            this.isUnavailable = isUnavailable;
            this.isLastInCard = isLastInCard;
            this.taskId = taskId;
            this.title = title;
            this.details = details;
            this.done = done;
            this.isSubtask = isSubtask;
            this.reminderBadge = reminderBadge;
            this.imageCount = imageCount;
            this.openCount = openCount;
            this.completedCount = completedCount;
            this.completedExpanded = completedExpanded;
            this.listObj = listObj;
        }
    }

    interface Listener {
        void onListMenu(String listId, String listName, boolean isNotes, boolean isShared);
        void onListShare(String listId);
        void onQuickAdd(String listId, boolean isNotes);
        void onToggleTask(String taskId);
        void onOpenItem(String listId, String taskId, boolean isNotes);
        void onReorderTask(String taskId, String targetListId, String afterTaskId, boolean first);
    }

    private final Listener listener;
    private final Typeface mono;
    private ThemePalette palette;
    private boolean hapticsEnabled = true;
    private boolean multiColumn = false;
    private final List<Row> rows = new ArrayList<>();
    private final Set<String> expandedCompleted = new HashSet<>();
    private JSONObject currentCategory;

    BoardAdapter(ThemePalette palette, Typeface mono, Listener listener) {
        this.palette = palette;
        this.mono = mono;
        this.listener = listener;
        setHasStableIds(false);
    }

    void setPalette(ThemePalette palette) {
        this.palette = palette;
        notifyDataSetChanged();
    }

    void setHapticsEnabled(boolean enabled) {
        this.hapticsEnabled = enabled;
    }

    void setMultiColumn(boolean multi) {
        if (this.multiColumn != multi) {
            this.multiColumn = multi;
            rebuildRows();
        }
    }

    void submitCategory(JSONObject category) {
        this.currentCategory = category;
        rebuildRows();
    }

    private static boolean isViewerList(JSONObject list) {
        JSONObject sh = list.optJSONObject("shared");
        return sh != null && sh.optBoolean("viewer", false);
    }

    private void rebuildRows() {
        List<Row> next = new ArrayList<>();
        if (currentCategory != null) {
            JSONArray lists = currentCategory.optJSONArray("lists");
            if (lists != null) {
                if (multiColumn) {
                    for (int i = 0; i < lists.length(); i++) {
                        JSONObject list = lists.optJSONObject(i);
                        if (list == null) continue;
                        String listId = list.optString("id");
                        String listName = list.optString("name", "List");
                        boolean isNotes = "notes".equals(list.optString("kind"));
                        boolean isShared = !list.optString("sharedId").isEmpty();
                        boolean isViewer = isViewerList(list);
                        boolean isUnavailable = !list.optString("unavailable").isEmpty();
                        next.add(new Row(TYPE_LIST_COLUMN, "col:" + listId, listId, listName,
                                isNotes, isShared, isViewer, isUnavailable, true,
                                "", "", "", false, false, "", 0, 0, 0,
                                expandedCompleted.contains(listId), list));
                    }
                } else {
                    for (int i = 0; i < lists.length(); i++) {
                        JSONObject list = lists.optJSONObject(i);
                        if (list == null) continue;
                        String listId = list.optString("id");
                        String listName = list.optString("name", "List");
                        boolean isNotes = "notes".equals(list.optString("kind"));
                        boolean isShared = !list.optString("sharedId").isEmpty();
                        boolean isViewer = isViewerList(list);
                        boolean isUnavailable = !list.optString("unavailable").isEmpty();

                        JSONArray tasks = list.optJSONArray("tasks");
                        List<JSONObject> open = new ArrayList<>();
                        List<JSONObject> completed = new ArrayList<>();
                        if (tasks != null) {
                            for (int j = 0; j < tasks.length(); j++) {
                                JSONObject t = tasks.optJSONObject(j);
                                if (t == null) continue;
                                if (!isNotes && t.optBoolean("done")) completed.add(t);
                                else open.add(t);
                            }
                        }

                        next.add(new Row(TYPE_LIST_HEADER, "hdr:" + listId, listId, listName,
                                isNotes, isShared, isViewer, isUnavailable, false,
                                "", "", "", false, false, "", 0, open.size(), completed.size(), false, null));

                        if (isUnavailable) {
                            next.add(new Row(TYPE_UNAVAILABLE, "unav:" + listId, listId, listName,
                                    isNotes, isShared, isViewer, true, true,
                                    "", "", "", false, false, "", 0, 0, 0, false, null));
                            continue;
                        }

                        boolean hasCompleted = !completed.isEmpty();
                        boolean expanded = hasCompleted && expandedCompleted.contains(listId);
                        boolean showAdd = !isViewer;

                        for (int j = 0; j < open.size(); j++) {
                            boolean last = !showAdd && !hasCompleted && j == open.size() - 1;
                            next.add(taskRow(listId, listName, isNotes, isShared, isViewer, last, open.get(j)));
                        }

                        if (showAdd) {
                            next.add(new Row(TYPE_ADD_ROW, "add:" + listId, listId, listName,
                                    isNotes, isShared, false, false, !hasCompleted,
                                    "", "", "", false, false, "", 0, 0, 0, false, null));
                        }

                        if (hasCompleted) {
                            next.add(new Row(TYPE_COMPLETED_HEADER, "cmp:" + listId, listId, listName,
                                    false, isShared, isViewer, false, !expanded,
                                    "", "", "", false, false, "", 0, 0, completed.size(), expanded, null));
                            if (expanded) {
                                for (int j = 0; j < completed.size(); j++) {
                                    boolean last = j == completed.size() - 1;
                                    next.add(taskRow(listId, listName, false, isShared, isViewer, last, completed.get(j)));
                                }
                            }
                        }
                    }
                }
            }
        }

        if (multiColumn) {
            rows.clear();
            rows.addAll(next);
            notifyDataSetChanged();
            return;
        }

        DiffUtil.DiffResult diff = DiffUtil.calculateDiff(new DiffUtil.Callback() {
            @Override
            public int getOldListSize() { return rows.size(); }

            @Override
            public int getNewListSize() { return next.size(); }

            @Override
            public boolean areItemsTheSame(int oldPos, int newPos) {
                return rows.get(oldPos).key.equals(next.get(newPos).key);
            }

            @Override
            public boolean areContentsTheSame(int oldPos, int newPos) {
                Row a = rows.get(oldPos);
                Row b = next.get(newPos);
                return a.type == b.type
                        && a.listName.equals(b.listName)
                        && a.isShared == b.isShared
                        && a.isViewer == b.isViewer
                        && a.isLastInCard == b.isLastInCard
                        && a.title.equals(b.title)
                        && a.details.equals(b.details)
                        && a.done == b.done
                        && a.isSubtask == b.isSubtask
                        && a.reminderBadge.equals(b.reminderBadge)
                        && a.imageCount == b.imageCount
                        && a.openCount == b.openCount
                        && a.completedCount == b.completedCount
                        && a.completedExpanded == b.completedExpanded;
            }
        });
        rows.clear();
        rows.addAll(next);
        diff.dispatchUpdatesTo(this);
    }

    private Row taskRow(
            String listId, String listName, boolean isNotes, boolean isShared,
            boolean isViewer, boolean isLastInCard, JSONObject t) {
        String id = t.optString("id");
        String title = t.optString("title", "");
        String details = t.optString("details", "");
        boolean done = t.optBoolean("done");
        boolean isSub = !t.optString("parentId").isEmpty();
        JSONObject rem = t.optJSONObject("reminder");
        String badge = "";
        if (rem != null) {
            String d = rem.optString("date", "");
            String tm = rem.optString("time", "");
            badge = tm.isEmpty() ? d : (d + " " + tm);
            if (rem.optJSONObject("repeat") != null) badge += " ↻";
        }
        JSONArray imgs = t.optJSONArray("images");
        int imgCount = imgs != null ? imgs.length() : 0;
        return new Row(TYPE_TASK, "tsk:" + id, listId, listName, isNotes, isShared, isViewer, false,
                isLastInCard, id, title, details, done, isSub, badge, imgCount, 0, 0, false, null);
    }

    @Override
    public int getItemViewType(int position) {
        return rows.get(position).type;
    }

    @Override
    public int getItemCount() {
        return rows.size();
    }

    @NonNull
    @Override
    public Holder onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
        Context ctx = parent.getContext();
        int dp = Math.round(ctx.getResources().getDisplayMetrics().density);
        LinearLayout container = new LinearLayout(ctx);
        container.setLayoutParams(new RecyclerView.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return new Holder(container, viewType, dp);
    }

    @Override
    public void onBindViewHolder(@NonNull Holder h, int position) {
        Row row = rows.get(position);
        Context ctx = h.root.getContext();
        int dp = h.dp;
        h.root.removeAllViews();
        h.root.setBackgroundColor(palette.background);

        if (row.type == TYPE_LIST_COLUMN && row.listObj != null) {
            bindListColumnCard(ctx, h.root, dp, row);
            return;
        }

        if (row.type == TYPE_LIST_HEADER) {
            h.root.setOrientation(LinearLayout.VERTICAL);
            h.root.setPadding(14 * dp, 12 * dp, 14 * dp, 0);
            LinearLayout cardHdr = buildListHeaderBar(ctx, dp, row.listId, row.listName,
                    row.isNotes, row.isShared, row.isViewer, row.openCount, true);
            h.root.addView(cardHdr, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        } else if (row.type == TYPE_UNAVAILABLE) {
            h.root.setOrientation(LinearLayout.VERTICAL);
            h.root.setPadding(14 * dp, 0, 14 * dp, 10 * dp);
            LinearLayout body = cardSlice(ctx, dp, false, true);
            TextView msg = new TextView(ctx);
            msg.setText("Shared list unavailable — pull to refresh");
            msg.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            msg.setTextColor(palette.muted);
            msg.setPadding(14 * dp, 12 * dp, 14 * dp, 14 * dp);
            body.addView(msg);
            h.root.addView(body, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        } else if (row.type == TYPE_ADD_ROW) {
            h.root.setOrientation(LinearLayout.VERTICAL);
            h.root.setPadding(14 * dp, 0, 14 * dp, row.isLastInCard ? 10 * dp : 0);
            LinearLayout slice = cardSlice(ctx, dp, false, row.isLastInCard);
            slice.addView(buildAddRowView(ctx, dp, row.listId, row.isNotes));
            h.root.addView(slice, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        } else if (row.type == TYPE_COMPLETED_HEADER) {
            h.root.setOrientation(LinearLayout.VERTICAL);
            h.root.setPadding(14 * dp, 0, 14 * dp, row.isLastInCard ? 10 * dp : 0);
            LinearLayout slice = cardSlice(ctx, dp, false, row.isLastInCard);
            slice.addView(buildCompletedHeaderView(ctx, dp, row.listId, row.completedCount, row.completedExpanded));
            h.root.addView(slice, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        } else {
            h.root.setOrientation(LinearLayout.VERTICAL);
            h.root.setPadding(14 * dp, 0, 14 * dp, row.isLastInCard ? 10 * dp : 0);
            LinearLayout slice = cardSlice(ctx, dp, false, row.isLastInCard);
            slice.addView(buildTaskRowView(ctx, dp, row));
            h.root.addView(slice, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        }
    }

    private void bindListColumnCard(Context ctx, LinearLayout root, int dp, Row row) {
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(6 * dp, 6 * dp, 6 * dp, 6 * dp);

        LinearLayout card = new LinearLayout(ctx);
        card.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(palette.card);
        bg.setCornerRadius(12 * dp);
        bg.setStroke(dp, palette.muted & 0x26FFFFFF);
        card.setBackground(bg);

        JSONArray tasks = row.listObj.optJSONArray("tasks");
        List<JSONObject> open = new ArrayList<>();
        List<JSONObject> completed = new ArrayList<>();
        if (tasks != null) {
            for (int j = 0; j < tasks.length(); j++) {
                JSONObject t = tasks.optJSONObject(j);
                if (t == null) continue;
                if (!row.isNotes && t.optBoolean("done")) completed.add(t);
                else open.add(t);
            }
        }

        card.addView(buildListHeaderBar(ctx, dp, row.listId, row.listName,
                row.isNotes, row.isShared, row.isViewer, open.size(), false));

        if (row.isUnavailable) {
            TextView msg = new TextView(ctx);
            msg.setText("Shared list unavailable — pull to refresh");
            msg.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            msg.setTextColor(palette.muted);
            msg.setPadding(14 * dp, 10 * dp, 14 * dp, 14 * dp);
            card.addView(msg);
        } else {
            for (JSONObject t : open) {
                Row tr = taskRow(row.listId, row.listName, row.isNotes, row.isShared, row.isViewer, false, t);
                card.addView(buildTaskRowView(ctx, dp, tr));
            }
            if (!row.isViewer) {
                card.addView(buildAddRowView(ctx, dp, row.listId, row.isNotes));
            }
            if (!completed.isEmpty()) {
                boolean expanded = expandedCompleted.contains(row.listId);
                card.addView(buildCompletedHeaderView(ctx, dp, row.listId, completed.size(), expanded));
                if (expanded) {
                    for (JSONObject t : completed) {
                        Row tr = taskRow(row.listId, row.listName, false, row.isShared, row.isViewer, false, t);
                        card.addView(buildTaskRowView(ctx, dp, tr));
                    }
                }
            }
        }

        root.addView(card, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
    }

    private LinearLayout cardSlice(Context ctx, int dp, boolean roundTop, boolean roundBottom) {
        LinearLayout slice = new LinearLayout(ctx);
        slice.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(palette.card);
        float top = roundTop ? 12f * dp : 0f;
        float bot = roundBottom ? 12f * dp : 0f;
        bg.setCornerRadii(new float[]{top, top, top, top, bot, bot, bot, bot});
        slice.setBackground(bg);
        return slice;
    }

    private LinearLayout buildListHeaderBar(
            Context ctx, int dp, String listId, String listName,
            boolean isNotes, boolean isShared, boolean isViewer, int openCount, boolean roundTop) {
        LinearLayout hdr = new LinearLayout(ctx);
        hdr.setOrientation(LinearLayout.HORIZONTAL);
        hdr.setGravity(Gravity.CENTER_VERTICAL);
        hdr.setPadding(14 * dp, 12 * dp, 8 * dp, 10 * dp);
        if (roundTop) {
            GradientDrawable bg = new GradientDrawable();
            bg.setColor(palette.card);
            float r = 12f * dp;
            bg.setCornerRadii(new float[]{r, r, r, r, 0f, 0f, 0f, 0f});
            hdr.setBackground(bg);
        }

        TextView title = new TextView(ctx);
        title.setText(listName);
        title.setTypeface(mono, Typeface.BOLD);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        title.setTextColor(palette.accentText);
        hdr.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        if (isNotes) {
            hdr.addView(pillBadge(ctx, dp, "notes", palette.muted, palette.background));
        }
        if (isShared) {
            TextView shBadge = pillBadge(ctx, dp, isViewer ? "view only" : "shared", palette.accentText, palette.accent & 0x22FFFFFF);
            shBadge.setOnClickListener(v -> listener.onListShare(listId));
            hdr.addView(shBadge);
        }
        if (openCount > 0) {
            TextView cnt = new TextView(ctx);
            cnt.setText(String.valueOf(openCount));
            cnt.setTypeface(mono);
            cnt.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
            cnt.setTextColor(palette.muted);
            cnt.setPadding(6 * dp, 2 * dp, 4 * dp, 2 * dp);
            hdr.addView(cnt);
        }

        TextView more = new TextView(ctx);
        more.setText("⋯");
        more.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
        more.setTextColor(palette.muted);
        more.setPadding(10 * dp, 4 * dp, 8 * dp, 4 * dp);
        more.setContentDescription("List options");
        more.setOnClickListener(v -> {
            if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
            listener.onListMenu(listId, listName, isNotes, isShared);
        });
        hdr.addView(more);
        return hdr;
    }

    private TextView pillBadge(Context ctx, int dp, String text, int fgColor, int bgColor) {
        TextView tv = new TextView(ctx);
        tv.setText(text);
        tv.setTypeface(mono);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
        tv.setTextColor(fgColor);
        tv.setPadding(7 * dp, 2 * dp, 7 * dp, 2 * dp);
        GradientDrawable bg = new GradientDrawable();
        bg.setCornerRadius(10 * dp);
        bg.setColor(bgColor);
        tv.setBackground(bg);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.leftMargin = 6 * dp;
        tv.setLayoutParams(lp);
        return tv;
    }

    private View buildTaskRowView(Context ctx, int dp, Row row) {
        LinearLayout wrapper = new LinearLayout(ctx);
        wrapper.setOrientation(LinearLayout.VERTICAL);

        View divider = new View(ctx);
        divider.setBackgroundColor(palette.background & 0x66FFFFFF);
        LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Math.max(1, dp / 2));
        dlp.leftMargin = (row.isSubtask ? 38 : 14) * dp;
        dlp.rightMargin = 14 * dp;
        wrapper.addView(divider, dlp);

        LinearLayout contentRow = new LinearLayout(ctx);
        contentRow.setOrientation(LinearLayout.HORIZONTAL);
        contentRow.setGravity(Gravity.TOP);
        int leftPad = (row.isSubtask ? 24 : 8) * dp;
        contentRow.setPadding(leftPad, 8 * dp, 14 * dp, 8 * dp);

        if (row.isSubtask) {
            View guide = new View(ctx);
            GradientDrawable gbg = new GradientDrawable();
            gbg.setColor(palette.muted & 0x45FFFFFF);
            gbg.setCornerRadius(2 * dp);
            guide.setBackground(gbg);
            LinearLayout.LayoutParams glp = new LinearLayout.LayoutParams(2 * dp, 22 * dp);
            glp.topMargin = 6 * dp;
            glp.rightMargin = 6 * dp;
            contentRow.addView(guide, glp);
        }

        if (!row.isNotes) {
            TaskCheckboxView cb = new TaskCheckboxView(ctx, row.isSubtask);
            cb.bind(row.done, palette, row.isViewer, hapticsEnabled);
            if (!row.isViewer) {
                cb.setOnClickListener(v -> {
                    cb.animateToggleFeedback();
                    listener.onToggleTask(row.taskId);
                });
            }
            contentRow.addView(cb);
        }

        LinearLayout textCol = new LinearLayout(ctx);
        textCol.setOrientation(LinearLayout.VERTICAL);
        textCol.setPadding(row.isNotes ? 6 * dp : 4 * dp, 6 * dp, 0, 2 * dp);

        String primary = !row.title.isEmpty() ? row.title : (row.imageCount > 0 ? "Image" : row.details);
        TextView title = new TextView(ctx);
        title.setText(primary);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, row.isSubtask ? 14 : 15);
        title.setLineSpacing(3f * dp, 1f);
        title.setTextColor(row.done ? palette.muted : palette.foreground);
        if (row.done) {
            title.setPaintFlags(title.getPaintFlags() | Paint.STRIKE_THRU_TEXT_FLAG);
        }
        textCol.addView(title);

        if (!row.details.isEmpty() && (!row.title.isEmpty() || row.isNotes)) {
            TextView det = new TextView(ctx);
            det.setText(row.details);
            det.setMaxLines(row.isNotes ? 4 : 2);
            det.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            det.setLineSpacing(2f * dp, 1f);
            det.setTextColor(palette.muted);
            det.setPadding(0, 3 * dp, 0, 0);
            textCol.addView(det);
        }

        if (!row.reminderBadge.isEmpty() || row.imageCount > 0) {
            TextView meta = new TextView(ctx);
            StringBuilder sb = new StringBuilder();
            if (!row.reminderBadge.isEmpty()) sb.append("⏰ ").append(row.reminderBadge);
            if (row.imageCount > 0) {
                if (sb.length() > 0) sb.append("   ");
                sb.append("🖼 ").append(row.imageCount);
            }
            meta.setText(sb.toString());
            meta.setTypeface(mono);
            meta.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
            meta.setTextColor(palette.accentText);
            meta.setPadding(0, 5 * dp, 0, 0);
            textCol.addView(meta);
        }

        contentRow.addView(textCol, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        contentRow.setOnClickListener(v -> listener.onOpenItem(row.listId, row.taskId, row.isNotes));
        wrapper.addView(contentRow, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return wrapper;
    }

    private View buildAddRowView(Context ctx, int dp, String listId, boolean isNotes) {
        TextView add = new TextView(ctx);
        add.setText(isNotes ? "+ Add note" : "+ Add task");
        add.setTypeface(mono);
        add.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        add.setTextColor(palette.muted);
        add.setPadding(16 * dp, 11 * dp, 14 * dp, 12 * dp);
        add.setOnClickListener(v -> {
            if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
            listener.onQuickAdd(listId, isNotes);
        });
        return add;
    }

    private View buildCompletedHeaderView(Context ctx, int dp, String listId, int count, boolean expanded) {
        TextView toggle = new TextView(ctx);
        toggle.setText((expanded ? "▾ " : "▸ ") + "Completed (" + count + ")");
        toggle.setTypeface(mono);
        toggle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        toggle.setTextColor(palette.muted);
        toggle.setPadding(16 * dp, 8 * dp, 14 * dp, 11 * dp);
        toggle.setOnClickListener(v -> {
            if (hapticsEnabled) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
            if (expandedCompleted.contains(listId)) expandedCompleted.remove(listId);
            else expandedCompleted.add(listId);
            rebuildRows();
        });
        return toggle;
    }

    ItemTouchHelper createDragHelper() {
        return new ItemTouchHelper(new ItemTouchHelper.SimpleCallback(
                ItemTouchHelper.UP | ItemTouchHelper.DOWN, 0) {
            private int dragFrom = -1;
            private int dragTo = -1;

            @Override
            public int getMovementFlags(@NonNull RecyclerView rv, @NonNull RecyclerView.ViewHolder vh) {
                if (multiColumn) return 0;
                int pos = vh.getAdapterPosition();
                if (pos < 0 || pos >= rows.size()) return 0;
                Row r = rows.get(pos);
                if (r.type != TYPE_TASK || r.done || r.isViewer) return 0;
                return makeMovementFlags(ItemTouchHelper.UP | ItemTouchHelper.DOWN, 0);
            }

            @Override
            public void onSelectedChanged(RecyclerView.ViewHolder viewHolder, int actionState) {
                super.onSelectedChanged(viewHolder, actionState);
                if (actionState == ItemTouchHelper.ACTION_STATE_DRAG && viewHolder != null && hapticsEnabled) {
                    viewHolder.itemView.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
                }
            }

            @Override
            public boolean onMove(@NonNull RecyclerView rv, @NonNull RecyclerView.ViewHolder src,
                                  @NonNull RecyclerView.ViewHolder dst) {
                int from = src.getAdapterPosition();
                int to = dst.getAdapterPosition();
                if (from < 0 || to < 0 || from >= rows.size() || to >= rows.size()) return false;
                if (rows.get(to).type != TYPE_TASK || rows.get(to).done) return false;
                if (!rows.get(from).listId.equals(rows.get(to).listId)) return false;
                if (dragFrom == -1) dragFrom = from;
                dragTo = to;
                Collections.swap(rows, from, to);
                notifyItemMoved(from, to);
                return true;
            }

            @Override
            public void onSwiped(@NonNull RecyclerView.ViewHolder vh, int direction) {}

            @Override
            public void clearView(@NonNull RecyclerView rv, @NonNull RecyclerView.ViewHolder vh) {
                super.clearView(rv, vh);
                if (dragFrom != -1 && dragTo != -1 && dragFrom != dragTo && dragTo < rows.size()) {
                    if (hapticsEnabled) {
                        vh.itemView.performHapticFeedback(HapticFeedbackConstants.GESTURE_END);
                    }
                    Row moved = rows.get(dragTo);
                    Row prev = dragTo > 0 ? rows.get(dragTo - 1) : null;
                    if (prev != null && prev.type == TYPE_TASK && prev.listId.equals(moved.listId)) {
                        listener.onReorderTask(moved.taskId, moved.listId, prev.taskId, false);
                    } else {
                        listener.onReorderTask(moved.taskId, moved.listId, null, true);
                    }
                }
                dragFrom = -1;
                dragTo = -1;
            }
        });
    }

    static final class Holder extends RecyclerView.ViewHolder {
        final LinearLayout root;
        final int viewType;
        final int dp;

        Holder(LinearLayout root, int viewType, int dp) {
            super(root);
            this.root = root;
            this.viewType = viewType;
            this.dp = dp;
        }
    }
}
