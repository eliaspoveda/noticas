package com.grupico.noticas;

import org.junit.Test;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

/**
 * Sound synthesis and Web <-> Android parity tests for {@link Sounds}.
 */
public final class SoundsTest {

    private static final int RATE = 48000;

    private static float peak(float[] samples) {
        float max = 0f;
        for (float s : samples) max = Math.max(max, Math.abs(s));
        return max;
    }

    private static int durationMs(float[] samples) {
        return Math.round(samples.length * 1000f / RATE);
    }

    @Test
    public void refinedSoundsRenderNonSilentAudioWithExpectedDurations() {
        float[] listDelete = Sounds.renderSamples("listDelete", null);
        float[] categoryDelete = Sounds.renderSamples("categoryDelete", null);
        float[] categorySelect = Sounds.renderSamples("categorySelect", null);
        float[] completedOpen = Sounds.renderSamples("completedOpen", null);
        float[] completedClose = Sounds.renderSamples("completedClose", null);
        float[] searchOpen = Sounds.renderSamples("searchOpen", null);
        float[] searchClose = Sounds.renderSamples("searchClose", null);

        for (float[] samples : new float[][]{
                listDelete, categoryDelete, categorySelect,
                completedOpen, completedClose, searchOpen, searchClose}) {
            assertNotNull(samples);
            assertTrue("rendered sound should be non-silent", peak(samples) > 0.005f);
        }

        // renderSamples includes the 20ms tail buffer from Synth.tone/whoosh.
        assertTrue("listDelete ~190ms (+20ms tail)", durationMs(listDelete) >= 195 && durationMs(listDelete) <= 230);
        assertTrue("categoryDelete ~220ms (+20ms tail)", durationMs(categoryDelete) >= 225 && durationMs(categoryDelete) <= 260);
        assertTrue("categorySelect ~36ms (+20ms tail)", durationMs(categorySelect) >= 45 && durationMs(categorySelect) <= 70);
        assertTrue("completedOpen ~220ms (+20ms tail)", durationMs(completedOpen) >= 225 && durationMs(completedOpen) <= 260);
        assertTrue("completedClose ~190ms (+20ms tail)", durationMs(completedClose) >= 195 && durationMs(completedClose) <= 230);
        assertTrue("searchOpen instant (<60ms incl. tail)", durationMs(searchOpen) <= 60);
        assertTrue("searchClose instant (<60ms incl. tail)", durationMs(searchClose) <= 60);

        assertNull("unknown sound returns null", Sounds.renderSamples("doesNotExist", null));
    }

    @Test
    public void soundsCatalogMatchesWebAndRemovesUnusedHelpers() throws Exception {
        String androidSrc = AndroidUiAuditTest.readJavaSource("Sounds.java");
        assertFalse("unused ticks helper removed", androidSrc.contains("void ticks("));
        assertFalse("unused clicks helper removed", androidSrc.contains("void clicks("));

        Path webPath = Paths.get("../../../packages/board/src/sounds.js");
        if (!Files.exists(webPath)) {
            webPath = Paths.get("../../packages/board/src/sounds.js");
        }
        if (!Files.exists(webPath)) {
            webPath = Paths.get("packages/board/src/sounds.js");
        }
        String webSrc = new String(Files.readAllBytes(webPath), StandardCharsets.UTF_8);

        Set<String> androidNames = new HashSet<>();
        Matcher am = Pattern.compile("case \"([a-zA-Z0-9_]+)\":").matcher(androidSrc);
        while (am.find()) androidNames.add(am.group(1));

        int start = webSrc.indexOf("const sounds = {");
        int end = webSrc.indexOf("\n};", start);
        String soundsBlock = webSrc.substring(start, end);
        Set<String> webNames = new HashSet<>();
        Matcher wm = Pattern.compile("^  ([a-zA-Z0-9_]+)\\(ac", Pattern.MULTILINE).matcher(soundsBlock);
        while (wm.find()) webNames.add(wm.group(1));
        webNames.removeAll(Arrays.asList("sidebarExpand", "sidebarCollapse"));

        assertEquals("Android Sounds.java must match Web sounds.js", webNames, androidNames);
    }

    @Test
    public void categorySelectPlaysOnlyOnUserInitiatedCategoryChange() throws Exception {
        String main = AndroidUiAuditTest.readJavaSource("MainActivity.java");
        assertTrue(
                "onSelectCategory should delegate with playSound=true",
                main.contains("public void onSelectCategory(String categoryId) {\n        selectCategory(categoryId, true);"));
        assertTrue(
                "selectCategory should play categorySelect only after same-category early return",
                main.contains("if (playSound) Sounds.play(\"categorySelect\");"));
        int sameCatIdx = main.indexOf("if (categoryId.equals(board.optString(\"selectedId\")))");
        int playIdx = main.indexOf("if (playSound) Sounds.play(\"categorySelect\");");
        assertTrue("same-category guard must precede Sounds.play(\"categorySelect\")", sameCatIdx > 0 && playIdx > sameCatIdx);

        String mgr = AndroidUiAuditTest.readJavaSource("CategoryAndListManagerScreens.java");
        assertTrue(
                "Archived category open should guard against re-selecting active category before playing categorySelect",
                mgr.contains("if (cur != null && !id.equals(cur.optString(\"selectedId\"))) {\n                Sounds.play(\"categorySelect\");"));
    }
}
