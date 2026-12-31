package com.grupico.noticas;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

/**
 * All 31 Noticas colour themes (9 light, 22 dark) with exact hex values and Omarchy CSS role tokens
 * from `packages/board/src/styles.css`. Pure integer ARGB arithmetic so palette resolution has zero
 * runtime parsing cost and works in host JVM unit tests.
 */
public final class ThemePalette {
    /**
     * Optional shape & surface treatment for a theme. Omarchy themes share {@link #OMARCHY}
     * (0dp corners, 2dp accent-framed panels, no drop shadow or blur); Noticas's own set rounded
     * corners and Sans, and others could add elevation, gradient endpoints, or dialog window blur
     * without changing UI code.
     */
    public static final class Surface {
        public static final Surface OMARCHY = new Surface(0f, 0f, 0f, 0f, 0f, 2f, 0f, 0f, 0, 0, 0f, "mono", 0, true);

        public final float radiusControlDp;
        public final float radiusCardDp;
        public final float radiusPanelDp;
        public final float radiusChipDp;
        public final float radiusCheckDp;
        public final float panelBorderDp;
        public final float cardElevationDp;
        public final float panelElevationDp;
        public final int paperGradientEnd;    // 0 = solid background
        public final int surfaceGradientEnd;  // 0 = solid surface
        public final float blurRadiusDp;      // 0 = opaque (no window blur)
        public final String font;             // "mono" or "sans"
        public final int panelBorder;         // 0 = the accent frames panels
        public final boolean chosenEdge;      // whether the accent frames a chosen option, over its tint

        public Surface(
                float radiusControlDp, float radiusCardDp, float radiusPanelDp,
                float radiusChipDp, float radiusCheckDp, float panelBorderDp,
                float cardElevationDp, float panelElevationDp,
                int paperGradientEnd, int surfaceGradientEnd, float blurRadiusDp, String font, int panelBorder, boolean chosenEdge) {
            this.radiusControlDp = radiusControlDp;
            this.radiusCardDp = radiusCardDp;
            this.radiusPanelDp = radiusPanelDp;
            this.radiusChipDp = radiusChipDp;
            this.radiusCheckDp = radiusCheckDp;
            this.panelBorderDp = panelBorderDp;
            this.cardElevationDp = cardElevationDp;
            this.panelElevationDp = panelElevationDp;
            this.paperGradientEnd = paperGradientEnd;
            this.surfaceGradientEnd = surfaceGradientEnd;
            this.blurRadiusDp = blurRadiusDp;
            this.font = "sans".equals(font) ? "sans" : "mono";
            this.panelBorder = panelBorder;
            this.chosenEdge = chosenEdge;
        }

        public Surface withRadii(float control, float card, float panel, float chip, float check) {
            if (radiusControlDp == control && radiusCardDp == card && radiusPanelDp == panel
                    && radiusChipDp == chip && radiusCheckDp == check) {
                return this;
            }
            return new Surface(control, card, panel, chip, check, panelBorderDp,
                    cardElevationDp, panelElevationDp, paperGradientEnd, surfaceGradientEnd, blurRadiusDp, font, panelBorder, chosenEdge);
        }

        public Surface withFont(String nextFont) {
            String normalized = "sans".equals(nextFont) ? "sans" : "mono";
            if (normalized.equals(font)) return this;
            return new Surface(radiusControlDp, radiusCardDp, radiusPanelDp, radiusChipDp, radiusCheckDp,
                    panelBorderDp, cardElevationDp, panelElevationDp, paperGradientEnd, surfaceGradientEnd,
                    blurRadiusDp, normalized, panelBorder, chosenEdge);
        }
    }

    /** A theme's own colours for its solid fills. Its main buttons are then solid too, rather than outlined. */
    private static final class Primary {
        final int fill;
        final int ink;
        final int pressed;

        Primary(int fill, int ink, int pressed) {
            this.fill = fill;
            this.ink = ink;
            this.pressed = pressed;
        }
    }

    /** A theme's own colours for the tablet top bar, as the web's top bar and sidebar have. */
    private static final class Sidebar {
        final int background;
        final int foreground;
        final int text;
        final int selection;
        final int accentText;
        final int danger;
        final int highlightStrength;

        Sidebar(int background, int foreground, int text, int selection, int accentText, int danger, int highlightStrength) {
            this.background = background;
            this.foreground = foreground;
            this.text = text;
            this.selection = selection;
            this.accentText = accentText;
            this.danger = danger;
            this.highlightStrength = highlightStrength;
        }
    }

    public final String id;
    public final String label;
    public final boolean dark;
    public final int background;      // --panel / --theme-background: dialogs, menus and settings
    public final int page;            // --paper: the board's page and its bars, darker than the lists
    public final int surface;         // --surface (= background): lists, tasks and notes
    public final int card;            // --hover / --theme-lighter-background
    public final int selection;       // --selected / --panel-line / --theme-selection
    public final int openCategory;    // --open-category: the open category's fill, selection deepened where hover nears it
    public final int line;            // --line / --theme-muted
    public final int foreground;      // --ink / --task-ink / --theme-foreground
    public final int muted;           // --muted (90% fg over bg, per-theme overrides)
    public final int subtle;          // --subtle (85% fg over bg, per-theme overrides)
    public final int detailInk;       // --task-detail-ink (70% fg over bg, per-theme overrides)
    public final int quietIcon;       // --quiet-icon (52% fg over bg, per-theme overrides)
    public final int quietText;       // --quiet-text (70% subtle over quiet-icon)
    public final int fieldLine;       // --field-line (71% fg over bg)
    public final int hoverHighlight;  // --hover-highlight (fg at the theme's highlight strength)
    public final int accent;          // --accent / --theme-accent
    public final int accentText;      // --accent-text / --primary-fill
    public final int primaryFill;     // --primary-fill (= accentText)
    public final int primaryFillPressed; // --primary-fill-pressed (86% primaryFill over fg)
    public final int primaryInk;      // --primary-ink (= background, or the theme's own)
    public final int buttonFill;      // --button-fill (= accentTint, or primaryFill where main buttons are solid)
    public final int buttonFillPressed; // --button-fill-hover
    public final int buttonLine;      // --button-line (= accent, or none where main buttons are solid)
    public final int buttonInk;       // --button-ink (= foreground, or primaryInk)
    public final int chosenLine;      // --chosen-line (= accent, or none)
    public final int chosenFill;      // --chosen-fill (= accentTintStrong, or 22% accent without the line)
    public final int chosenIconFill;  // --chosen-icon-fill (= selection, or chosenFill without the line)
    public final int panelBorder;     // the frame around menus, dialogs and notices (= accent, or the theme's own)
    public final int accentTint;      // --accent-tint (8% accent)
    public final int accentTintStrong;// --accent-tint-strong (16% accent)
    public final int accentSelected;  // --accent-selected (24% accent over surface)
    public final int dangerTint;      // --danger-tint (8% danger)
    public final int dangerBorderSoft;// 45% danger alpha (overdue reminder pill border)
    public final int green;           // --theme-green (raw green for --success-fill)
    public final int successFill;     // --success-fill (16% --theme-green over bg)
    public final int yellow;          // --search-match-fill (--theme-yellow)
    public final int yellowInk;       // --search-match-ink (--theme-yellow-text)
    public final int danger;          // --danger / --red-text
    public final int success;         // --success / --green-text
    public final Surface surfaceStyle;
    private final Sidebar sidebar;    // null = the tablet top bar takes the page's colours
    private final java.util.concurrent.ConcurrentHashMap<String, ThemePalette> appearanceCache =
            new java.util.concurrent.ConcurrentHashMap<>();

    private ThemePalette(
            String id, String label, boolean dark,
            int background, int page, int card, int selection, int line, int foreground,
            int accent, int accentText, int primaryInk, int danger, int green, int success,
            int yellow, int yellowInk,
            int detailStrength, int mutedStrength, int subtleStrength, int quietStrength, int highlightStrength, int openCategoryStrength,
            Surface surfaceStyle, Primary primary, Sidebar sidebar) {
        this.sidebar = sidebar;
        this.id = id;
        this.label = label;
        this.dark = dark;
        this.background = background;
        this.page = page;
        this.surface = background;
        this.card = card;
        this.selection = selection;
        this.openCategory = mix(foreground, selection, openCategoryStrength);
        this.line = line;
        this.foreground = foreground;
        this.muted = mix(foreground, background, mutedStrength);
        this.subtle = mix(foreground, background, subtleStrength);
        this.detailInk = mix(foreground, background, detailStrength);
        this.quietIcon = mix(foreground, background, quietStrength);
        this.quietText = mix(foreground, background, (70 * subtleStrength + 30 * quietStrength + 99) / 100);
        this.fieldLine = mix(foreground, background, 71);
        this.hoverHighlight = alpha(foreground, highlightStrength);
        this.accent = accent;
        this.accentText = accentText;
        this.primaryFill = primary != null ? primary.fill : accentText;
        this.primaryFillPressed = primary != null ? primary.pressed : mix(accentText, foreground, 86);
        this.primaryInk = primary != null ? primary.ink : primaryInk;
        this.accentTint = (accent & 0x00FFFFFF) | 0x14000000;
        this.accentTintStrong = (accent & 0x00FFFFFF) | 0x29000000;
        boolean solid = primary != null;
        this.buttonFill = solid ? primaryFill : accentTint;
        this.buttonFillPressed = solid ? primaryFillPressed : accentTintStrong;
        this.buttonLine = solid ? 0 : accent;
        this.buttonInk = solid ? this.primaryInk : foreground;
        this.accentSelected = mix(accent, surface, 24);
        this.dangerTint = (danger & 0x00FFFFFF) | 0x14000000;
        this.dangerBorderSoft = (danger & 0x00FFFFFF) | 0x73000000;
        this.green = green;
        this.successFill = mix(green, background, 16);
        this.yellow = yellow;
        this.yellowInk = yellowInk;
        this.danger = danger;
        this.success = success;
        this.surfaceStyle = surfaceStyle != null ? surfaceStyle : Surface.OMARCHY;
        this.panelBorder = this.surfaceStyle.panelBorder != 0 ? this.surfaceStyle.panelBorder : accent;
        this.chosenLine = this.surfaceStyle.chosenEdge ? accent : 0;
        this.chosenFill = this.surfaceStyle.chosenEdge ? accentTintStrong : (accent & 0x00FFFFFF) | 0x38000000;
        this.chosenIconFill = this.surfaceStyle.chosenEdge ? selection : chosenFill;
    }

    /** A copy with another shape, and with the bar's colours in place of the page's when {@code bar} is given. */
    private ThemePalette(ThemePalette base, Surface surfaceStyle, Sidebar bar) {
        this.sidebar = base.sidebar;
        this.id = base.id;
        this.label = base.label;
        this.dark = bar != null ? isDark(bar.background) : base.dark;
        this.background = base.background;
        this.page = bar != null ? bar.background : base.page;
        this.surface = base.surface;
        this.card = base.card;
        this.selection = base.selection;
        this.openCategory = bar != null ? bar.selection : base.openCategory;
        this.line = base.line;
        this.foreground = bar != null ? bar.foreground : base.foreground;
        this.muted = bar != null ? bar.text : base.muted;
        this.subtle = bar != null ? bar.text : base.subtle;
        this.detailInk = base.detailInk;
        this.quietIcon = bar != null ? bar.text : base.quietIcon;
        this.quietText = bar != null ? bar.text : base.quietText;
        this.fieldLine = base.fieldLine;
        this.hoverHighlight = bar != null ? alpha(bar.foreground, bar.highlightStrength) : base.hoverHighlight;
        this.accent = base.accent;
        this.accentText = bar != null ? bar.accentText : base.accentText;
        this.primaryFill = base.primaryFill;
        this.primaryFillPressed = base.primaryFillPressed;
        this.primaryInk = base.primaryInk;
        this.buttonFill = base.buttonFill;
        this.buttonFillPressed = base.buttonFillPressed;
        this.buttonLine = base.buttonLine;
        this.buttonInk = base.buttonInk;
        this.accentTint = base.accentTint;
        this.accentTintStrong = base.accentTintStrong;
        this.accentSelected = base.accentSelected;
        this.dangerTint = base.dangerTint;
        this.dangerBorderSoft = base.dangerBorderSoft;
        this.green = base.green;
        this.successFill = base.successFill;
        this.yellow = base.yellow;
        this.yellowInk = base.yellowInk;
        this.danger = bar != null ? bar.danger : base.danger;
        this.success = base.success;
        this.surfaceStyle = surfaceStyle != null ? surfaceStyle : Surface.OMARCHY;
        this.panelBorder = base.panelBorder;
        this.chosenLine = base.chosenLine;
        this.chosenFill = base.chosenFill;
        this.chosenIconFill = base.chosenIconFill;
    }

    /** The open category's icon: the accent, or the main text colour for an archived one, whose icon is faded. */
    public int openCategoryIcon(boolean archived) {
        return archived ? foreground : accentText;
    }

    public ThemePalette withSurface(Surface surface) {
        Surface target = surface != null ? surface : Surface.OMARCHY;
        return this.surfaceStyle == target ? this : new ThemePalette(this, target, null);
    }

    /** The colours the tablet top bar is drawn in: the page's, unless the theme gives its bars their own. */
    public ThemePalette forTopBar() {
        return sidebar == null ? this : new ThemePalette(this, surfaceStyle, sidebar);
    }

    private static int alpha(int color, int pct) {
        return (color & 0x00FFFFFF) | (Math.round(pct * 2.55f) << 24);
    }

    private static boolean isDark(int c) {
        return 2126 * ((c >> 16) & 0xFF) + 7152 * ((c >> 8) & 0xFF) + 722 * (c & 0xFF) < 5000 * 255;
    }

    public boolean isSans() {
        return "sans".equals(surfaceStyle.font);
    }

    public static String normalizeCorners(String corners) {
        return corners != null && CORNERS.containsKey(corners) ? corners : "theme";
    }

    public ThemePalette withCorners(String corners) {
        return withAppearance(corners, "theme");
    }

    public ThemePalette withAppearance(String corners, String font) {
        float[] r = corners != null ? CORNERS.get(corners) : null;
        String c = r != null ? corners : "theme";
        String f = ("mono".equals(font) || "sans".equals(font)) ? font : "theme";
        if ("theme".equals(c) && "theme".equals(f)) return this;
        String key = c + ":" + f;
        ThemePalette cached = appearanceCache.get(key);
        if (cached != null) return cached;
        Surface next = surfaceStyle;
        if (r != null) next = next.withRadii(r[0], r[1], r[2], r[3], r[4]);
        if ("mono".equals(f) || "sans".equals(f)) next = next.withFont(f);
        ThemePalette variant = withSurface(next);
        ThemePalette existing = appearanceCache.putIfAbsent(key, variant);
        return existing != null ? existing : variant;
    }

    /** Pure-Java sRGB color-mix(in srgb, fg fgPct%, bg). */
    public static int mix(int fg, int bg, int fgPct) {
        int bgPct = 100 - fgPct;
        int r = (((fg >> 16) & 0xFF) * fgPct + ((bg >> 16) & 0xFF) * bgPct + 50) / 100;
        int g = (((fg >> 8) & 0xFF) * fgPct + ((bg >> 8) & 0xFF) * bgPct + 50) / 100;
        int b = ((fg & 0xFF) * fgPct + (bg & 0xFF) * bgPct + 50) / 100;
        return 0xFF000000 | ((r & 0xFF) << 16) | ((g & 0xFF) << 8) | (b & 0xFF);
    }

    // @generated:themes:start
    public static final String[] LIGHT_IDS = {
            "noticas-light", "catppuccin-latte", "rose-pine", "flexoki-light", "lupine", "white", "miri-rosa", "violet-light", "poppy-light"
    };

    public static final String[] DARK_IDS = {
            "noticas-dark", "violet-dark", "poppy-dark", "tokyo-night", "gruvbox", "kanagawa", "anduril-bluechip", "catppuccin", "ethereal", "everforest", "hackerman", "jade-horse", "last-horizon", "lumon", "matte-black", "miasma", "nord", "retro-82", "ristretto", "solitude", "starship", "vantablack"
    };

    private static final Set<String> NOTICAS_IDS = Set.of("noticas-light", "miri-rosa", "violet-light", "poppy-light", "noticas-dark", "violet-dark", "poppy-dark");

    /** The Corners setting's choices: control, card, panel, chip and check radii. */
    private static final Map<String, float[]> CORNERS = Map.of(
            "sharp", new float[]{0f, 0f, 0f, 0f, 0f},
            "rounded", new float[]{6f, 6f, 6f, 4f, 4f},
            "rounder", new float[]{12f, 12f, 16f, 6f, 4f});

    private static final Map<String, ThemePalette> ALL;

    static {
        Map<String, ThemePalette> m = new LinkedHashMap<>();
        // 9 Light palettes
        put(m, "noticas-light", "Noticas Light", false,
                0xFFffffff, 0xFFf2f3f6, 0xFFeceef3, 0xFFdde3fc, 0xFFdcdfe6, 0xFF12151e,
                0xFF2546e8, 0xFF2546e8, 0xFFffffff, 0xFFb1202c, 0xFF17704a, 0xFF156844,
                0xFFf6c851, 0xFF211600,
                70, 90, 85, 53, 10, 7,
                new Surface(12f, 12f, 16f, 6f, 4f, 2f, 0f, 6f, 0, 0, 0f, "sans", 0, false),
                new Primary(0xFF2546e8, 0xFFffffff, 0xFF1d3bd1),
                new Sidebar(0xFFe6eafa, 0xFF12151e, 0xFF4b5163, 0xFFbecaf9, 0xFF2546e8, 0xFFb1202c, 10));
        put(m, "catppuccin-latte", "Catppuccin Latte", false,
                0xFFeff1f5, 0xFFe3e4e8, 0xFFdce0e8, 0xFFccd0da, 0xFFacb0be, 0xFF4c4f69,
                0xFF1e66f5, 0xFF024edc, 0xFFeff1f5, 0xFFb90a31, 0xFF40a02b, 0xFF1b6a03,
                0xFFdf8e1d, 0xFF211600,
                93, 93, 92, 76, 14, 10);
        put(m, "rose-pine", "Rose Pine", false,
                0xFFfaf4ed, 0xFFede7e1, 0xFFf2e9e1, 0xFFdfdad9, 0xFFcecacd, 0xFF575279,
                0xFF56949f, 0xFF286772, 0xFFfaf4ed, 0xFF93465d, 0xFF286983, 0xFF256680,
                0xFFea9d34, 0xFF211600,
                95, 95, 94, 78, 14, 11);
        put(m, "flexoki-light", "Flexoki Light", false,
                0xFFfffcf0, 0xFFf2efe4, 0xFFe6e4d9, 0xFFcecdc3, 0xFFb7b5ac, 0xFF100f0f,
                0xFF205ea6, 0xFF205ea6, 0xFFfffcf0, 0xFFb02d25, 0xFF879a39, 0xFF566506,
                0xFFd0a215, 0xFF211600,
                70, 90, 85, 49, 10, 0);
        put(m, "lupine", "Lupine", false,
                0xFFfafafa, 0xFFececec, 0xFFeeeeee, 0xFFd0d0d0, 0xFF9e9e9e, 0xFF212121,
                0xFF3264eb, 0xFF164ee5, 0xFFfafafa, 0xFFb6202d, 0xFF4a2fd0, 0xFF4a2fd0,
                0xFF026fde, 0xFFfafafa,
                72, 90, 85, 53, 10, 0);
        put(m, "white", "White", false,
                0xFFffffff, 0xFFf5f5f5, 0xFFc0c0c0, 0xFFc0c0c0, 0xFF808080, 0xFF000000,
                0xFF6e6e6e, 0xFF616161, 0xFFffffff, 0xFFba212e, 0xFF3a3a3a, 0xFF3a3a3a,
                0xFF4a4a4a, 0xFFffffff,
                70, 90, 85, 45, 10, 0);
        put(m, "miri-rosa", "Rosa Miri", false,
                0xFFffffff, 0xFFfaf2f5, 0xFFf7edf1, 0xFFf3e2e9, 0xFFe2ccd5, 0xFF5b2c4a,
                0xFFec4d8f, 0xFFba1459, 0xFFffffff, 0xFFb0331d, 0xFF3aa888, 0xFF256b57,
                0xFFf7bd4f, 0xFF211600,
                80, 90, 85, 59, 12, 10,
                new Surface(12f, 12f, 16f, 6f, 4f, 2f, 0f, 6f, 0, 0, 0f, "sans", 0, false), null,
                new Sidebar(0xFFfce6ee, 0xFF5b2c4a, 0xFF7a4c69, 0xFFf3bfd3, 0xFFba1459, 0xFFb0331d, 12));
        put(m, "violet-light", "Violet Light", false,
                0xFFffffff, 0xFFf1f3fd, 0xFFf1f3fd, 0xFFe2dbff, 0xFFc5c9f8, 0xFF0c0c14,
                0xFF6d4aff, 0xFF6441e6, 0xFFffffff, 0xFFb02841, 0xFF1ea885, 0xFF14735b,
                0xFFff9900, 0xFF211600,
                70, 90, 85, 49, 10, 5,
                new Surface(12f, 12f, 16f, 6f, 4f, 1f, 0f, 8f, 0, 0, 0f, "sans", 0xFFdee1fb, false),
                new Primary(0xFF6d4aff, 0xFFffffff, 0xFF6243e6),
                new Sidebar(0xFF221e3e, 0xFFffffff, 0xFFbdbcc5, 0xFF413e59, 0xFFad9aff, 0xFFf5385a, 8));
        put(m, "poppy-light", "Poppy Light", false,
                0xFFffffff, 0xFFf6f2ee, 0xFFf2efed, 0xFFffd8c6, 0xFFe5e5e5, 0xFF202020,
                0xFFdc4c3e, 0xFFa81f00, 0xFFffffff, 0xFFb03d32, 0xFF058527, 0xFF04701f,
                0xFFfecf05, 0xFF211600,
                70, 90, 85, 52, 10, 5,
                new Surface(6f, 6f, 6f, 4f, 12f, 1f, 0f, 8f, 0, 0, 0f, "sans", 0xFFe5e5e5, false),
                new Primary(0xFFd33322, 0xFFffffff, 0xFFc3392c));

        // 22 Dark palettes
        put(m, "noticas-dark", "Noticas Dark", true,
                0xFF171a21, 0xFF0d0f14, 0xFF222631, 0xFF232b4d, 0xFF2a2e39, 0xFFe8eaf0,
                0xFF2b8aff, 0xFF4da3ff, 0xFF171a21, 0xFFff8d8a, 0xFF74d3a0, 0xFF74d3a0,
                0xFFedc264, 0xFF211600,
                68, 90, 85, 44, 8, 0,
                new Surface(12f, 12f, 16f, 6f, 4f, 2f, 0f, 6f, 0, 0, 0f, "sans", 0, false),
                new Primary(0xFF2563eb, 0xFFffffff, 0xFF1d4ed8),
                new Sidebar(0xFF12182b, 0xFFe8eaf0, 0xFFa4aabb, 0xFF293459, 0xFF4da3ff, 0xFFff8d8a, 8));
        put(m, "violet-dark", "Violet Dark", true,
                0xFF1f1f1f, 0xFF151515, 0xFF303030, 0xFF343140, 0xFF4a4658, 0xFFffffff,
                0xFF8a6eff, 0xFFa18bff, 0xFF1f1f1f, 0xFFf8748c, 0xFF1ea885, 0xFF4bb99d,
                0xFFff9900, 0xFF211600,
                70, 90, 85, 40, 7, 0,
                new Surface(12f, 12f, 16f, 6f, 4f, 1f, 0f, 8f, 0, 0, 0f, "sans", 0xFF4a4658, false),
                new Primary(0xFF6d4aff, 0xFFffffff, 0xFF6243e6),
                new Sidebar(0xFF1e1b2c, 0xFFffffff, 0xFFb3b0bf, 0xFF3b3553, 0xFFa18bff, 0xFFf8748c, 8));
        put(m, "poppy-dark", "Poppy Dark", true,
                0xFF282828, 0xFF1f1f1f, 0xFF333333, 0xFF472525, 0xFF3d3d3d, 0xFFffffff,
                0xFFde4c4a, 0xFFff7f74, 0xFF282828, 0xFFff7f74, 0xFF08a531, 0xFF3cc25e,
                0xFFfecf05, 0xFF211600,
                70, 90, 85, 44, 8, 4,
                new Surface(6f, 6f, 6f, 4f, 12f, 1f, 0f, 8f, 0, 0, 0f, "sans", 0xFF3d3d3d, false),
                new Primary(0xFFd04348, 0xFFffffff, 0xFFb03d32));
        put(m, "tokyo-night", "Tokyo Night", true,
                0xFF1a1b26, 0xFF13141c, 0xFF24283b, 0xFF292e42, 0xFF414868, 0xFFa9b1d6,
                0xFF7aa2f7, 0xFF7aa2f7, 0xFF1a1b26, 0xFFf7768e, 0xFF9ece6a, 0xFF9ece6a,
                0xFFe0af68, 0xFF211600,
                78, 90, 85, 52, 10, 0);
        put(m, "gruvbox", "Gruvbox", true,
                0xFF282828, 0xFF1e1e1e, 0xFF3c3836, 0xFF504945, 0xFF665c54, 0xFFd4be98,
                0xFF7daea3, 0xFF7daea3, 0xFF282828, 0xFFf17f78, 0xFFa9b665, 0xFFa9b665,
                0xFFd8a657, 0xFF211600,
                79, 90, 85, 52, 10, 0);
        put(m, "kanagawa", "Kanagawa", true,
                0xFF1f1f28, 0xFF17171e, 0xFF223249, 0xFF363646, 0xFF54546d, 0xFFdcd7ba,
                0xFFdcd7ba, 0xFFdcd7ba, 0xFF1f1f28, 0xFFee7170, 0xFF76946a, 0xFF83a277,
                0xFFc0a36e, 0xFF211600,
                70, 90, 85, 42, 9, 0);
        put(m, "anduril-bluechip", "Anduril Bluechip", true,
                0xFF151718, 0xFF0a0b0c, 0xFF212427, 0xFF12254d, 0xFF4d4f52, 0xFFd6d4cd,
                0xFF3d7bff, 0xFF528aff, 0xFF151718, 0xFFe06973, 0xFF8fa67a, 0xFF8fa67a,
                0xFFba9f80, 0xFF211600,
                70, 90, 85, 41, 9, 0);
        put(m, "catppuccin", "Catppuccin", true,
                0xFF1e1e2e, 0xFF161622, 0xFF313244, 0xFF45475a, 0xFF585b70, 0xFFcdd6f4,
                0xFF89b4fa, 0xFF89b4fa, 0xFF1e1e2e, 0xFFf38ba8, 0xFFa6e3a1, 0xFFa6e3a1,
                0xFFf9e2af, 0xFF211600,
                70, 90, 85, 41, 9, 0);
        put(m, "ethereal", "Ethereal", true,
                0xFF0f1530, 0xFF060b1e, 0xFF161e3d, 0xFF252e56, 0xFF6d7db6, 0xFFffcead,
                0xFF7d82d9, 0xFF8287da, 0xFF0f1530, 0xFFed5f5e, 0xFF92a593, 0xFF92a593,
                0xFFe9bb4f, 0xFF211600,
                70, 90, 85, 41, 9, 0);
        put(m, "everforest", "Everforest", true,
                0xFF2d353b, 0xFF21272c, 0xFF343f44, 0xFF3d484d, 0xFF475258, 0xFFd3c6aa,
                0xFF7fbbb3, 0xFF80bcb4, 0xFF2d353b, 0xFFec9b9d, 0xFFa7c080, 0xFFa7c080,
                0xFFdbbc7f, 0xFF211600,
                85, 90, 85, 50, 11, 0);
        put(m, "hackerman", "Hackerman", true,
                0xFF141726, 0xFF0b0c16, 0xFF1b2134, 0xFF1f253a, 0xFF2d3450, 0xFFddf7ff,
                0xFF82fb9c, 0xFF82fb9c, 0xFF141726, 0xFFe46671, 0xFF4fe88f, 0xFF4fe88f,
                0xFF50f7d4, 0xFF211600,
                70, 90, 85, 36, 7, 0);
        put(m, "jade-horse", "Jade Horse", true,
                0xFF142620, 0xFF0f1e19, 0xFF203b31, 0xFF2b5147, 0xFF64887b, 0xFFdfede5,
                0xFF8bcbb1, 0xFF8bcbb1, 0xFF142620, 0xFFd88d91, 0xFF8bcbb1, 0xFF8bcbb1,
                0xFFc5cc91, 0xFF211600,
                70, 90, 85, 37, 8, 0);
        put(m, "last-horizon", "Last Horizon", true,
                0xFF181618, 0xFF0c0b0c, 0xFF221f21, 0xFF584e51, 0xFF584e51, 0xFFfafcfb,
                0xFFb59790, 0xFFb99c95, 0xFF181618, 0xFFc38b7b, 0xFF87a9b0, 0xFF87a9b0,
                0xFF6b5e73, 0xFFfafcfb,
                70, 90, 85, 35, 7, 0);
        put(m, "lumon", "Lumon", true,
                0xFF16242d, 0xFF101b21, 0xFF1b2d40, 0xFF243d56, 0xFF304860, 0xFFd6e2ee,
                0xFF8bc9eb, 0xFF8bc9eb, 0xFF16242d, 0xFFe77781, 0xFF5e95bc, 0xFF6d9fc2,
                0xFF6fa4c9, 0xFF211600,
                70, 90, 85, 39, 8, 0);
        put(m, "matte-black", "Matte Black", true,
                0xFF181818, 0xFF0d0d0d, 0xFF222222, 0xFF2a2a2a, 0xFF333333, 0xFFbebebe,
                0xFFe68e0d, 0xFFe68e0d, 0xFF181818, 0xFFd76f6f, 0xFFffc107, 0xFFffc107,
                0xFFb91c1c, 0xFFffffff,
                71, 90, 85, 46, 9, 0);
        put(m, "miasma", "Miasma", true,
                0xFF222222, 0xFF191919, 0xFF2c2c2c, 0xFF383838, 0xFF666666, 0xFFc2c2b0,
                0xFF78824b, 0xFF949f64, 0xFF222222, 0xFFe87882, 0xFF5f875f, 0xFF7da37d,
                0xFFb36d43, 0xFF000000,
                75, 90, 85, 47, 10, 0);
        put(m, "nord", "Nord", true,
                0xFF2e3440, 0xFF222730, 0xFF3b4252, 0xFF434c5e, 0xFF4c566a, 0xFFd8dee9,
                0xFF81a1c1, 0xFF9cb5ce, 0xFF2e3440, 0xFFdaa4a9, 0xFFa3be8c, 0xFFa3be8c,
                0xFFebcb8b, 0xFF211600,
                74, 90, 85, 43, 10, 0);
        put(m, "retro-82", "Retro 82", true,
                0xFF05182e, 0xFF020f1c, 0xFF0a2540, 0xFF134e5a, 0xFF2a6b78, 0xFFf6dcac,
                0xFFfaa968, 0xFFfaa968, 0xFF05182e, 0xFFf85525, 0xFF028391, 0xFF069cab,
                0xFFe97b3c, 0xFF211600,
                70, 90, 85, 39, 8, 0);
        put(m, "ristretto", "Ristretto", true,
                0xFF2c2525, 0xFF211b1b, 0xFF3d2f2a, 0xFF403e41, 0xFF72696a, 0xFFe6d9db,
                0xFFf38d70, 0xFFf38d70, 0xFF2c2525, 0xFFfd738b, 0xFFadda78, 0xFFadda78,
                0xFFf9cc6c, 0xFF211600,
                70, 90, 85, 41, 9, 0);
        put(m, "solitude", "Solitude", true,
                0xFF15191b, 0xFF0c0e10, 0xFF1d2325, 0xFF343d41, 0xFF4b4e55, 0xFFcacccc,
                0xFF798186, 0xFF899194, 0xFF15191b, 0xFFe46772, 0xFF9fa5a9, 0xFF9fa5a9,
                0xFFd9dbdc, 0xFF211600,
                70, 90, 85, 43, 9, 0,
                new Surface(6f, 6f, 6f, 4f, 4f, 2f, 0f, 0f, 0, 0, 0f, "mono", 0, true));
        put(m, "starship", "Starship", true,
                0xFF1c1c1e, 0xFF131315, 0xFF2c2c2e, 0xFF3a3a3c, 0xFF8e8e93, 0xFFf5f5f7,
                0xFFff9f0a, 0xFFff9f0a, 0xFF1c1c1e, 0xFFff5f4a, 0xFFff9f0a, 0xFFff9f0a,
                0xFFffc27a, 0xFF211600,
                70, 90, 85, 35, 7, 0);
        put(m, "vantablack", "Vantablack", true,
                0xFF101010, 0xFF000000, 0xFF1a1a1a, 0xFF1a1a1a, 0xFF7a7a7a, 0xFFffffff,
                0xFF8d8d8d, 0xFF8d8d8d, 0xFF101010, 0xFFe3656f, 0xFFb6b6b6, 0xFFb6b6b6,
                0xFFcecece, 0xFF211600,
                70, 90, 85, 37, 9, 3);
        ALL = Collections.unmodifiableMap(m);
    }
    // @generated:themes:end

    private static void put(
            Map<String, ThemePalette> m, String id, String label, boolean dark,
            int bg, int page, int card, int sel, int line, int fg,
            int accent, int accentText, int primaryInk, int danger, int green, int success,
            int yellow, int yellowInk,
            int detailStrength, int mutedStrength, int subtleStrength, int quietStrength, int highlightStrength, int openCategoryStrength) {
        put(m, id, label, dark, bg, page, card, sel, line, fg, accent, accentText, primaryInk, danger, green, success,
                yellow, yellowInk, detailStrength, mutedStrength, subtleStrength, quietStrength, highlightStrength, openCategoryStrength, Surface.OMARCHY);
    }

    private static void put(
            Map<String, ThemePalette> m, String id, String label, boolean dark,
            int bg, int page, int card, int sel, int line, int fg,
            int accent, int accentText, int primaryInk, int danger, int green, int success,
            int yellow, int yellowInk,
            int detailStrength, int mutedStrength, int subtleStrength, int quietStrength, int highlightStrength, int openCategoryStrength,
            Surface surfaceStyle) {
        put(m, id, label, dark, bg, page, card, sel, line, fg, accent, accentText, primaryInk, danger, green, success,
                yellow, yellowInk, detailStrength, mutedStrength, subtleStrength, quietStrength, highlightStrength, openCategoryStrength,
                surfaceStyle, null, null);
    }

    private static void put(
            Map<String, ThemePalette> m, String id, String label, boolean dark,
            int bg, int page, int card, int sel, int line, int fg,
            int accent, int accentText, int primaryInk, int danger, int green, int success,
            int yellow, int yellowInk,
            int detailStrength, int mutedStrength, int subtleStrength, int quietStrength, int highlightStrength, int openCategoryStrength,
            Surface surfaceStyle, Primary primary) {
        put(m, id, label, dark, bg, page, card, sel, line, fg, accent, accentText, primaryInk, danger, green, success,
                yellow, yellowInk, detailStrength, mutedStrength, subtleStrength, quietStrength, highlightStrength, openCategoryStrength,
                surfaceStyle, primary, null);
    }

    private static void put(
            Map<String, ThemePalette> m, String id, String label, boolean dark,
            int bg, int page, int card, int sel, int line, int fg,
            int accent, int accentText, int primaryInk, int danger, int green, int success,
            int yellow, int yellowInk,
            int detailStrength, int mutedStrength, int subtleStrength, int quietStrength, int highlightStrength, int openCategoryStrength,
            Surface surfaceStyle, Primary primary, Sidebar sidebar) {
        m.put(id, new ThemePalette(
                id, label, dark, bg, page, card, sel, line, fg, accent, accentText, primaryInk, danger, green, success,
                yellow, yellowInk,
                detailStrength, mutedStrength, subtleStrength, quietStrength, highlightStrength, openCategoryStrength, surfaceStyle, primary, sidebar));
    }

    /** The light or dark themes that are Noticas's own, or those that are Omarchy's, in order. */
    public static String[] idsOf(boolean dark, boolean omarchy) {
        return java.util.Arrays.stream(dark ? DARK_IDS : LIGHT_IDS)
                .filter(id -> isOmarchy(id) == omarchy).toArray(String[]::new);
    }

    public static boolean isOmarchy(String id) {
        return ALL.containsKey(id) && !NOTICAS_IDS.contains(id);
    }

    public static Map<String, ThemePalette> all() {
        return ALL;
    }

    public static ThemePalette byId(String id) {
        ThemePalette found = ALL.get(id);
        return found != null ? found : ALL.get("noticas-light");
    }

    public static ThemePalette resolve(String mode, String lightId, String darkId, boolean systemDark) {
        return resolve(mode, lightId, darkId, systemDark, "theme");
    }

    public static ThemePalette resolve(
            String mode, String lightId, String darkId, boolean systemDark, String corners) {
        return resolve(mode, lightId, darkId, systemDark, corners, "theme");
    }

    public static ThemePalette resolve(
            String mode, String lightId, String darkId, boolean systemDark, String corners, String font) {
        boolean useDark = "dark".equals(mode) || ("auto".equals(mode) && systemDark);
        String chosen = useDark ? darkId : lightId;
        ThemePalette p = ALL.get(chosen);
        if (p == null) p = ALL.get(useDark ? "noticas-dark" : "noticas-light");
        return p.withAppearance(corners, font);
    }
}
