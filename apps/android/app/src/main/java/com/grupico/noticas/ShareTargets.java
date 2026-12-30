package com.grupico.noticas;

import android.content.Context;
import android.content.Intent;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.graphics.drawable.Icon;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Set;

// Lists appear in Android's share sheet as shortcuts, so text can be shared straight into one.
final class ShareTargets {
    static final String CATEGORY = "com.grupico.noticas.category.LIST";
    // A shortcut also opens Noticas on its own, such as from the launcher before Android 13.
    static final String ADD_TASK = "com.grupico.noticas.ADD_TASK";
    static final String EXTRA_LIST = "com.grupico.noticas.LIST";
    private static final String PREFIX = "list:";
    private static final int LABEL_LIMIT = 100;

    private ShareTargets() {}

    static String listId(String shortcutId) {
        return shortcutId != null && shortcutId.startsWith(PREFIX) ? shortcutId.substring(PREFIX.length()) : null;
    }

    // Removes all dynamic share targets (e.g. on sign-out so private list/category names do not persist).
    static void clear(Context context) {
        ShortcutManager manager = context.getSystemService(ShortcutManager.class);
        if (manager == null) return;
        try {
            manager.removeAllDynamicShortcuts();
        } catch (IllegalStateException | IllegalArgumentException ignored) {
        }
    }

    // Lets Android rank the lists people share to most often.
    static void reportUsed(Context context, String listId) {
        ShortcutManager manager = context.getSystemService(ShortcutManager.class);
        if (manager != null) manager.reportShortcutUsed(PREFIX + listId);
    }

    static void replace(Context context, JSONArray targets) {
        ShortcutManager manager = context.getSystemService(ShortcutManager.class);
        if (manager == null) return;
        int limit = Math.min(targets.length(), Math.min(4, manager.getMaxShortcutCountPerActivity()));
        List<ShortcutInfo> shortcuts = new ArrayList<>();
        for (int index = 0; index < limit; index++) {
            JSONObject target = targets.optJSONObject(index);
            if (target == null) continue;
            String id = target.optString("id");
            String label = clip(target.optString("label"));
            if (id.isEmpty() || label.isEmpty()) continue;
            String longLabel = clip(target.optString("longLabel", label));
            Intent open = new Intent(ADD_TASK).setClass(context, BoardActivity.class).putExtra(EXTRA_LIST, id);
            ShortcutInfo.Builder shortcut = new ShortcutInfo.Builder(context, PREFIX + id)
                    .setShortLabel(label)
                    .setLongLabel(longLabel.isEmpty() ? label : longLabel)
                    .setIcon(Icon.createWithResource(context, LauncherIcons.currentIconRes(context)))
                    .setCategories(Set.of(CATEGORY))
                    .setLongLived(true)
                    .setRank(index)
                    .setIntent(open);
            // List names stay out of the launcher's long-press menu where Android allows it.
            if (Build.VERSION.SDK_INT >= 33) shortcut.setExcludedFromSurfaces(ShortcutInfo.SURFACE_LAUNCHER);
            shortcuts.add(shortcut.build());
        }
        try {
            if (shortcuts.isEmpty()) manager.removeAllDynamicShortcuts();
            else manager.setDynamicShortcuts(shortcuts);
        } catch (IllegalStateException | IllegalArgumentException rateLimitedOrInvalid) {
            // Android limits how often shortcuts change; the next workspace change tries again.
        }
    }

    private static String clip(String value) {
        String trimmed = value.trim();
        return trimmed.length() > LABEL_LIMIT ? trimmed.substring(0, LABEL_LIMIT) : trimmed;
    }
}
