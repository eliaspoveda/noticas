package com.grupico.noticas;

import org.junit.Test;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.HashSet;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class LauncherIconsTest {

    private static Path resRoot() {
        Path p = Paths.get("src/main");
        return Files.exists(p) ? p : Paths.get("apps/android/app/src/main");
    }

    @Test
    public void coversAllOriginalNoticasThemesAndSelectedOmarchyThemes() {
        Set<String> ids = new HashSet<>();
        Set<String> aliases = new HashSet<>();
        for (LauncherIcons.Option opt : LauncherIcons.ALL) {
            assertTrue("duplicate id: " + opt.id, ids.add(opt.id));
            assertTrue("duplicate alias: " + opt.aliasName, aliases.add(opt.aliasName));
            assertTrue("unknown theme id: " + opt.id, ThemePalette.all().containsKey(opt.id));
            assertEquals("label matches theme: " + opt.id, ThemePalette.byId(opt.id).label, opt.label);
        }

        // All 7 Noticas original themes + 4 requested Omarchy themes.
        for (boolean dark : new boolean[]{false, true}) {
            for (String originalId : ThemePalette.idsOf(dark, false)) {
                assertTrue("missing original Noticas theme: " + originalId, ids.contains(originalId));
            }
        }
        assertTrue(ids.contains("catppuccin"));
        assertTrue(ids.contains("catppuccin-latte"));
        assertTrue(ids.contains("tokyo-night"));
        assertTrue(ids.contains("kanagawa"));
        assertEquals(11, LauncherIcons.ALL.length);
    }

    @Test
    public void normalizeAndLookupFallBackToDefault() {
        assertEquals("noticas-light", LauncherIcons.normalize(null));
        assertEquals("noticas-light", LauncherIcons.normalize(""));
        assertEquals("noticas-light", LauncherIcons.normalize("unknown-theme"));
        assertEquals(".MainActivity", LauncherIcons.byId("unknown-theme").aliasName);
        assertEquals("kanagawa", LauncherIcons.normalize("kanagawa"));
        assertEquals(".LauncherIconKanagawa", LauncherIcons.byId("kanagawa").aliasName);
    }

    @Test
    public void manifestDeclaresAllAliasesCorrectly() throws Exception {
        Path mainDir = resRoot();
        String manifest = new String(Files.readAllBytes(mainDir.resolve("AndroidManifest.xml")), StandardCharsets.UTF_8);

        int boardPos = manifest.indexOf("android:name=\".BoardActivity\"");
        assertTrue("BoardActivity must be declared in manifest", boardPos > 0);
        assertTrue("BoardActivity must stay always enabled (no enabled=false on BoardActivity)",
                !manifest.substring(boardPos, manifest.indexOf("</activity>", boardPos)).contains("android:enabled=\"false\""));

        Pattern aliasBlock = Pattern.compile("<activity-alias\\b([^>]*)>(.*?)</activity-alias>", Pattern.DOTALL);
        Matcher m = aliasBlock.matcher(manifest);
        Set<String> manifestAliases = new HashSet<>();
        int enabledCount = 0;
        while (m.find()) {
            assertTrue("activity-alias must appear after BoardActivity", m.start() > boardPos);
            String attrs = m.group(1);
            String body = m.group(2);
            assertTrue("alias targets .BoardActivity", attrs.contains("android:targetActivity=\".BoardActivity\""));
            assertTrue("alias declares android.app.shortcuts for share targets",
                    body.contains("android:name=\"android.app.shortcuts\"")
                            && body.contains("android:resource=\"@xml/shortcuts\""));
            Matcher nameMatch = Pattern.compile("android:name=\"([^\"]+)\"").matcher(attrs);
            assertTrue("alias has android:name", nameMatch.find());
            String aliasName = nameMatch.group(1);
            manifestAliases.add(aliasName);

            boolean isDefault = ".MainActivity".equals(aliasName);
            if (attrs.contains("android:enabled=\"true\"")) {
                enabledCount++;
                assertTrue("only .MainActivity should be enabled by default, found " + aliasName, isDefault);
            } else {
                assertTrue("non-default alias must be disabled by default: " + aliasName,
                        attrs.contains("android:enabled=\"false\""));
                assertFalse(".MainActivity must be enabled by default", isDefault);
            }

            Matcher iconMatch = Pattern.compile("android:icon=\"@mipmap/([^\"]+)\"").matcher(attrs);
            assertTrue("alias has mipmap icon: " + aliasName, iconMatch.find());
            Path mipmapFile = mainDir.resolve("res/mipmap-anydpi/" + iconMatch.group(1) + ".xml");
            assertTrue("mipmap resource exists: " + mipmapFile, Files.exists(mipmapFile));
        }

        assertEquals("exactly one default-enabled alias", 1, enabledCount);
        assertEquals("manifest alias count matches LauncherIcons.ALL", LauncherIcons.ALL.length, manifestAliases.size());
        for (LauncherIcons.Option opt : LauncherIcons.ALL) {
            assertTrue("manifest declares alias " + opt.aliasName, manifestAliases.contains(opt.aliasName));
        }

        String shortcuts = new String(Files.readAllBytes(mainDir.resolve("res/xml/shortcuts.xml")), StandardCharsets.UTF_8);
        assertTrue("shortcuts.xml targets BoardActivity", shortcuts.contains("com.grupico.noticas.BoardActivity"));
    }
}
