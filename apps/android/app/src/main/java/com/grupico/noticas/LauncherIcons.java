package com.grupico.noticas;

import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;

/**
 * Preset Android launcher icon colours matching Noticas's original themes plus selected Omarchy themes.
 * Switching toggles {@code <activity-alias>} components in {@link #applyPending(Context)} when the app
 * leaves the foreground, avoiding mid-session process kills while keeping {@link BoardActivity} always enabled.
 */
final class LauncherIcons {
    static final String DEFAULT_ID = "noticas-light";
    private static final String PREF_KEY = "launcher_icon";
    private static final String PREF_PENDING = "launcher_icon_pending";
    private static final String NAMESPACE = "com.grupico.noticas";

    static final class Option {
        final String id;
        final String label;
        final String aliasName;
        final int iconRes;
        final int backgroundColor;
        final int markColor;

        Option(String id, String label, String aliasName, int iconRes, int backgroundColor, int markColor) {
            this.id = id;
            this.label = label;
            this.aliasName = aliasName;
            this.iconRes = iconRes;
            this.backgroundColor = backgroundColor;
            this.markColor = markColor;
        }
    }

    static final Option[] ALL = {
            new Option("noticas-light", "Noticas Light", ".MainActivity",
                    R.mipmap.ic_launcher, 0xFF2546E8, 0xFFFFFFFF),
            new Option("noticas-dark", "Noticas Dark", ".LauncherIconNoticasDark",
                    R.mipmap.ic_launcher_noticas_dark, 0xFF171A21, 0xFF4DA3FF),
            new Option("miri-rosa", "Rosa Miri", ".LauncherIconMiriRosa",
                    R.mipmap.ic_launcher_miri_rosa, 0xFFEC4D8F, 0xFFFFFFFF),
            new Option("violet-light", "Violet Light", ".LauncherIconVioletLight",
                    R.mipmap.ic_launcher_violet_light, 0xFF6D4AFF, 0xFFFFFFFF),
            new Option("violet-dark", "Violet Dark", ".LauncherIconVioletDark",
                    R.mipmap.ic_launcher_violet_dark, 0xFF1F1F1F, 0xFFA18BFF),
            new Option("poppy-light", "Poppy Light", ".LauncherIconPoppyLight",
                    R.mipmap.ic_launcher_poppy_light, 0xFFDC4C3E, 0xFFFFFFFF),
            new Option("poppy-dark", "Poppy Dark", ".LauncherIconPoppyDark",
                    R.mipmap.ic_launcher_poppy_dark, 0xFF282828, 0xFFFF7F74),
            new Option("catppuccin", "Catppuccin", ".LauncherIconCatppuccin",
                    R.mipmap.ic_launcher_catppuccin, 0xFF1E1E2E, 0xFF89B4FA),
            new Option("catppuccin-latte", "Catppuccin Latte", ".LauncherIconCatppuccinLatte",
                    R.mipmap.ic_launcher_catppuccin_latte, 0xFFEFF1F5, 0xFF1E66F5),
            new Option("tokyo-night", "Tokyo Night", ".LauncherIconTokyoNight",
                    R.mipmap.ic_launcher_tokyo_night, 0xFF1A1B26, 0xFF7AA2F7),
            new Option("kanagawa", "Kanagawa", ".LauncherIconKanagawa",
                    R.mipmap.ic_launcher_kanagawa, 0xFF1F1F28, 0xFFDCD7BA),
    };

    private LauncherIcons() {}

    static Option byId(String id) {
        if (id != null) {
            for (Option o : ALL) {
                if (o.id.equals(id)) return o;
            }
        }
        return ALL[0];
    }

    static String normalize(String id) {
        return byId(id).id;
    }

    static String currentId(Context context) {
        return normalize(prefs(context).getString(PREF_KEY, DEFAULT_ID));
    }

    static int currentIconRes(Context context) {
        return byId(currentId(context)).iconRes;
    }

    static boolean choose(Context context, String id) {
        String normalized = normalize(id);
        SharedPreferences p = prefs(context);
        if (normalized.equals(normalize(p.getString(PREF_KEY, DEFAULT_ID)))) return false;
        p.edit().putString(PREF_KEY, normalized).putBoolean(PREF_PENDING, true).apply();
        return true;
    }

    /** Applies any pending launcher alias switch once the activity moves to the background. */
    static boolean applyPending(Context context) {
        SharedPreferences p = prefs(context);
        if (!p.getBoolean(PREF_PENDING, false)) return false;
        Option target = byId(p.getString(PREF_KEY, DEFAULT_ID));
        if (applyAlias(context, target)) {
            p.edit().putBoolean(PREF_PENDING, false).apply();
            return true;
        }
        return false;
    }

    private static boolean applyAlias(Context context, Option target) {
        PackageManager pm = context.getPackageManager();
        if (pm == null) return false;
        String pkg = context.getPackageName();
        try {
            // Enable the chosen alias first so Android never sees zero launcher entries.
            ComponentName targetComponent = new ComponentName(pkg, NAMESPACE + target.aliasName);
            int targetState = pm.getComponentEnabledSetting(targetComponent);
            boolean alreadyEnabled = targetState == PackageManager.COMPONENT_ENABLED_STATE_ENABLED
                    || (targetState == PackageManager.COMPONENT_ENABLED_STATE_DEFAULT && DEFAULT_ID.equals(target.id));
            if (!alreadyEnabled) {
                pm.setComponentEnabledSetting(targetComponent,
                        PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
                        PackageManager.DONT_KILL_APP);
            }
            for (Option o : ALL) {
                if (o == target) continue;
                ComponentName other = new ComponentName(pkg, NAMESPACE + o.aliasName);
                int state = pm.getComponentEnabledSetting(other);
                boolean alreadyDisabled = state == PackageManager.COMPONENT_ENABLED_STATE_DISABLED
                        || (state == PackageManager.COMPONENT_ENABLED_STATE_DEFAULT && !DEFAULT_ID.equals(o.id));
                if (!alreadyDisabled) {
                    pm.setComponentEnabledSetting(other,
                            PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                            PackageManager.DONT_KILL_APP);
                }
            }
            return true;
        } catch (IllegalArgumentException | SecurityException ignored) {
            return false;
        }
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("noticas_ui", Context.MODE_PRIVATE);
    }
}
