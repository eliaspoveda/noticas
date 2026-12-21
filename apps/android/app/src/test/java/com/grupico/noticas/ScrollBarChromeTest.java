package com.grupico.noticas;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class ScrollBarChromeTest {

    @Test
    public void hidesOnDownwardScrollAndShowsOnUpwardScroll() {
        ScrollBarChrome chrome = new ScrollBarChrome(1f);

        // Bind active list at top.
        assertFalse(chrome.onScrolled("list-1", 0, 500, 0));
        assertFalse(chrome.isHidden());

        // Small downward scroll below threshold does not hide.
        assertFalse(chrome.onScrolled("list-1", 24, 500, 24));
        assertFalse(chrome.isHidden());

        // Crossing hide threshold + min top offset hides bars.
        assertTrue(chrome.onScrolled("list-1", 60, 500, 36));
        assertTrue(chrome.isHidden());

        // Small upward jitter stays hidden.
        assertFalse(chrome.onScrolled("list-1", 50, 500, -10));
        assertTrue(chrome.isHidden());

        // Crossing show threshold reveals bars.
        assertTrue(chrome.onScrolled("list-1", 36, 500, -14));
        assertFalse(chrome.isHidden());
    }

    @Test
    public void staysShownOnShortListsAndRevealsNearTop() {
        ScrollBarChrome chrome = new ScrollBarChrome(1f);

        assertFalse(chrome.onScrolled("short", 0, 60, 0));
        assertFalse(chrome.onScrolled("short", 60, 60, 60));
        assertFalse(chrome.isHidden());

        assertFalse(chrome.onScrolled("long", 0, 400, 0));
        assertTrue(chrome.onScrolled("long", 100, 400, 100));
        assertTrue(chrome.isHidden());

        // Reaching the top zone immediately reveals bars.
        assertTrue(chrome.onScrolled("long", 12, 400, -5));
        assertFalse(chrome.isHidden());
    }

    @Test
    public void showResetsHiddenState() {
        ScrollBarChrome chrome = new ScrollBarChrome(2f);

        assertFalse(chrome.onScrolled("list-1", 0, 1000, 0));
        assertTrue(chrome.onScrolled("list-1", 120, 1000, 120));
        assertTrue(chrome.isHidden());

        assertTrue(chrome.show());
        assertFalse(chrome.isHidden());
        assertFalse(chrome.show());
    }
}
