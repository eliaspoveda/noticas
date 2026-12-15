package com.grupico.noticas;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Archived categories (`packages/core/src/model.js` isArchivedCategory, shownCategories): an archived category is
 * out of sight but kept whole, still editable and still counted. The bar and the top bar show the categories in use,
 * and an archived one only while it is open, at the end. What something can be put into leaves archived ones out,
 * except the one it is in.
 */
final class ArchivedCategories {
    private ArchivedCategories() {}

    static boolean isArchived(JSONObject category) {
        return category != null && category.has("archivedAt") && !category.isNull("archivedAt");
    }

    /** The categories the bar shows: those not archived, then the open one if it is archived. */
    static JSONArray shown(JSONArray categories, String selectedId) {
        JSONArray out = new JSONArray();
        if (categories == null) return out;
        JSONObject open = null;
        for (int i = 0; i < categories.length(); i++) {
            JSONObject c = categories.optJSONObject(i);
            if (c == null) continue;
            if (!isArchived(c)) out.put(c);
            else if (c.optString("id").equals(selectedId)) open = c;
        }
        if (open != null) out.put(open);
        return out;
    }

    /** The categories something can be put into: those not archived, and `keepId`, the one it is in. */
    static JSONArray destinations(JSONArray categories, String keepId) {
        JSONArray out = new JSONArray();
        if (categories == null) return out;
        for (int i = 0; i < categories.length(); i++) {
            JSONObject c = categories.optJSONObject(i);
            if (c != null && (!isArchived(c) || c.optString("id").equals(keepId))) out.put(c);
        }
        return out;
    }

    static int count(JSONArray categories) {
        int n = 0;
        for (int i = 0; categories != null && i < categories.length(); i++) if (isArchived(categories.optJSONObject(i))) n++;
        return n;
    }

    /** How many categories are in use, not archived. */
    static int inUse(JSONArray categories) {
        return (categories != null ? categories.length() : 0) - count(categories);
    }

    /** The open reminders in a category, which won't go off while it is archived. */
    static int reminders(JSONObject category) {
        int n = 0;
        JSONArray lists = category != null ? category.optJSONArray("lists") : null;
        for (int i = 0; lists != null && i < lists.length(); i++) {
            JSONObject l = lists.optJSONObject(i);
            JSONArray tasks = l != null ? l.optJSONArray("tasks") : null;
            for (int j = 0; tasks != null && j < tasks.length(); j++) {
                JSONObject t = tasks.optJSONObject(j);
                if (t != null && !t.optBoolean("done") && t.optJSONObject("reminder") != null) n++;
            }
        }
        return n;
    }

    /** The toast after archiving (text.js phrases.archived). */
    static String archivedMessage(String name, int reminders) {
        String paused = reminders == 0 ? ""
                : (reminders == 1 ? "1 reminder" : reminders + " reminders") + " won’t go off while it’s archived. ";
        return "“" + name + "” archived. " + paused + "Find it in Manage categories.";
    }

    static String countLabel(int n) {
        return "Archived (" + n + ")";
    }
}
