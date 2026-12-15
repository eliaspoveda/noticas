package com.grupico.noticas;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.Collator;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * The order a list shows its items in, as the web board draws it (packages/core/src/model.js groupTasks,
 * sortedTaskGroups, sortOrderOf). A list holds tasks and notes in one order; an item marked `kind: "note"` is a note.
 */
final class TaskOrder {
    private TaskOrder() {}

    static final class Groups {
        final List<JSONObject> active = new ArrayList<>();
        final List<JSONObject> completed = new ArrayList<>();
        /** A subtask's id to its parent's, for subtasks drawn under the task just before them in their group. */
        final Map<String, String> parents = new HashMap<>();
    }

    /** core model isNote: a note is marked `kind: "note"`; an item with no kind is a task. */
    static boolean isNote(JSONObject item) {
        return item != null && "note".equals(item.optString("kind"));
    }

    /** manual, name or reminder. */
    static String sortOrderOf(JSONObject list) {
        String order = list != null ? list.optString("sortOrder", "") : "";
        if ("name".equals(order) || "reminder".equals(order)) return order;
        return "manual";
    }

    /** The tasks and the notes a list holds, added to counts {tasks, notes} (core model itemCounts). */
    static void addItemCounts(JSONObject list, int[] counts) {
        for (JSONObject t : items(list)) counts[isNote(t) ? 1 : 0]++;
    }

    /** "N tasks and M notes" when both are there, else only the one that is (text.js itemCount). */
    static String countWords(int tasks, int notes) {
        String t = tasks + " " + (tasks == 1 ? "task" : "tasks");
        String n = notes + " " + (notes == 1 ? "note" : "notes");
        if (tasks > 0 && notes > 0) return t + " and " + n;
        return notes > 0 ? n : t;
    }

    // Sorted, a list shows its tasks first and its notes after them: by name both are sorted; by reminder notes
    // have none to sort by and keep their own order. Notes are never done, so they are all among the open items.
    static Groups sortedTaskGroups(JSONObject list) {
        Groups g = new Groups();
        for (JSONObject t : items(list)) {
            if (t.optBoolean("done") && !isNote(t)) g.completed.add(t);
            else g.active.add(t);
        }
        // Completed: most recently completed first (completedTasks). List.sort is stable, as Array.sort is.
        g.completed.sort((a, b) -> Long.compare(b.optLong("completedOrder", 0), a.optLong("completedOrder", 0)));
        linkParents(g.active, g.parents);
        linkParents(g.completed, g.parents);
        String order = sortOrderOf(list);
        if ("manual".equals(order)) return g;
        Comparator<JSONObject> compare = "name".equals(order) ? BY_NAME : BY_REMINDER;
        List<JSONObject> tasks = new ArrayList<>();
        List<JSONObject> notes = new ArrayList<>();
        for (JSONObject t : g.active) (isNote(t) ? notes : tasks).add(t);
        List<JSONObject> active = sortBlocks(tasks, g.parents, compare);
        if ("name".equals(order)) notes.sort(BY_NAME);
        g.active.clear();
        g.active.addAll(active);
        g.active.addAll(notes);
        if ("name".equals(order)) {
            List<JSONObject> completed = sortBlocks(g.completed, g.parents, compare);
            g.completed.clear();
            g.completed.addAll(completed);
        }
        return g;
    }

    private static List<JSONObject> items(JSONObject list) {
        List<JSONObject> out = new ArrayList<>();
        JSONArray tasks = list != null ? list.optJSONArray("tasks") : null;
        if (tasks != null) for (int i = 0; i < tasks.length(); i++) {
            JSONObject t = tasks.optJSONObject(i);
            if (t != null) out.add(t);
        }
        return out;
    }

    private static void linkParents(List<JSONObject> group, Map<String, String> parents) {
        String root = null;
        for (JSONObject t : group) {
            String parentId = t.optString("parentId", "");
            if (root != null && !parentId.isEmpty() && parentId.equals(root)) parents.put(t.optString("id"), root);
            // A note has no subtasks, so a task after it stands on its own.
            else root = isNote(t) ? null : t.optString("id");
        }
    }

    // A task moves with its subtasks below it, and the subtasks are sorted among themselves.
    private static List<JSONObject> sortBlocks(List<JSONObject> items, Map<String, String> parents, Comparator<JSONObject> compare) {
        List<List<JSONObject>> blocks = new ArrayList<>();
        for (JSONObject t : items) {
            if (parents.containsKey(t.optString("id")) && !blocks.isEmpty()) blocks.get(blocks.size() - 1).add(t);
            else {
                List<JSONObject> b = new ArrayList<>();
                b.add(t);
                blocks.add(b);
            }
        }
        blocks.sort((a, b) -> compare.compare(a.get(0), b.get(0)));
        List<JSONObject> out = new ArrayList<>();
        for (List<JSONObject> b : blocks) {
            out.add(b.get(0));
            List<JSONObject> children = new ArrayList<>(b.subList(1, b.size()));
            children.sort(compare);
            out.addAll(children);
        }
        return out;
    }

    /** core model itemName: the title, or the first line of the text, or Image for a note of only images. */
    static String itemName(JSONObject item) {
        String title = item.optString("title", "");
        if (!title.isEmpty()) return title;
        String details = item.optString("details", "").trim();
        int nl = details.indexOf('\n');
        String line = (nl >= 0 ? details.substring(0, nl) : details).trim();
        if (!line.isEmpty()) return line;
        JSONArray images = item.optJSONArray("images");
        return images != null && images.length() > 0 ? "Image" : "";
    }

    // localeCompare(..., { sensitivity: 'base', numeric: true }): case and accents ignored, numbers by value.
    private static final Comparator<JSONObject> BY_NAME = (a, b) -> naturalCompare(itemName(a), itemName(b));

    private static final ThreadLocal<Locale> CACHED_LOCALE = new ThreadLocal<>();
    private static final ThreadLocal<Collator> CACHED_COLLATOR = new ThreadLocal<>();

    private static Collator primaryCollator() {
        Locale loc = Locale.getDefault();
        Collator c = CACHED_COLLATOR.get();
        if (c == null || !loc.equals(CACHED_LOCALE.get())) {
            c = Collator.getInstance(loc);
            c.setStrength(Collator.PRIMARY);
            CACHED_LOCALE.set(loc);
            CACHED_COLLATOR.set(c);
        }
        return c;
    }

    private static String stripLeadingZeros(String s) {
        int i = 0;
        int last = s.length() - 1;
        while (i < last && s.charAt(i) == '0') i++;
        return i == 0 ? s : s.substring(i);
    }

    static int naturalCompare(String a, String b) {
        Collator collator = primaryCollator();
        int i = 0, j = 0;
        while (i < a.length() && j < b.length()) {
            boolean da = Character.isDigit(a.charAt(i)), db = Character.isDigit(b.charAt(j));
            int ei = i, ej = j;
            while (ei < a.length() && Character.isDigit(a.charAt(ei)) == da) ei++;
            while (ej < b.length() && Character.isDigit(b.charAt(ej)) == db) ej++;
            String ca = a.substring(i, ei), cb = b.substring(j, ej);
            int c;
            if (da && db) {
                String na = stripLeadingZeros(ca), nb = stripLeadingZeros(cb);
                c = na.length() != nb.length() ? Integer.compare(na.length(), nb.length()) : na.compareTo(nb);
            } else {
                c = collator.compare(ca, cb);
            }
            if (c != 0) return c;
            i = ei;
            j = ej;
        }
        return Integer.compare(a.length() - i, b.length() - j);
    }

    // Tasks with a reminder first, soonest first; those without keep their own order after them.
    private static String reminderKey(JSONObject t) {
        JSONObject r = t.optJSONObject("reminder");
        if (r == null) return null;
        String time = r.optString("time", "");
        return r.optString("date") + "T" + (time.isEmpty() ? "09:00" : time);
    }

    private static final Comparator<JSONObject> BY_REMINDER = (a, b) -> {
        String x = reminderKey(a), y = reminderKey(b);
        if (x == null ? y == null : x.equals(y)) return 0;
        if (x == null) return 1;
        if (y == null) return -1;
        return x.compareTo(y);
    };
}
