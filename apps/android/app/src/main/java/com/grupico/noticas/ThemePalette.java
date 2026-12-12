package com.grupico.noticas;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * All 25 Noticas colour themes (6 light, 19 dark) with exact hex values from `packages/board/src/styles.css`.
 * Pure integer ARGB constants so palette resolution has zero runtime parsing cost and works in host JVM unit tests.
 */
public final class ThemePalette {
    public final String id;
    public final String label;
    public final boolean dark;
    public final int background;
    public final int surface;
    public final int card;
    public final int foreground;
    public final int muted;
    public final int accent;
    public final int accentText;
    public final int danger;
    public final int success;

    private ThemePalette(
            String id, String label, boolean dark,
            int background, int surface, int card, int foreground, int muted,
            int accent, int accentText, int danger, int success) {
        this.id = id;
        this.label = label;
        this.dark = dark;
        this.background = background;
        this.surface = surface;
        this.card = card;
        this.foreground = foreground;
        this.muted = muted;
        this.accent = accent;
        this.accentText = accentText;
        this.danger = danger;
        this.success = success;
    }

    public static final String[] LIGHT_IDS = {
            "catppuccin-latte", "rose-pine", "flexoki-light", "lupine", "white", "miri-rosa"
    };

    public static final String[] DARK_IDS = {
            "tokyo-night", "gruvbox", "kanagawa", "anduril-bluechip", "catppuccin",
            "ethereal", "everforest", "hackerman", "jade-horse", "last-horizon",
            "lumon", "matte-black", "miasma", "nord", "retro-82",
            "ristretto", "solitude", "starship", "vantablack"
    };

    private static final Map<String, ThemePalette> ALL;

    static {
        Map<String, ThemePalette> m = new LinkedHashMap<>();
        // 6 Light palettes
        put(m, "catppuccin-latte", "Catppuccin Latte", false,
                0xFFeff1f5, 0xFFe3e4e8, 0xFFdce0e8, 0xFF4c4f69, 0xFF6c6f85,
                0xFF1e66f5, 0xFF024edc, 0xFFb90a31, 0xFF1b6a03);
        put(m, "rose-pine", "Rosé Pine Dawn", false,
                0xFFfaf4ed, 0xFFede7e1, 0xFFf2e9e1, 0xFF575279, 0xFF797593,
                0xFF56949f, 0xFF286772, 0xFF93465d, 0xFF256680);
        put(m, "flexoki-light", "Flexoki Light", false,
                0xFFfffcf0, 0xFFf2efe4, 0xFFe6e4d9, 0xFF100f0f, 0xFF6f6e69,
                0xFF205ea6, 0xFF205ea6, 0xFFb02d25, 0xFF566506);
        put(m, "lupine", "Lupine", false,
                0xFFfafafa, 0xFFececec, 0xFFf5f5f5, 0xFF212121, 0xFF616161,
                0xFF3264eb, 0xFF164ee5, 0xFFb6202d, 0xFF4a2fd0);
        put(m, "white", "White", false,
                0xFFffffff, 0xFFf5f5f5, 0xFFebebeb, 0xFF000000, 0xFF616161,
                0xFF6e6e6e, 0xFF616161, 0xFFba212e, 0xFF3a3a3a);
        put(m, "miri-rosa", "Rosa Miri", false,
                0xFFfff5f9, 0xFFfde8f0, 0xFFf9dbe7, 0xFF5b2c4a, 0xFF8e5c7a,
                0xFFec4d8f, 0xFFba1459, 0xFFb0331d, 0xFF256b57);

        // 19 Dark palettes
        put(m, "tokyo-night", "Tokyo Night", true,
                0xFF1a1b26, 0xFF13141c, 0xFF24283b, 0xFFa9b1d6, 0xFF787fa8,
                0xFF7aa2f7, 0xFF7aa2f7, 0xFFf7768e, 0xFF9ece6a);
        put(m, "gruvbox", "Gruvbox", true,
                0xFF282828, 0xFF1e1e1e, 0xFF3c3836, 0xFFd4be98, 0xFF928374,
                0xFF7daea3, 0xFF7daea3, 0xFFef6e66, 0xFFa9b665);
        put(m, "kanagawa", "Kanagawa", true,
                0xFF1f1f28, 0xFF17171e, 0xFF223249, 0xFFdcd7ba, 0xFF8c8b7e,
                0xFFdcd7ba, 0xFFdcd7ba, 0xFFed6766, 0xFF83a277);
        put(m, "anduril-bluechip", "Anduril Bluechip", true,
                0xFF0a0b0c, 0xFF060707, 0xFF1a1c1e, 0xFFd6d4cd, 0xFF87898c,
                0xFF3d7bff, 0xFF407dff, 0xFFdc5663, 0xFF8fa67a);
        put(m, "catppuccin", "Catppuccin Mocha", true,
                0xFF1e1e2e, 0xFF161622, 0xFF313244, 0xFFcdd6f4, 0xFF9399b2,
                0xFF89b4fa, 0xFF89b4fa, 0xFFf38ba8, 0xFFa6e3a1);
        put(m, "ethereal", "Ethereal", true,
                0xFF060b1e, 0xFF040816, 0xFF131a3a, 0xFFffcead, 0xFF8a99cc,
                0xFF7d82d9, 0xFF7d82d9, 0xFFed5b5a, 0xFF92a593);
        put(m, "everforest", "Everforest", true,
                0xFF2d353b, 0xFF21272c, 0xFF343f44, 0xFFd3c6aa, 0xFF859289,
                0xFF7fbbb3, 0xFF7fbbb3, 0xFFe78284, 0xFFa7c080);
        put(m, "hackerman", "Hackerman", true,
                0xFF0b0c16, 0xFF080910, 0xFF151828, 0xFFddf7ff, 0xFF7885a6,
                0xFF82fb9c, 0xFF82fb9c, 0xFFe25a66, 0xFF4fe88f);
        put(m, "jade-horse", "Jade Horse", true,
                0xFF142620, 0xFF0f1e19, 0xFF203b31, 0xFFdfede5, 0xFF83a698,
                0xFF8bcbb1, 0xFF8bcbb1, 0xFFd88d91, 0xFF8bcbb1);
        put(m, "last-horizon", "Last Horizon", true,
                0xFF0c0b0c, 0xFF090809, 0xFF191719, 0xFFfafcfb, 0xFF998e91,
                0xFFb59790, 0xFFb59790, 0xFFc38b7b, 0xFF87a9b0);
        put(m, "lumon", "Lumon", true,
                0xFF16242d, 0xFF101b21, 0xFF1b2d40, 0xFFd6e2ee, 0xFF7a94ab,
                0xFF8bc9eb, 0xFF8bc9eb, 0xFFe6707a, 0xFF659abf);
        put(m, "matte-black", "Matte Black", true,
                0xFF121212, 0xFF0d0d0d, 0xFF1e1e1e, 0xFFbebebe, 0xFF7a7a7a,
                0xFFe68e0d, 0xFFe68e0d, 0xFFd46363, 0xFFffc107);
        put(m, "miasma", "Miasma", true,
                0xFF222222, 0xFF191919, 0xFF2c2c2c, 0xFFc2c2b0, 0xFF888878,
                0xFF78824b, 0xFF8b9757, 0xFFe56974, 0xFF719b71);
        put(m, "nord", "Nord", true,
                0xFF2e3440, 0xFF222730, 0xFF3b4252, 0xFFd8dee9, 0xFF8893a8,
                0xFF81a1c1, 0xFF88a6c4, 0xFFd39298, 0xFFa3be8c);
        put(m, "retro-82", "Retro 82", true,
                0xFF05182e, 0xFF031222, 0xFF0a2540, 0xFFf6dcac, 0xFF6da8b5,
                0xFFfaa968, 0xFFfaa968, 0xFFf85525, 0xFF029aaa);
        put(m, "ristretto", "Ristretto", true,
                0xFF2c2525, 0xFF211b1b, 0xFF3d2f2a, 0xFFe6d9db, 0xFF9e9294,
                0xFFf38d70, 0xFFf38d70, 0xFFfd6883, 0xFFadda78);
        put(m, "solitude", "Solitude", true,
                0xFF101315, 0xFF0c0e10, 0xFF1c2124, 0xFFcacccc, 0xFF83888f,
                0xFF798186, 0xFF81898d, 0xFFe25a66, 0xFF9fa5a9);
        put(m, "starship", "Starship", true,
                0xFF1c1c1e, 0xFF161618, 0xFF2c2c2e, 0xFFf5f5f7, 0xFF98989d,
                0xFFff9f0a, 0xFFff9f0a, 0xFFff5f4a, 0xFFff9f0a);
        put(m, "vantablack", "Vantablack", true,
                0xFF000000, 0xFF090909, 0xFF1a1a1a, 0xFFffffff, 0xFF9a9a9a,
                0xFF8d8d8d, 0xFF8d8d8d, 0xFFe25c68, 0xFFb6b6b6);
        ALL = Collections.unmodifiableMap(m);
    }

    private static void put(
            Map<String, ThemePalette> m, String id, String label, boolean dark,
            int bg, int surf, int card, int fg, int muted, int accent, int accentText, int danger, int success) {
        m.put(id, new ThemePalette(id, label, dark, bg, surf, card, fg, muted, accent, accentText, danger, success));
    }

    public static Map<String, ThemePalette> all() {
        return ALL;
    }

    public static ThemePalette byId(String id) {
        ThemePalette found = ALL.get(id);
        return found != null ? found : ALL.get("catppuccin-latte");
    }

    public static ThemePalette resolve(String mode, String lightId, String darkId, boolean systemDark) {
        boolean useDark = "dark".equals(mode) || ("auto".equals(mode) && systemDark);
        String chosen = useDark ? darkId : lightId;
        ThemePalette p = ALL.get(chosen);
        if (p != null) return p;
        return ALL.get(useDark ? "tokyo-night" : "catppuccin-latte");
    }
}
