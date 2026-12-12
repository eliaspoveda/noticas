package com.grupico.noticas;

import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

public final class ThemePaletteTest {
    @Test
    public void all25PalettesResolveWithValidContrast() {
        assertEquals(6, ThemePalette.LIGHT_IDS.length);
        assertEquals(19, ThemePalette.DARK_IDS.length);
        assertEquals(25, ThemePalette.all().size());

        for (String id : ThemePalette.LIGHT_IDS) {
            ThemePalette p = ThemePalette.byId(id);
            assertNotNull(p);
            assertFalse(id + " should be light", p.dark);
            assertNotEquals(p.background, p.foreground);
        }
        for (String id : ThemePalette.DARK_IDS) {
            ThemePalette p = ThemePalette.byId(id);
            assertNotNull(p);
            assertTrue(id + " should be dark", p.dark);
            assertNotEquals(p.background, p.foreground);
        }
    }

    @Test
    public void modeResolutionFollowsAutoLightAndDark() {
        assertEquals("catppuccin-latte", ThemePalette.resolve("auto", "catppuccin-latte", "tokyo-night", false).id);
        assertEquals("tokyo-night", ThemePalette.resolve("auto", "catppuccin-latte", "tokyo-night", true).id);
        assertEquals("miri-rosa", ThemePalette.resolve("light", "miri-rosa", "nord", true).id);
        assertEquals("nord", ThemePalette.resolve("dark", "miri-rosa", "nord", false).id);
    }
}
