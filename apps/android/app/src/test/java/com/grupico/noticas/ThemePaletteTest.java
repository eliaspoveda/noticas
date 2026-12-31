package com.grupico.noticas;

import org.json.JSONObject;
import org.junit.Test;

import java.time.LocalDate;
import java.time.ZoneId;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

public final class ThemePaletteTest {
    @Test
    public void all31PalettesResolveWithValidContrastAndOmarchyRoles() {
        assertEquals(9, ThemePalette.LIGHT_IDS.length);
        assertEquals(22, ThemePalette.DARK_IDS.length);
        assertEquals(31, ThemePalette.all().size());

        for (String id : ThemePalette.LIGHT_IDS) {
            ThemePalette p = ThemePalette.byId(id);
            assertNotNull(p);
            assertFalse(id + " should be light", p.dark);
            assertNotEquals(p.background, p.foreground);
            assertNotEquals(0, p.selection);
            assertNotEquals(0, p.fieldLine);
            assertNotEquals(0, p.detailInk);
            assertNotEquals(0, p.subtle);
            assertNotEquals(0, p.quietIcon);
            assertNotEquals(0, p.quietText);
            if (ThemePalette.isOmarchy(id)) assertEquals(p.accentText, p.primaryFill);
            assertNotEquals(0, p.primaryFillPressed);
            if (ThemePalette.isOmarchy(id)) assertEquals(p.background, p.primaryInk);
            assertNotEquals(0, p.accentTint);
            assertNotEquals(0, p.accentTintStrong);
            assertNotEquals(0, p.accentSelected);
            assertNotEquals(0, p.dangerTint);
            assertNotEquals(0, p.dangerBorderSoft);
            assertNotEquals(0, p.successFill);
            assertNotEquals(0, p.yellow);
            assertNotEquals(0, p.yellowInk);
        }
        for (String id : ThemePalette.DARK_IDS) {
            ThemePalette p = ThemePalette.byId(id);
            assertNotNull(p);
            assertTrue(id + " should be dark", p.dark);
            assertNotEquals(p.background, p.foreground);
            assertNotEquals(0, p.selection);
            assertNotEquals(0, p.fieldLine);
            assertNotEquals(0, p.detailInk);
            assertNotEquals(0, p.subtle);
            assertNotEquals(0, p.quietIcon);
            assertNotEquals(0, p.quietText);
            if (ThemePalette.isOmarchy(id)) assertEquals(p.accentText, p.primaryFill);
            assertNotEquals(0, p.primaryFillPressed);
            if (ThemePalette.isOmarchy(id)) assertEquals(p.background, p.primaryInk);
            assertNotEquals(0, p.accentTint);
            assertNotEquals(0, p.accentTintStrong);
            assertNotEquals(0, p.accentSelected);
            assertNotEquals(0, p.dangerTint);
            assertNotEquals(0, p.dangerBorderSoft);
            assertNotEquals(0, p.successFill);
            assertNotEquals(0, p.yellow);
            assertNotEquals(0, p.yellowInk);
        }
    }

    @Test
    public void onlyNoticasOwnThemesDropTheEdgeOfAChosenOption() {
        for (ThemePalette p : ThemePalette.all().values()) {
            boolean omarchy = ThemePalette.isOmarchy(p.id);
            assertEquals(p.id, omarchy ? p.accent : 0, p.chosenLine);
            assertEquals(p.id, omarchy ? p.accentTintStrong : (p.accent & 0x00FFFFFF) | 0x38000000, p.chosenFill);
            assertEquals(p.id, omarchy ? p.selection : p.chosenFill, p.chosenIconFill);
            assertEquals(p.id, p.chosenLine, p.withAppearance("rounder", "mono").chosenLine);
            if (!omarchy) {
                double gap = Math.abs(lightness(compositeOver(p.chosenFill, p.background)) - lightness(p.background));
                assertTrue(p.id + " chosen option lightness gap: " + gap, gap >= 6.8);
            }
        }
    }

    @Test
    public void violetFillsMainButtonsAndFramesPanelsInItsOwnColours() {
        for (String id : new String[]{"violet-light", "violet-dark"}) {
            ThemePalette p = ThemePalette.byId(id);
            assertEquals(0xFF6d4aff, p.buttonFill);
            assertEquals(0xFF6243e6, p.buttonFillPressed);
            assertEquals(0, p.buttonLine);
            assertEquals(0xFFffffff, p.buttonInk);
            assertNotEquals(p.accent, p.panelBorder);
            assertEquals(1f, p.surfaceStyle.panelBorderDp, 0.001f);
            assertEquals(8f, p.surfaceStyle.panelElevationDp, 0.001f);
            // The Corners and Font settings keep both.
            ThemePalette sharp = p.withAppearance("sharp", "mono");
            assertEquals(p.panelBorder, sharp.panelBorder);
            assertEquals(p.buttonFill, sharp.buttonFill);
            assertEquals(p.buttonLine, sharp.buttonLine);
            assertEquals(8f, sharp.surfaceStyle.panelElevationDp, 0.001f);
        }
        ThemePalette noticasLight = ThemePalette.byId("noticas-light");
        assertEquals(0xFF2546e8, noticasLight.buttonFill);
        assertEquals(0xFF1d3bd1, noticasLight.buttonFillPressed);
        assertEquals(0, noticasLight.buttonLine);
        assertEquals(0xFFffffff, noticasLight.buttonInk);
        assertEquals(noticasLight.accent, noticasLight.panelBorder);
        assertEquals(2f, noticasLight.surfaceStyle.panelBorderDp, 0.001f);
        assertEquals(6f, noticasLight.surfaceStyle.panelElevationDp, 0.001f);
        ThemePalette noticasDark = ThemePalette.byId("noticas-dark");
        assertEquals(0xFF2563eb, noticasDark.buttonFill);
        assertEquals(0xFF1d4ed8, noticasDark.buttonFillPressed);
        assertEquals(0, noticasDark.buttonLine);
        assertEquals(0xFFffffff, noticasDark.buttonInk);
        ThemePalette miriRosa = ThemePalette.byId("miri-rosa");
        assertEquals(miriRosa.accentTint, miriRosa.buttonFill);
        assertEquals(miriRosa.accentTintStrong, miriRosa.buttonFillPressed);
        assertEquals(miriRosa.accent, miriRosa.buttonLine);
        assertEquals(miriRosa.foreground, miriRosa.buttonInk);
        ThemePalette omarchy = ThemePalette.byId("tokyo-night");
        assertEquals(0f, omarchy.surfaceStyle.panelElevationDp, 0.001f);
    }

    @Test
    public void tabletTopBarTakesTheThemesOwnBarColours() {
        ThemePalette page = ThemePalette.byId("violet-light");
        ThemePalette bar = page.forTopBar();
        assertEquals(0xFF221e3e, bar.page);
        assertEquals(0xFFffffff, bar.foreground);
        assertEquals(0xFFbdbcc5, bar.muted);
        assertEquals(0xFF413e59, bar.openCategory);
        assertEquals(0xFFad9aff, bar.openCategoryIcon(false));
        assertEquals(0xFFf5385a, bar.danger);
        assertTrue("light status bar icons", bar.dark);
        assertFalse(page.dark);
        // The Corners and Font settings keep them, and shape the bar too.
        ThemePalette sharp = page.withAppearance("sharp", "mono").forTopBar();
        assertEquals(bar.page, sharp.page);
        assertEquals(0f, sharp.surfaceStyle.radiusControlDp, 0.001f);

        for (ThemePalette p : ThemePalette.all().values()) {
            ThemePalette b = p.forTopBar();
            // Omarchy's themes and Poppy keep the page's colours; the others tint their bars.
            boolean own = !ThemePalette.isOmarchy(p.id) && !p.id.startsWith("poppy");
            assertEquals(p.id + " bar colours", own, b.page != p.page);
            assertEquals(p.id + " status bar icons", p.dark || p.id.equals("violet-light"), b.dark);
            assertTrue(p.id + " category names", contrast(b.muted, b.page) >= 4.5);
            assertTrue(p.id + " open category name", contrast(b.foreground, b.openCategory) >= 4.5);
            assertTrue(p.id + " bar icons", contrast(b.quietIcon, b.page) >= 3);
        }
    }

    @Test
    public void noticasThemesAreKeptApartFromOmarchys() {
        assertArrayEquals(new String[]{"noticas-light", "miri-rosa", "violet-light", "poppy-light"}, ThemePalette.idsOf(false, false));
        assertArrayEquals(new String[]{"noticas-dark", "violet-dark", "poppy-dark"}, ThemePalette.idsOf(true, false));
        assertEquals(5, ThemePalette.idsOf(false, true).length);
        assertEquals(19, ThemePalette.idsOf(true, true).length);
        assertFalse(ThemePalette.isOmarchy("miri-rosa"));
        assertTrue(ThemePalette.isOmarchy("tokyo-night"));
    }

    @Test
    public void openCategoryIconTakesTheAccentAndShowsOnItsFillInEveryTheme() {
        for (ThemePalette p : ThemePalette.all().values()) {
            assertEquals(p.id, p.accentText, p.openCategoryIcon(false));
            assertEquals(p.id, p.foreground, p.openCategoryIcon(true));
            assertTrue(p.id + " open category icon", contrast(p.openCategoryIcon(false), p.openCategory) >= 3);
        }
    }

    @Test
    public void quietAndSubtleTextMeetContrastAcrossAllPalettes() {
        for (ThemePalette p : ThemePalette.all().values()) {
            assertTrue(p.id + " quietText on background", contrast(p.quietText, p.background) >= 4.5);
            assertTrue(p.id + " quietText on page", contrast(p.quietText, p.page) >= 4.5);
            assertTrue(p.id + " subtle on surface", contrast(p.subtle, p.surface) >= 4.5);
            int highlighted = compositeOver(p.hoverHighlight, p.surface);
            assertTrue(p.id + " muted on highlighted row", contrast(p.muted, highlighted) >= 4.5);
            assertTrue(p.id + " details on highlighted row", contrast(p.detailInk, highlighted) >= 4.5);
            assertTrue(p.id + " accent text on highlighted row", contrast(p.accentText, highlighted) >= 4.5);
            assertTrue(p.id + " red text on highlighted row", contrast(p.danger, highlighted) >= 4.5);
            assertTrue(p.id + " green text on highlighted row", contrast(p.success, highlighted) >= 4.5);
            assertTrue(p.id + " open category's icon and name", contrast(p.foreground, p.openCategory) >= 4.5);
            assertTrue(p.id + " primaryInk on primaryFill", contrast(p.primaryInk, p.primaryFill) >= 4.5);
            assertTrue(p.id + " primaryInk on primaryFillPressed", contrast(p.primaryInk, p.primaryFillPressed) >= 4.5);
            assertTrue(p.id + " buttonInk on buttonFill over panel", contrast(p.buttonInk, compositeOver(p.buttonFill, p.background)) >= 4.5);
            assertTrue(p.id + " buttonInk on buttonFill over page", contrast(p.buttonInk, compositeOver(p.buttonFill, p.page)) >= 4.5);
            assertTrue(p.id + " buttonInk on buttonFillPressed over panel", contrast(p.buttonInk, compositeOver(p.buttonFillPressed, p.background)) >= 4.5);
            assertTrue(p.id + " buttonInk on buttonFillPressed over page", contrast(p.buttonInk, compositeOver(p.buttonFillPressed, p.page)) >= 4.5);
            assertTrue(p.id + " foreground on chosenFill", contrast(p.foreground, compositeOver(p.chosenFill, p.background)) >= 4.5);
            assertTrue(p.id + " foreground on chosenIconFill", contrast(p.foreground, compositeOver(p.chosenIconFill, p.background)) >= 4.5);
        }
    }

    @Test
    public void listsAreLighterThanThePageInEveryPalette() {
        for (ThemePalette p : ThemePalette.all().values()) {
            assertTrue(p.id, relativeLuminance(p.surface) > relativeLuminance(p.page));
        }
    }

    @Test
    public void highlightsShowOnListsAndThePageAndStayWeakerThanTheOpenCategory() {
        for (ThemePalette p : ThemePalette.all().values()) {
            double page = lightness(p.page);
            double onPage = Math.abs(lightness(compositeOver(p.hoverHighlight, p.page)) - page);
            double onList = Math.abs(lightness(compositeOver(p.hoverHighlight, p.surface)) - lightness(p.surface));
            // The web's test asks for 7; whole-number colours and alpha round a little off it here.
            assertTrue(p.id + " highlight on lists: " + onList, onList >= 6.8);
            assertTrue(p.id + " highlight on the page: " + onPage, onPage >= 6.8);
            double open = Math.abs(lightness(p.openCategory) - page);
            assertTrue(p.id + " open category " + open + " against pressed " + onPage, open - onPage >= 2.3);
        }
    }

    /** CIE lightness, from 0 for black to 100 for white. */
    private static double lightness(int color) {
        double y = relativeLuminance(color);
        return y > 216.0 / 24389 ? 116 * Math.cbrt(y) - 16 : y * 24389 / 27;
    }

    private static int compositeOver(int fg, int bg) {
        int a = (fg >>> 24) & 0xFF;
        int inv = 255 - a;
        int r = (((fg >> 16) & 0xFF) * a + ((bg >> 16) & 0xFF) * inv + 127) / 255;
        int g = (((fg >> 8) & 0xFF) * a + ((bg >> 8) & 0xFF) * inv + 127) / 255;
        int b = ((fg & 0xFF) * a + (bg & 0xFF) * inv + 127) / 255;
        return 0xFF000000 | (r << 16) | (g << 8) | b;
    }

    private static double contrast(int a, int b) {
        double l1 = relativeLuminance(a);
        double l2 = relativeLuminance(b);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    }

    private static double relativeLuminance(int color) {
        return 0.2126 * linear((color >> 16) & 0xFF)
                + 0.7152 * linear((color >> 8) & 0xFF)
                + 0.0722 * linear(color & 0xFF);
    }

    private static double linear(int channel) {
        double c = channel / 255.0;
        return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    }

    @Test
    public void modeResolutionFollowsAutoLightAndDark() {
        assertEquals("catppuccin-latte", ThemePalette.resolve("auto", "catppuccin-latte", "tokyo-night", false).id);
        assertEquals("tokyo-night", ThemePalette.resolve("auto", "catppuccin-latte", "tokyo-night", true).id);
        assertEquals("miri-rosa", ThemePalette.resolve("light", "miri-rosa", "nord", true).id);
        assertEquals("nord", ThemePalette.resolve("dark", "miri-rosa", "nord", false).id);
    }

    @Test
    public void unknownThemesFallBackToTheRoundedSansDefaults() {
        ThemePalette light = ThemePalette.resolve("light", "gone", "gone", true);
        ThemePalette dark = ThemePalette.resolve("dark", "gone", "gone", false);
        assertEquals("noticas-light", light.id);
        assertEquals("noticas-dark", dark.id);
        assertEquals("noticas-light", ThemePalette.byId("gone").id);
        for (ThemePalette p : new ThemePalette[]{light, dark}) {
            assertTrue(p.isSans());
            assertEquals(16f, p.surfaceStyle.radiusPanelDp, 0.001f);
            assertEquals(4f, p.surfaceStyle.radiusCheckDp, 0.001f);
        }
    }

    @Test
    public void cornersFollowThemeDefaultAndRespectSharpOrRoundedOverride() {
        // Theme mode: Tokyo Night is sharp, Solitude is rounded, and Rosa Miri is rounder.
        ThemePalette tokyoTheme = ThemePalette.resolve("dark", "catppuccin-latte", "tokyo-night", true, "theme");
        ThemePalette solitudeTheme = ThemePalette.resolve("dark", "catppuccin-latte", "solitude", true, "theme");
        ThemePalette miriRosaTheme = ThemePalette.resolve("light", "miri-rosa", "tokyo-night", false, "theme");
        assertEquals(0f, tokyoTheme.surfaceStyle.radiusPanelDp, 0.001f);
        assertEquals(6f, solitudeTheme.surfaceStyle.radiusPanelDp, 0.001f);
        assertEquals(4f, solitudeTheme.surfaceStyle.radiusCheckDp, 0.001f);
        assertEquals(16f, miriRosaTheme.surfaceStyle.radiusPanelDp, 0.001f);
        assertEquals(4f, miriRosaTheme.surfaceStyle.radiusCheckDp, 0.001f);

        // Overrides: Sharp forces Solitude and Rosa Miri to 0dp; Rounded forces Tokyo Night to 6dp/4dp while preserving colours.
        ThemePalette solitudeSharp = ThemePalette.resolve("dark", "catppuccin-latte", "solitude", true, "sharp");
        ThemePalette miriRosaSharp = ThemePalette.resolve("light", "miri-rosa", "tokyo-night", false, "sharp");
        ThemePalette tokyoRounded = ThemePalette.resolve("dark", "catppuccin-latte", "tokyo-night", true, "rounded");
        assertEquals(0f, solitudeSharp.surfaceStyle.radiusPanelDp, 0.001f);
        assertEquals(0f, solitudeSharp.surfaceStyle.radiusCheckDp, 0.001f);
        assertEquals(0f, miriRosaSharp.surfaceStyle.radiusPanelDp, 0.001f);
        assertEquals(0f, miriRosaSharp.surfaceStyle.radiusCheckDp, 0.001f);
        assertEquals(6f, tokyoRounded.surfaceStyle.radiusPanelDp, 0.001f);
        assertEquals(6f, tokyoRounded.surfaceStyle.radiusCardDp, 0.001f);
        assertEquals(6f, tokyoRounded.surfaceStyle.radiusControlDp, 0.001f);
        assertEquals(4f, tokyoRounded.surfaceStyle.radiusChipDp, 0.001f);
        assertEquals(4f, tokyoRounded.surfaceStyle.radiusCheckDp, 0.001f);
        // Rounder gives any theme the Violet themes' radii.
        ThemePalette.Surface rounder = ThemePalette.resolve("dark", "catppuccin-latte", "tokyo-night", true, "rounder").surfaceStyle;
        ThemePalette.Surface violet = ThemePalette.byId("violet-dark").surfaceStyle;
        assertEquals(violet.radiusControlDp, rounder.radiusControlDp, 0.001f);
        assertEquals(violet.radiusCardDp, rounder.radiusCardDp, 0.001f);
        assertEquals(violet.radiusPanelDp, rounder.radiusPanelDp, 0.001f);
        assertEquals(violet.radiusChipDp, rounder.radiusChipDp, 0.001f);
        assertEquals(violet.radiusCheckDp, rounder.radiusCheckDp, 0.001f);
        assertEquals(tokyoTheme.background, tokyoRounded.background);
        assertEquals(tokyoTheme.accent, tokyoRounded.accent);
        assertEquals(tokyoTheme.foreground, tokyoRounded.foreground);

        // Resolving the same theme + corners must return the same cached instance so BoardAdapter's
        // palette identity check doesn't fall back to notifyDataSetChanged() and kill row animations.
        assertTrue(tokyoTheme == ThemePalette.resolve("dark", "catppuccin-latte", "tokyo-night", true, "theme"));
        assertTrue(tokyoRounded == ThemePalette.resolve("dark", "catppuccin-latte", "tokyo-night", true, "rounded"));
        assertTrue(solitudeSharp == ThemePalette.resolve("dark", "catppuccin-latte", "solitude", true, "sharp"));
        ThemePalette tokyoRounder = ThemePalette.resolve("dark", "catppuccin-latte", "tokyo-night", true, "rounder");
        assertTrue(tokyoRounder == ThemePalette.resolve("dark", "catppuccin-latte", "tokyo-night", true, "rounder"));

        // Unknown or null corner values normalize to "theme" and return the base palette instance.
        for (String valid : new String[]{"theme", "sharp", "rounded", "rounder"}) {
            assertEquals(valid, ThemePalette.normalizeCorners(valid));
        }
        for (String unknown : new String[]{null, "", "square", "pill"}) {
            assertEquals("theme", ThemePalette.normalizeCorners(unknown));
            assertTrue(tokyoTheme == tokyoTheme.withCorners(unknown));
        }

        // Switching Violet themes to sharp/rounded and back to theme restores their 12/12/16/6/4 radii.
        ThemePalette violetSharp = ThemePalette.resolve("light", "violet-light", "violet-dark", false, "sharp");
        assertEquals(0f, violetSharp.surfaceStyle.radiusPanelDp, 0.001f);
        ThemePalette violetTheme = ThemePalette.resolve("light", "violet-light", "violet-dark", false, "theme");
        assertEquals(16f, violetTheme.surfaceStyle.radiusPanelDp, 0.001f);
        assertEquals(12f, violetTheme.surfaceStyle.radiusControlDp, 0.001f);
    }

    @Test
    public void fontFollowsThemeDefaultAndRespectsMonoOrSansOverride() {
        // Theme mode: Tokyo Night and Solitude use Mono, Rosa Miri uses Sans.
        ThemePalette tokyoTheme = ThemePalette.resolve("dark", "catppuccin-latte", "tokyo-night", true, "theme", "theme");
        ThemePalette solitudeTheme = ThemePalette.resolve("dark", "catppuccin-latte", "solitude", true, "theme", "theme");
        ThemePalette miriRosaTheme = ThemePalette.resolve("light", "miri-rosa", "tokyo-night", false, "theme", "theme");
        assertFalse(tokyoTheme.isSans());
        assertFalse(solitudeTheme.isSans());
        assertTrue(miriRosaTheme.isSans());

        // Overrides: Mono forces Rosa Miri to mono while keeping rounder corners; Sans forces Tokyo Night to sans.
        ThemePalette miriRosaMono = ThemePalette.resolve("light", "miri-rosa", "tokyo-night", false, "theme", "mono");
        ThemePalette tokyoSans = ThemePalette.resolve("dark", "catppuccin-latte", "tokyo-night", true, "theme", "sans");
        ThemePalette miriRosaSharpMono = ThemePalette.resolve("light", "miri-rosa", "tokyo-night", false, "sharp", "mono");
        assertFalse(miriRosaMono.isSans());
        assertEquals(16f, miriRosaMono.surfaceStyle.radiusPanelDp, 0.001f);
        assertTrue(tokyoSans.isSans());
        assertEquals(0f, tokyoSans.surfaceStyle.radiusPanelDp, 0.001f);
        assertFalse(miriRosaSharpMono.isSans());
        assertEquals(0f, miriRosaSharpMono.surfaceStyle.radiusPanelDp, 0.001f);
        assertEquals(miriRosaTheme.background, miriRosaMono.background);
        assertEquals(miriRosaTheme.accent, miriRosaMono.accent);

        // Cached instance identity holds for combined corners + font lookups.
        assertTrue(miriRosaMono == ThemePalette.resolve("light", "miri-rosa", "tokyo-night", false, "theme", "mono"));
        assertTrue(tokyoSans == ThemePalette.resolve("dark", "catppuccin-latte", "tokyo-night", true, "theme", "sans"));
        assertTrue(miriRosaSharpMono == ThemePalette.resolve("light", "miri-rosa", "tokyo-night", false, "sharp", "mono"));
    }

    @Test
    public void listTabLabelKeepsEmojis() {
        assertEquals("🛒 Groceries", ListTabBarView.listTabLabel("🛒 Groceries"));
        assertEquals("💼  Work   Tasks ✨", ListTabBarView.listTabLabel("  💼  Work   Tasks ✨  "));
        assertEquals("🔥", ListTabBarView.listTabLabel("🔥"));
        assertEquals("", ListTabBarView.listTabLabel("   "));
    }

    @Test
    public void categoryIconSuggestionsAndAll96IconsAreValid() {
        assertEquals(96, NoticasIcons.CATEGORY_ICONS.length);
        assertFalse(NoticasIcons.isValidCategoryIcon("people"));
        for (String id : NoticasIcons.CATEGORY_ICONS) {
            assertTrue("Expected valid category icon: " + id, NoticasIcons.isValidCategoryIcon(id));
        }
        assertEquals("tick", NoticasIcons.CATEGORY_ICONS[1]);
        assertEquals("idea", NoticasIcons.CATEGORY_ICONS[2]);
        assertEquals("tick", NoticasIcons.suggestCategoryIcon("Done"));
        assertEquals("inbox", NoticasIcons.suggestCategoryIcon("Inbox"));
        assertEquals("home", NoticasIcons.suggestCategoryIcon("Personal"));
        assertEquals("briefcase", NoticasIcons.suggestCategoryIcon("Work"));
        assertEquals("flag", NoticasIcons.suggestCategoryIcon("Work Projects"));
        assertEquals("cart", NoticasIcons.suggestCategoryIcon("Weekly Groceries"));
        assertEquals("folder", NoticasIcons.suggestCategoryIcon("Cartoons"));
        assertEquals("folder", NoticasIcons.suggestCategoryIcon("Xyzzy Unrelated"));
        assertEquals(0xFF026fde, ThemePalette.byId("lupine").yellow);
        assertEquals(0xFFfafafa, ThemePalette.byId("lupine").yellowInk);
        assertEquals(0xFFb91c1c, ThemePalette.byId("matte-black").yellow);
        assertEquals(0xFFffffff, ThemePalette.byId("matte-black").yellowInk);
    }

    @Test
    public void reminderFormatterFormatsRelativeDaysAndDetectsOverdue() throws Exception {
        LocalDate today = LocalDate.of(2026, 12, 13);
        long nowMs = today.atTime(12, 0).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli();

        JSONObject remToday = new JSONObject().put("date", "2026-12-13").put("time", "09:30");
        assertEquals("Today, 09:30", ReminderFormatter.format(remToday, nowMs, true));
        assertTrue(ReminderFormatter.isOverdue(remToday, false, nowMs));
        assertFalse(ReminderFormatter.isOverdue(remToday, true, nowMs));

        JSONObject remTomorrow = new JSONObject().put("date", "2026-12-14");
        assertEquals("Tomorrow", ReminderFormatter.format(remTomorrow, nowMs, true));
        assertFalse(ReminderFormatter.isOverdue(remTomorrow, false, nowMs));

        JSONObject remYesterday = new JSONObject().put("date", "2026-12-12");
        assertEquals("Yesterday", ReminderFormatter.format(remYesterday, nowMs, true));
        assertTrue(ReminderFormatter.isOverdue(remYesterday, false, nowMs));

        JSONObject remThisWeek = new JSONObject().put("date", "2026-12-17").put("time", "13:30");
        String expectedThisWeek = LocalDate.of(2026, 12, 17)
                .format(java.time.format.DateTimeFormatter.ofPattern("d MMM", java.util.Locale.getDefault())) + ", 13:30";
        assertEquals(expectedThisWeek, ReminderFormatter.format(remThisWeek, nowMs, true));

        JSONObject remPast = new JSONObject().put("date", "2026-12-08").put("time", "21:00");
        String expectedPast = LocalDate.of(2026, 12, 8)
                .format(java.time.format.DateTimeFormatter.ofPattern("d MMM", java.util.Locale.getDefault())) + ", 21:00";
        assertEquals(expectedPast, ReminderFormatter.format(remPast, nowMs, true));

        JSONObject remNextYear = new JSONObject().put("date", "2027-01-05");
        String expectedNextYear = LocalDate.of(2027, 1, 5)
                .format(java.time.format.DateTimeFormatter.ofPattern("d MMM yyyy", java.util.Locale.getDefault()));
        assertEquals(expectedNextYear, ReminderFormatter.format(remNextYear, nowMs, true));
    }
}
