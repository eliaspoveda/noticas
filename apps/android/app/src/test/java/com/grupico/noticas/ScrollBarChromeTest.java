package com.grupico.noticas;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class ScrollBarChromeTest {

    @Test
    public void tracksScrollProgressOneToOne() {
        ScrollBarChrome chrome = new ScrollBarChrome(1f);

        // Bind active list at top.
        assertFalse(chrome.onScrolled("list-1", 0, 500, 0));
        assertEquals(0f, chrome.getProgress(), 0.0001f);

        // Scrolling down 13px hides 25% of the bars.
        assertTrue(chrome.onScrolled("list-1", 13, 500, 13));
        assertEquals(0.25f, chrome.getProgress(), 0.0001f);
        assertFalse(chrome.isHidden());

        // Scrolling down to 52px fully hides the bars.
        assertTrue(chrome.onScrolled("list-1", 52, 500, 39));
        assertEquals(1f, chrome.getProgress(), 0.0001f);
        assertTrue(chrome.isHidden());

        // Further downward scroll stays clamped at 1.
        assertFalse(chrome.onScrolled("list-1", 200, 500, 148));
        assertEquals(1f, chrome.getProgress(), 0.0001f);

        // Scrolling up 26px reveals 50% of the bars.
        assertTrue(chrome.onScrolled("list-1", 174, 500, -26));
        assertEquals(0.5f, chrome.getProgress(), 0.0001f);
        assertFalse(chrome.isHidden());

        // Scrolling up another 26px fully restores the bars.
        assertTrue(chrome.onScrolled("list-1", 148, 500, -26));
        assertEquals(0f, chrome.getProgress(), 0.0001f);
    }

    @Test
    public void staysShownOnShortListsAndClampsNearTop() {
        ScrollBarChrome chrome = new ScrollBarChrome(1f);

        assertFalse(chrome.onScrolled("short", 0, 60, 0));
        assertFalse(chrome.onScrolled("short", 60, 60, 60));
        assertEquals(0f, chrome.getProgress(), 0.0001f);

        assertFalse(chrome.onScrolled("long", 0, 400, 0));
        assertTrue(chrome.onScrolled("long", 100, 400, 100));
        assertEquals(1f, chrome.getProgress(), 0.0001f);

        // Jumping near the top clamps progress to scrollTop / travel.
        assertTrue(chrome.onScrolled("long", 13, 400, -10));
        assertEquals(0.25f, chrome.getProgress(), 0.0001f);

        assertTrue(chrome.onScrolled("long", 0, 400, -13));
        assertEquals(0f, chrome.getProgress(), 0.0001f);
    }

    @Test
    public void showResetsProgress() {
        ScrollBarChrome chrome = new ScrollBarChrome(2f);

        assertFalse(chrome.onScrolled("list-1", 0, 1000, 0));
        assertTrue(chrome.onScrolled("list-1", 52, 1000, 52));
        assertEquals(0.5f, chrome.getProgress(), 0.0001f);

        assertTrue(chrome.show());
        assertEquals(0f, chrome.getProgress(), 0.0001f);
        assertFalse(chrome.show());
    }

    @Test
    public void onListSwitchedRespectsDestinationScroll() {
        ScrollBarChrome chrome = new ScrollBarChrome(1f);

        // Scroll down list-1 to hide bars completely.
        assertFalse(chrome.onScrolled("list-1", 0, 500, 0));
        assertTrue(chrome.onScrolled("list-1", 100, 500, 100));
        assertTrue(chrome.isHidden());

        // Swiping to a list already scrolled past travel keeps bars hidden.
        assertFalse(chrome.onListSwitched("list-2", 160, 500));
        assertEquals(1f, chrome.getProgress(), 0.0001f);

        // Swiping to a partially scrolled list clamps to scrollTop / travel.
        assertTrue(chrome.onListSwitched("list-3", 26, 500));
        assertEquals(0.5f, chrome.getProgress(), 0.0001f);

        // Swiping to a list at the top reveals bars fully.
        assertTrue(chrome.onListSwitched("list-4", 0, 500));
        assertEquals(0f, chrome.getProgress(), 0.0001f);

        // Hide again, then swipe to a short list: bars reveal fully.
        assertTrue(chrome.onScrolled("list-1", 100, 500, 100));
        assertTrue(chrome.isHidden());
        assertTrue(chrome.onListSwitched("short", 40, 60));
        assertEquals(0f, chrome.getProgress(), 0.0001f);
    }
}
