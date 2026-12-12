package com.grupico.noticas;

import android.content.Context;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.CheckBox;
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
 * Flat virtualized RecyclerView adapter for the active category's lists, tasks, subtasks, notes,
 * quick-add rows, and collapsible completed sections — zero WebView / DOM overhead.
 */
final class BoardAdapter extends RecyclerView.Adapter<BoardAdapter.Holder> {
    static final int TYPE_LIST_HEADER = 0;
    static final int TYPE_TASK = 1;
    static final int TYPE_ADD_ROW = 2;
    static final int TYPE_COMPLETED_HEADER = 3;

    static final class Row {
        final int type;
        final String key;
        final String listId;
        final String listName;
        final boolean isNotes;
        final boolean isShared;
        final boolean isUnavailable;
        final String taskId;
        final String title;
        final String details;
        final boolean done;
        final boolean isSubtask;
        final String reminderBadge;
        final int imageCount;
        final int completedCount;
        final boolean completedExpanded;

        Row(int type, String key, String listId, String listName, boolean isNotes, boolean isShared,
            boolean isUnavailable, String taskId, String title, String details, boolean done,
            boolean isSubtask, String reminderBadge, int imageCount, int completedCount, boolean completedExpanded) {
            this.type = type;
            this.key = key;
            this.listId = listId;
            this.listName = listName;
            this.isNotes = isNotes;
            this.isShared = isShared;
            this.isUnavailable = isUnavailable;
            this.taskId = taskId;
            this.title = title;
            this.details = details;
            this.done = done;
            this.isSubtask = isSubtask;
            this.reminderBadge = reminderBadge;
            this.imageCount = imageCount;
            this.completedCount = completedCount;
            this.completedExpanded = completedExpanded;
        }
    }

    interface Listener {
        void onListMenu(String listId, String listName, boolean isNotes, boolean isShared);
        void onQuickAdd(String listId, boolean isNotes);
        void onToggleTask(String taskId);
        void onOpenItem(String listId, String taskId, boolean isNotes);
        void onReorderTask(String taskId, String targetListId, String afterTaskId, boolean first);
    }

    private final Listener listener;
    private final Typeface mono;
    private ThemePalette palette;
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

    void submitCategory(JSONObject category) {
        this.currentCategory = category;
        rebuildRows();
    }

    private void rebuildRows() {
        List<Row> next = new ArrayList<>();
        if (currentCategory != null) {
            JSONArray lists = currentCategory.optJSONArray("lists");
            if (lists != null) {
                for (int i = 0; i < lists.length(); i++) {
                    JSONObject list = lists.optJSONObject(i);
                    if (list == null) continue;
                    String listId = list.optString("id");
                    String listName = list.optString("name", "List");
                    boolean isNotes = "notes".equals(list.optString("kind"));
                    boolean isShared = !list.optString("sharedId").isEmpty();
                    boolean isUnavailable = !list.optString("unavailable").isEmpty();

                    next.add(new Row(TYPE_LIST_HEADER, "hdr:" + listId, listId, listName,
                            isNotes, isShared, isUnavailable, "", "", "", false, false, "", 0, 0, false));

                    if (isUnavailable) continue;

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

                    for (JSONObject t : open) {
                        next.add(taskRow(listId, listName, isNotes, isShared, t));
                    }

                    next.add(new Row(TYPE_ADD_ROW, "add:" + listId, listId, listName,
                            isNotes, isShared, false, "", "", "", false, false, "", 0, 0, false));

                    if (!completed.isEmpty()) {
                        boolean expanded = expandedCompleted.contains(listId);
                        next.add(new Row(TYPE_COMPLETED_HEADER, "cmp:" + listId, listId, listName,
                                false, isShared, false, "", "", "", false, false, "", 0, completed.size(), expanded));
                        if (expanded) {
                            for (JSONObject t : completed) {
                                next.add(taskRow(listId, listName, false, isShared, t));
                            }
                        }
                    }
                }
            }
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
                        && a.title.equals(b.title)
                        && a.details.equals(b.details)
                        && a.done == b.done
                        && a.isSubtask == b.isSubtask
                        && a.reminderBadge.equals(b.reminderBadge)
                        && a.imageCount == b.imageCount
                        && a.completedCount == b.completedCount
                        && a.completedExpanded == b.completedExpanded;
            }
        });
        rows.clear();
        rows.addAll(next);
        diff.dispatchUpdatesTo(this);
    }

    private Row taskRow(String listId, String listName, boolean isNotes, boolean isShared, JSONObject t) {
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
        return new Row(TYPE_TASK, "tsk:" + id, listId, listName, isNotes, isShared, false,
                id, title, details, done, isSub, badge, imgCount, 0, false);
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

        if (row.type == TYPE_LIST_HEADER) {
            h.root.setOrientation(LinearLayout.HORIZONTAL);
            h.root.setGravity(Gravity.CENTER_VERTICAL);
            h.root.setPadding(16 * dp, 18 * dp, 12 * dp, 8 * dp);

            TextView title = new TextView(ctx);
            String label = row.listName + (row.isShared ? "  [shared]" : "") + (row.isNotes ? "  · notes" : "");
            title.setText(label);
            title.setTypeface(mono, Typeface.BOLD);
            title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            title.setTextColor(palette.accentText);
            h.root.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

            TextView more = new TextView(ctx);
            more.setText("⋯");
            more.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
            more.setTextColor(palette.muted);
            more.setPadding(12 * dp, 4 * dp, 8 * dp, 4 * dp);
            more.setOnClickListener(v -> listener.onListMenu(row.listId, row.listName, row.isNotes, row.isShared));
            h.root.addView(more);
        } else if (row.type == TYPE_ADD_ROW) {
            h.root.setOrientation(LinearLayout.HORIZONTAL);
            h.root.setPadding(16 * dp, 6 * dp, 16 * dp, 10 * dp);
            TextView add = new TextView(ctx);
            add.setText(row.isNotes ? "+ Add note" : "+ Add task");
            add.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
            add.setTextColor(palette.muted);
            add.setPadding(10 * dp, 8 * dp, 10 * dp, 8 * dp);
            add.setOnClickListener(v -> listener.onQuickAdd(row.listId, row.isNotes));
            h.root.addView(add, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        } else if (row.type == TYPE_COMPLETED_HEADER) {
            h.root.setOrientation(LinearLayout.HORIZONTAL);
            h.root.setPadding(20 * dp, 6 * dp, 16 * dp, 8 * dp);
            TextView toggle = new TextView(ctx);
            toggle.setText((row.completedExpanded ? "▾ " : "▸ ") + "Completed (" + row.completedCount + ")");
            toggle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            toggle.setTextColor(palette.muted);
            toggle.setOnClickListener(v -> {
                if (expandedCompleted.contains(row.listId)) expandedCompleted.remove(row.listId);
                else expandedCompleted.add(row.listId);
                rebuildRows();
            });
            h.root.addView(toggle);
        } else {
            // TYPE_TASK / NOTE
            h.root.setOrientation(LinearLayout.HORIZONTAL);
            h.root.setGravity(Gravity.TOP);
            int leftPad = (row.isSubtask ? 36 : 16) * dp;
            h.root.setPadding(leftPad, 6 * dp, 16 * dp, 6 * dp);

            LinearLayout card = new LinearLayout(ctx);
            card.setOrientation(LinearLayout.HORIZONTAL);
            card.setGravity(Gravity.TOP);
            card.setPadding(12 * dp, 10 * dp, 12 * dp, 10 * dp);
            GradientDrawable bg = new GradientDrawable();
            bg.setColor(palette.card);
            bg.setCornerRadius(10 * dp);
            card.setBackground(bg);

            if (!row.isNotes) {
                CheckBox cb = new CheckBox(ctx);
                cb.setChecked(row.done);
                cb.setOnClickListener(v -> listener.onToggleTask(row.taskId));
                card.addView(cb, new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            }

            LinearLayout textCol = new LinearLayout(ctx);
            textCol.setOrientation(LinearLayout.VERTICAL);
            textCol.setPadding(row.isNotes ? 2 * dp : 6 * dp, 2 * dp, 0, 0);

            String primary = !row.title.isEmpty() ? row.title : (row.imageCount > 0 ? "Image" : row.details);
            TextView title = new TextView(ctx);
            title.setText(primary);
            title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            title.setTextColor(row.done ? palette.muted : palette.foreground);
            if (row.done) {
                title.setPaintFlags(title.getPaintFlags() | Paint.STRIKE_THRU_TEXT_FLAG);
            }
            textCol.addView(title);

            if (!row.details.isEmpty() && (!row.title.isEmpty() || row.isNotes)) {
                TextView det = new TextView(ctx);
                det.setText(row.details);
                det.setMaxLines(3);
                det.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                det.setTextColor(palette.muted);
                det.setPadding(0, 2 * dp, 0, 0);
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
                meta.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                meta.setTextColor(palette.accentText);
                meta.setPadding(0, 4 * dp, 0, 0);
                textCol.addView(meta);
            }

            card.addView(textCol, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
            card.setOnClickListener(v -> listener.onOpenItem(row.listId, row.taskId, row.isNotes));
            h.root.addView(card, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        }
    }

    ItemTouchHelper createDragHelper() {
        return new ItemTouchHelper(new ItemTouchHelper.SimpleCallback(
                ItemTouchHelper.UP | ItemTouchHelper.DOWN, 0) {
            private int dragFrom = -1;
            private int dragTo = -1;

            @Override
            public int getMovementFlags(@NonNull RecyclerView rv, @NonNull RecyclerView.ViewHolder vh) {
                int pos = vh.getAdapterPosition();
                if (pos < 0 || pos >= rows.size()) return 0;
                Row r = rows.get(pos);
                if (r.type != TYPE_TASK || r.done) return 0;
                return makeMovementFlags(ItemTouchHelper.UP | ItemTouchHelper.DOWN, 0);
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
