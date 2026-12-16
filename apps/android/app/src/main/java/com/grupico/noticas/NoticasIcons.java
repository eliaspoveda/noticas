package com.grupico.noticas;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.Path;
import android.view.View;

import androidx.core.graphics.PathParser;

import org.json.JSONObject;

import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Pure-vector renderer for Noticas's Omarchy stroke icons (`packages/board/src/icons.js`, 24x24 viewBox,
 * square caps, miter joins) and category icon resolution (`packages/board/src/category-icons.js`).
 */
public final class NoticasIcons {
    public static final String DEFAULT_CATEGORY_ICON = "folder";

    /** All 71 category icons in exact picker order from `packages/board/src/text.js`. */
    public static final String[] CATEGORY_ICONS = {
            "home", "briefcase", "cart", "book", "idea", "star", "heart", "smile", "baby", "suitcase", "car", "train",
            "dumbbell", "food", "coffee", "cake", "music", "headphones", "camera", "film", "game", "puzzle", "gift",
            "balloon", "money", "school", "code", "palette", "scissors", "leaf", "flower", "tree", "paw", "wrench",
            "broom", "shirt", "bed", "box", "calendar", "health", "flag", "trophy", "rocket", "mail", "plane", "map",
            "globe", "mountain", "tent", "umbrella", "anchor", "bike", "ball", "pill", "phone", "chat", "tag",
            "chart", "target", "clipboard", "pencil", "lock", "key", "shield", "cloud", "bolt", "flame", "clock",
            "sun", "moon", "folder"
    };

    private static final Set<String> CATEGORY_ICON_SET =
            Collections.unmodifiableSet(new HashSet<>(Arrays.asList(CATEGORY_ICONS)));
    private static final Set<String> RETIRED_CATEGORY_ICONS = Collections.singleton("people");

    private static final class ShapeSpec {
        final String pathData;
        final float[] circle; // cx, cy, r
        final float[] rect;   // x, y, w, h, rx
        final float strokeWidth; // <= 0 means use default

        ShapeSpec(String pathData, float strokeWidth) {
            this.pathData = pathData;
            this.circle = null;
            this.rect = null;
            this.strokeWidth = strokeWidth;
        }

        static ShapeSpec p(String d) { return new ShapeSpec(d, 0f); }
        static ShapeSpec p(String d, float sw) { return new ShapeSpec(d, sw); }
        static ShapeSpec c(float cx, float cy, float r) { return new ShapeSpec(new float[]{cx, cy, r}, null); }
        static ShapeSpec r(float x, float y, float w, float h, float rx) { return new ShapeSpec(null, new float[]{x, y, w, h, rx}); }

        private ShapeSpec(float[] circle, float[] rect) {
            this.pathData = null;
            this.circle = circle;
            this.rect = rect;
            this.strokeWidth = 0f;
        }
    }

    private static final Map<String, ShapeSpec[]> ICONS = new HashMap<>();

    static {
        // UI & Action icons
        add("plus", ShapeSpec.p("M12 5v14M5 12h14"));
        add("search", ShapeSpec.c(10.5f, 10.5f, 6f), ShapeSpec.p("m15 15 5 5"));
        add("gear", ShapeSpec.p("M9.7 3h4.6l.6 2.5 1.4.8 2.5-.8 2.3 4-1.9 1.7v1.6l1.9 1.7-2.3 4-2.5-.8-1.4.8-.6 2.5H9.7l-.6-2.5-1.4-.8-2.5.8-2.3-4 1.9-1.7v-1.6L2.9 9.5l2.3-4 2.5.8 1.4-.8z"), ShapeSpec.c(12f, 12f, 3f));
        add("eye", ShapeSpec.p("M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12Z"), ShapeSpec.c(12f, 12f, 2.5f));
        add("eye-off", ShapeSpec.p("m3 3 18 18M10 6.2c.6-.1 1.3-.2 2-.2 6.4 0 10 6 10 6a17 17 0 0 1-3 3.2M6.2 8A17 17 0 0 0 2 12s3.6 6 10 6c1.5 0 2.9-.3 4.1-.8M10.2 10.2a2.5 2.5 0 0 0 3.6 3.6"));
        add("back", ShapeSpec.p("m12 5-7 7 7 7M5 12h14"));
        add("move", ShapeSpec.p("M4 12h13M13 7l5 5-5 5"), ShapeSpec.p("M20 5v14"));
        add("chevron-down", ShapeSpec.p("m7 10 5 5 5-5"));
        add("chevron-left", ShapeSpec.p("m14 7-5 5 5 5"));
        add("chevron-right", ShapeSpec.p("m10 7 5 5-5 5"));
        add("subtask", ShapeSpec.p("M5 4v11h14m-5-5 5 5-5 5"));
        add("close", ShapeSpec.p("m6 6 12 12M6 18 18 6"));
        add("dots", ShapeSpec.r(4f, 11f, 2f, 2f, 0f), ShapeSpec.r(11f, 11f, 2f, 2f, 0f), ShapeSpec.r(18f, 11f, 2f, 2f, 0f));
        add("dots-vertical", ShapeSpec.r(11f, 4f, 2f, 2f, 0f), ShapeSpec.r(11f, 11f, 2f, 2f, 0f), ShapeSpec.r(11f, 18f, 2f, 2f, 0f));
        add("person", ShapeSpec.c(12f, 8f, 3f), ShapeSpec.p("M5 20v-1a7 7 0 0 1 14 0v1"));
        add("edit", ShapeSpec.p("m14 5 5 5M4 20l5-1L21 7a2 2 0 0 0-5-5L4 14z"));
        // The picture editor's tools: turn left, crop and step back.
        add("rotate", ShapeSpec.p("M4.5 9.5A8 8 0 1 1 4 14"), ShapeSpec.p("M4 4.5v5h5"));
        add("crop", ShapeSpec.p("M7 3v14h14M3 7h14v14"));
        add("undo", ShapeSpec.p("M9 14 4 9l5-5"), ShapeSpec.p("M4 9h10.5a5.5 5.5 0 0 1 0 11H11"));
        add("trash", ShapeSpec.p("M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"));
        add("archive", ShapeSpec.p("M3.5 4.5h17v4h-17zM5 8.5v11h14v-11M10 12h4"));
        add("unarchive", ShapeSpec.p("M3.5 4.5h17v4h-17zM5 8.5v11h14v-11M12 18v-6M9.5 14.5 12 12l2.5 2.5"));
        add("grip", ShapeSpec.p("M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01", 3f));
        add("monitor", ShapeSpec.r(3f, 4f, 18f, 12f, 2f), ShapeSpec.p("M8 20h8M12 16v4"));
        add("sun", ShapeSpec.c(12f, 12f, 4f), ShapeSpec.p("M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"));
        add("moon", ShapeSpec.p("M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"));
        add("notes", ShapeSpec.p("M4 6h16M4 12h16M4 18h10"));
        add("bell", ShapeSpec.p("M18 14.5v-5a6 6 0 0 0-12 0v5l-1.5 2h15z"), ShapeSpec.p("M10 19a2.2 2.2 0 0 0 4 0"));
        add("clock", ShapeSpec.c(12f, 12f, 8.5f), ShapeSpec.p("M12 7.5V12l3 2"));
        add("keyboard", ShapeSpec.r(3f, 6.5f, 18f, 11f, 0f), ShapeSpec.p("M7 10h.01M10.5 10h.01M14 10h.01M17 10h.01M7 13.5h.01M17 13.5h.01M10 14h4"));
        add("repeat", ShapeSpec.p("m17 3 3 3-3 3"), ShapeSpec.p("M4 11V9.5A3.5 3.5 0 0 1 7.5 6H20M7 21l-3-3 3-3"), ShapeSpec.p("M20 13v1.5a3.5 3.5 0 0 1-3.5 3.5H4"));
        add("image", ShapeSpec.r(3.5f, 4.5f, 17f, 15f, 0f), ShapeSpec.c(9f, 10f, 1.5f), ShapeSpec.p("m4 17 5-4 4 3 3-2.5 4.5 3.5"));
        add("file", ShapeSpec.p("M6 3h8l4 4v14H6z"), ShapeSpec.p("M14 3v4h4M9 13h6M9 17h6"));
        add("link", ShapeSpec.p("M10 14a4 4 0 0 0 5.7 0l3.6-3.6a4 4 0 0 0-5.7-5.7l-1.4 1.4M14 10a4 4 0 0 0-5.7 0l-3.6 3.6a4 4 0 0 0 5.7 5.7l1.4-1.4"));
        add("check", ShapeSpec.p("m5 12 4 4L19 6"));
        add("task-check", ShapeSpec.p("m5 12 4 4L19 6", 2.2f));
        // An open task's box, for turning a note into a task.
        add("checkbox", ShapeSpec.r(5f, 5f, 14f, 14f, 0f));
        add("sound", ShapeSpec.p("M4 9h4l5-4v14l-5-4H4z"), ShapeSpec.p("M16.5 9a4.5 4.5 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11"));
        add("sound-off", ShapeSpec.p("M4 9h4l5-4v14l-5-4H4z"), ShapeSpec.p("m16.5 9.5 5 5m0-5-5 5"));
        add("download", ShapeSpec.p("M12 4v11m-5-5 5 5 5-5M5 20h14"));
        add("upload", ShapeSpec.p("M12 15V4M7 9l5-5 5 5M5 20h14"));

        // Category icons (clock, sun and moon are registered above). People is drawn for the shared mark only: it is no
        // longer a category icon.
        add("home", ShapeSpec.p("M3.5 11 12 4l8.5 7M6 9v11h12V9"), ShapeSpec.p("M10 20v-6h4v6"));
        add("briefcase", ShapeSpec.p("M3.5 7.5h17v12h-17zM9 7.5v-3h6v3M3.5 12.5h17"));
        add("cart", ShapeSpec.p("M3 4.5h2.5l2 10.5h11l2-7.5H6.4"), ShapeSpec.c(9f, 19f, 1.3f), ShapeSpec.c(17f, 19f, 1.3f));
        add("book", ShapeSpec.p("M3.5 5H9a3 3 0 0 1 3 3v12a2.5 2.5 0 0 0-2.5-2.5h-6zM20.5 5H15a3 3 0 0 0-3 3v12a2.5 2.5 0 0 1 2.5-2.5h6z"));
        add("idea", ShapeSpec.p("M9.5 17.5h5M10.5 20.5h3M12 3.5a5.5 5.5 0 0 0-3.2 10V17h6.4v-3.5A5.5 5.5 0 0 0 12 3.5Z"));
        add("star", ShapeSpec.p("m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"));
        add("heart", ShapeSpec.p("M12 19.5s-8-4.6-8-10a4.2 4.2 0 0 1 8-1.8 4.2 4.2 0 0 1 8 1.8c0 5.4-8 10-8 10Z"));
        add("suitcase", ShapeSpec.p("M4 8h16v12H4zM9 8V4.5h6V8M8 8v12M16 8v12"));
        add("car", ShapeSpec.p("M3.5 16.5V12L6 6.5h12l2.5 5.5v4.5zM3.5 12h17"), ShapeSpec.c(7.5f, 16.5f, 1.8f), ShapeSpec.c(16.5f, 16.5f, 1.8f));
        add("dumbbell", ShapeSpec.p("M7 7.5v9M17 7.5v9M4 10v4M20 10v4M7 12h10"));
        add("food", ShapeSpec.p("M7 3.5v17M4.5 3.5v4.5a2.5 2.5 0 0 0 5 0V3.5M17 20.5v-17c-2 1-3 3.5-3 7.5h3"));
        add("coffee", ShapeSpec.p("M4 9h12v5.5a5.5 5.5 0 0 1-5.5 5.5h-1A5.5 5.5 0 0 1 4 14.5zM16 11h1.5a2.5 2.5 0 0 1 0 5H16M8 3.5v2.5M12 3.5v2.5"));
        add("music", ShapeSpec.p("M9 18V5.5l11-2V16"), ShapeSpec.c(6.5f, 18f, 2.5f), ShapeSpec.c(17.5f, 16f, 2.5f));
        add("camera", ShapeSpec.p("M3.5 7.5h4L9 5h6l1.5 2.5h4v12h-17z"), ShapeSpec.c(12f, 13f, 3.5f));
        add("film", ShapeSpec.p("M3.5 5h17v14h-17zM7.5 5v14M16.5 5v14M3.5 9.5h4M3.5 14.5h4M16.5 9.5h4M16.5 14.5h4"));
        add("game", ShapeSpec.p("M3 9h18v9H3zM7.5 11.5v4M5.5 13.5h4"), ShapeSpec.p("M15 13.5h.01M18 13.5h.01", 2.4f));
        add("gift", ShapeSpec.p("M4.5 11h15v9h-15zM3.5 7.5h17V11h-17zM12 7.5V20M12 7.5C10 4 7 4 7 6s3 1.5 5 1.5Zm0 0c2-3.5 5-3.5 5-1.5s-3 1.5-5 1.5Z"));
        add("money", ShapeSpec.p("M3 6.5h18v11H3z"), ShapeSpec.c(12f, 12f, 2.5f), ShapeSpec.p("M6.5 12h.01M17.5 12h.01", 2.4f));
        add("school", ShapeSpec.p("m12 5 9.5 4.5L12 14 2.5 9.5z"), ShapeSpec.p("M6.5 11.5V16c3 2.5 8 2.5 11 0v-4.5M21.5 9.5V15"));
        add("code", ShapeSpec.p("m8 7-5 5 5 5M16 7l5 5-5 5M13.5 4.5l-3 15"));
        add("palette", ShapeSpec.p("M12 3.5a8.5 8.5 0 1 0 0 17c1.4 0 2-1 1.5-2.2-.6-1.4.3-2.8 1.8-2.8H17a3.5 3.5 0 0 0 3.5-3.5c0-4.7-3.8-8.5-8.5-8.5Z"), ShapeSpec.p("M7.5 12h.01M9.5 8h.01M14.5 8h.01", 2.4f));
        add("leaf", ShapeSpec.p("M5 19c0-8 5-13 14.5-14C19.5 14 14.5 19 5 19ZM5 19l7-7"));
        add("paw", ShapeSpec.p("M12 12c-3 0-5 3.5-5 5.5s2 2.5 5 1.5c3 1 5 .5 5-1.5S15 12 12 12Z"), ShapeSpec.c(6.5f, 10f, 1.5f), ShapeSpec.c(10f, 6.5f, 1.5f), ShapeSpec.c(14f, 6.5f, 1.5f), ShapeSpec.c(17.5f, 10f, 1.5f));
        add("wrench", ShapeSpec.p("M15 3.8a4.5 4.5 0 0 0-5.6 5.8L3.5 15.5l5 5 5.9-5.9a4.5 4.5 0 0 0 5.8-5.6l-2.9 2.9-3.2-.7-.7-3.2z"));
        add("calendar", ShapeSpec.p("M3.5 5.5h17v15h-17zM3.5 10h17M8 3v4M16 3v4"));
        add("people", ShapeSpec.c(9f, 8f, 3f), ShapeSpec.p("M3 20v-.5a6 6 0 0 1 12 0v.5M15.5 5.3a3 3 0 0 1 0 5.4M18 14a6 6 0 0 1 3 5.5v.5"));
        add("health", ShapeSpec.p("M9 3.5h6V9h5.5v6H15v5.5H9V15H3.5V9H9z"));
        add("flag", ShapeSpec.p("M5.5 21V4M5.5 4.5h12L15 8.5l2.5 4h-12"));
        add("mail", ShapeSpec.p("M3.5 5.5h17v13h-17z"), ShapeSpec.p("m3.5 6.5 8.5 7 8.5-7"));
        add("plane", ShapeSpec.p("M12 3.5c1 0 1.5 1 1.5 2.5v4l7 4v2l-7-2v4l2 1.5v1.5L12 20l-3.5 1v-1.5l2-1.5v-4l-7 2v-2l7-4V6c0-1.5.5-2.5 1.5-2.5Z"));
        add("globe", ShapeSpec.c(12f, 12f, 8.5f), ShapeSpec.p("M3.5 12h17M12 3.5c-2.3 2.4-3.5 5.2-3.5 8.5s1.2 6.1 3.5 8.5c2.3-2.4 3.5-5.2 3.5-8.5S14.3 5.9 12 3.5Z"));
        add("mountain", ShapeSpec.p("M2.5 19.5 9 7.5l4 7.5 2.5-4 6 8.5z"));
        add("umbrella", ShapeSpec.p("M3.5 12a8.5 8.5 0 0 1 17 0zM12 12v6.5a2 2 0 0 1-4 0"));
        add("bike", ShapeSpec.c(6f, 15.5f, 3.5f), ShapeSpec.c(18f, 15.5f, 3.5f), ShapeSpec.p("M6 15.5h6L9.5 9zM9.5 9H15l-3 6.5M15 9l3 6.5M15 9l-.8-2.5h2.3M9.5 9V7M8 7h3"));
        add("ball", ShapeSpec.c(12f, 12f, 8.5f), ShapeSpec.p("M3.5 12h17M12 3.5v17M6 6a8.5 8.5 0 0 1 0 12M18 6a8.5 8.5 0 0 0 0 12"));
        add("pill", ShapeSpec.p("M10.5 20a4.6 4.6 0 0 1-6.5-6.5L13.5 4a4.6 4.6 0 0 1 6.5 6.5zM8.75 8.75l6.5 6.5"));
        add("phone", ShapeSpec.p("M7 3h10v18H7zM11 17.5h2"));
        add("chat", ShapeSpec.p("M3.5 4.5h17v11.5H9l-5.5 4z"));
        add("tag", ShapeSpec.p("M3.5 3.5h8l9 9-8 8-9-9z"), ShapeSpec.c(8f, 8f, 1.2f));
        add("chart", ShapeSpec.p("M3.5 20h17M7 16.5v-5M12 16.5V6.5M17 16.5v-7"));
        add("target", ShapeSpec.c(12f, 12f, 8.5f), ShapeSpec.c(12f, 12f, 5f), ShapeSpec.c(12f, 12f, 1.5f));
        add("clipboard", ShapeSpec.p("M9 4.5H5.5v16h13v-16H15M9 3h6v3H9zM9 11h6M9 15h4"));
        add("pencil", ShapeSpec.p("m14 5 5 5M4 20l5-1L21 7a2 2 0 0 0-5-5L4 14z"));
        add("lock", ShapeSpec.p("M5 10.5h14v10H5zM8 10.5V7a4 4 0 0 1 8 0v3.5M12 14.5v2.5"));
        add("key", ShapeSpec.c(7.5f, 16f, 4f), ShapeSpec.p("M10.5 13 19 4.5M16 7.5l2.5 2.5M13.5 10l2 2"));
        add("cloud", ShapeSpec.p("M7 19a4 4 0 0 1-.4-8 5.5 5.5 0 0 1 10.7-1.5A4.75 4.75 0 0 1 17 19z"));
        add("folder", ShapeSpec.p("M3.5 6h6.5l2 2.5h8.5v11h-17z"));
        add("smile", ShapeSpec.c(12f, 12f, 8.5f), ShapeSpec.p("M9 10h.01M15 10h.01", 2.4f), ShapeSpec.p("M8.5 14.5a4 4 0 0 0 7 0"));
        add("baby", ShapeSpec.c(12f, 13f, 7f), ShapeSpec.p("M12 6c0-1.5 1-2.5 2.5-2.5M10.5 16.5h3"), ShapeSpec.p("M9.5 12.5h.01M14.5 12.5h.01", 2.4f));
        add("cake", ShapeSpec.p("M4.5 12.5h15v8h-15zM4.5 16c2.5 1.5 5 1.5 7.5 0s5-1.5 7.5 0M8 12.5V10M12 12.5V10M16 12.5V10"), ShapeSpec.p("M8 6h.01M12 6h.01M16 6h.01", 2.4f));
        add("balloon", ShapeSpec.p("M12 3.5a5.5 6.5 0 0 0-5.5 6.5c0 3.6 2.5 6 5.5 6s5.5-2.4 5.5-6A5.5 6.5 0 0 0 12 3.5ZM12 16v1.5c-1.5.8-1.5 2.2 0 3"));
        add("rocket", ShapeSpec.p("M12 3c3 2.5 4 5.5 4 9v4.5H8V12c0-3.5 1-6.5 4-9ZM8 12.5l-3 3V19l3-1.5M16 12.5l3 3V19l-3-1.5M10.5 19.5 12 21.5l1.5-2"), ShapeSpec.c(12f, 9.5f, 1.5f));
        add("trophy", ShapeSpec.p("M7 4h10v5a5 5 0 0 1-10 0zM7 6H4v1.5a3 3 0 0 0 3 3M17 6h3v1.5a3 3 0 0 1-3 3M12 14v3.5M8 17.5h8v3H8z"));
        add("bolt", ShapeSpec.p("M13 3 5.5 13.5H12l-1 7.5 7.5-10.5H12z"));
        add("flame", ShapeSpec.p("M12 21a6 6 0 0 1-6-6c0-3.5 2.5-5.5 3.5-9 2 1 3 3 3 5 1-.5 1.8-1.6 2-3 2 1.8 3.5 4.3 3.5 7a6 6 0 0 1-6 6Z"));
        add("box", ShapeSpec.p("M3.5 7.5 12 3.5l8.5 4v9L12 20.5l-8.5-4zM3.5 7.5l8.5 4 8.5-4M12 11.5v9"));
        add("shirt", ShapeSpec.p("M8.5 3.5 3 6.5l2 4 2-1v11h10v-11l2 1 2-4-5.5-3c-.5 1.5-1.8 2.5-3.5 2.5s-3-1-3.5-2.5Z"));
        add("bed", ShapeSpec.p("M3 5v15M3 16h18M21 20v-6.5a3 3 0 0 0-3-3h-7.5V16"), ShapeSpec.c(6.5f, 12.5f, 1.5f));
        add("broom", ShapeSpec.p("M13 11l7.5-7.5M11 9 3.5 14.5l6 6L15 13zM6.5 17.5l4-4M8.5 19.5l4-4.5"));
        add("tree", ShapeSpec.p("M12 3.5 5.5 12h3L5 17h14l-3.5-5h3zM12 17v3.5"));
        add("flower", ShapeSpec.p("M7.5 4.5v4a4.5 4.5 0 0 0 9 0v-4l-2.25 2L12 4l-2.25 2.5zM12 13v7.5M12 17.5c-1-2-3-3-5-3 0 2 2 3.5 5 3"));
        add("tent", ShapeSpec.p("M3 20.5h18M12 4.5l-7.5 16M12 4.5l7.5 16M9 20.5l3-6 3 6M10.5 3 12 4.5 13.5 3"));
        add("map", ShapeSpec.p("M3.5 6 9 3.5 15 6l5.5-2.5V18L15 20.5 9 18l-5.5 2.5zM9 3.5V18M15 6v14.5"));
        add("train", ShapeSpec.p("M6 3.5h12v13H6zM6 10h12M8 16.5 6 20.5M16 16.5l2 4"), ShapeSpec.p("M9 13.5h.01M15 13.5h.01", 2.4f));
        add("anchor", ShapeSpec.c(12f, 5.5f, 2f), ShapeSpec.p("M12 7.5v13M8 11h8M4.5 13.5a7.5 7.5 0 0 0 15 0"));
        add("headphones", ShapeSpec.p("M4 17.5V13a8 8 0 0 1 16 0v4.5M4 14h3.5v6H4zM16.5 14H20v6h-3.5z"));
        add("puzzle", ShapeSpec.p("M4 7h4a2 2 0 1 1 4 0h4v4a2 2 0 1 1 0 4v4.5h-4a2 2 0 1 0-4 0H4z"));
        add("shield", ShapeSpec.p("M12 3.5 4.5 6.5v5c0 4.5 3 7.7 7.5 9 4.5-1.3 7.5-4.5 7.5-9v-5z"));
        add("scissors", ShapeSpec.c(7f, 17.5f, 2.5f), ShapeSpec.c(17f, 17.5f, 2.5f), ShapeSpec.p("M8.8 15.7 18 3.5M15.2 15.7 6 3.5"));
    }

    private static void add(String name, ShapeSpec... shapes) {
        ICONS.put(name, shapes);
    }

    private NoticasIcons() {}

    public static boolean isValidCategoryIcon(String icon) {
        return icon != null && CATEGORY_ICON_SET.contains(icon);
    }

    public static String resolveCategoryIcon(JSONObject category) {
        if (category == null) return DEFAULT_CATEGORY_ICON;
        String explicit = category.optString("icon", "");
        if (!explicit.isEmpty()) {
            // People looked like the shared mark and is no longer offered: such a category shows its name's icon.
            if (!RETIRED_CATEGORY_ICONS.contains(explicit)) {
                return CATEGORY_ICON_SET.contains(explicit) ? explicit : DEFAULT_CATEGORY_ICON;
            }
        }
        return suggestCategoryIcon(category.optString("name", ""));
    }

    private static final java.util.regex.Pattern WORD_RE =
            java.util.regex.Pattern.compile("[\\p{L}\\p{N}-]+");

    private static final String[][] CATEGORY_ICON_WORDS = {
            {"home", "home", "house", "personal", "chore", "household", "apartment"},
            {"briefcase", "work", "job", "office", "business", "client", "career", "meeting", "team"},
            {"cart", "shop", "grocer", "errand", "buy", "store"},
            {"book", "read", "book", "study", "learn", "library"},
            {"idea", "idea", "brainstorm", "inspiration", "thought"},
            {"star", "favorite", "favourite", "important", "wish", "priority"},
            {"heart", "love", "relationship", "wedding", "dating", "partner", "self-care"},
            {"suitcase", "travel", "trip", "vacation", "holiday", "packing"},
            {"car", "car", "drive", "driving", "commute", "vehicle"},
            {"dumbbell", "fitness", "gym", "workout", "exercise", "sport", "training", "running"},
            {"food", "food", "recipe", "cook", "meal", "restaurant", "dinner", "lunch"},
            {"coffee", "coffee", "cafe", "café", "tea"},
            {"music", "music", "song", "band", "playlist", "album"},
            {"camera", "photo", "camera", "picture"},
            {"film", "movie", "film", "watch", "tv", "show", "series"},
            {"game", "game", "gaming", "play"},
            {"gift", "gift", "christmas", "present"},
            {"money", "money", "financ", "budget", "bill", "tax", "bank", "expense", "invest"},
            {"school", "school", "class", "college", "university", "homework", "course", "exam"},
            {"code", "code", "coding", "dev", "programming", "software", "app"},
            {"palette", "art", "design", "draw", "creative", "paint"},
            {"leaf", "garden", "plant", "nature", "outdoor"},
            {"paw", "pet", "dog", "cat", "puppy", "vet"},
            {"wrench", "repair", "fix", "diy", "maintenance", "tool", "renovation"},
            {"calendar", "event", "plan", "schedule", "appointment", "week", "today"},
            {"smile", "friend", "social", "people", "fun", "hangout"},
            {"baby", "family", "kid", "children", "child", "baby", "parent"},
            {"cake", "birthday", "cake", "bake", "baking", "anniversary"},
            {"balloon", "party", "celebrat", "festival", "balloon"},
            {"rocket", "launch", "startup", "rocket", "release"},
            {"trophy", "win", "award", "competition", "achievement", "trophy", "tournament"},
            {"bolt", "quick", "energy", "power", "electric"},
            {"flame", "hot", "fire", "streak", "burn"},
            {"box", "move", "moving", "package", "delivery", "shipping", "storage", "box"},
            {"shirt", "clothes", "clothing", "fashion", "wardrobe", "outfit", "laundry"},
            {"bed", "bed", "bedroom", "nap"},
            {"broom", "clean", "cleaning", "tidy", "declutter", "broom"},
            {"tree", "tree", "forest", "woods"},
            {"flower", "flower", "bloom", "spring", "florist"},
            {"tent", "camping", "tent"},
            {"map", "map", "route", "places", "visit", "explore", "sightseeing"},
            {"train", "train", "transit", "metro", "subway", "rail"},
            {"anchor", "boat", "sail", "anchor", "cruise", "fishing"},
            {"headphones", "podcast", "audio", "listen", "audiobook", "headphone"},
            {"puzzle", "puzzle", "hobby", "hobbies"},
            {"shield", "insurance", "warranty", "safety", "protect", "shield"},
            {"scissors", "craft", "sewing", "haircut", "scissor"},
            {"health", "health", "doctor", "medical", "medicine", "dentist", "therapy"},
            {"flag", "goal", "project", "someday", "resolution", "milestone"},
            {"mail", "email", "mail", "inbox", "message", "letter"},
            {"plane", "flight", "fly", "airport", "plane"},
            {"globe", "world", "language", "abroad", "international", "spanish", "english", "french", "german"},
            {"mountain", "hike", "hiking", "mountain", "climb", "ski", "skiing"},
            {"umbrella", "beach", "summer", "weather", "rain"},
            {"bike", "bike", "bicycle", "cycling", "ride"},
            {"ball", "ball", "soccer", "football", "basketball", "tennis", "match"},
            {"pill", "pill", "medication", "pharmacy", "prescription", "vitamin"},
            {"phone", "phone", "call", "mobile", "contact"},
            {"chat", "chat", "talk", "conversation", "discuss", "feedback", "question"},
            {"tag", "sale", "sell", "price", "deal", "tag"},
            {"chart", "stats", "report", "analytics", "metric", "growth", "sales"},
            {"target", "target", "focus", "objective", "okr"},
            {"clipboard", "todo", "to-do", "checklist", "list", "admin", "paperwork"},
            {"pencil", "write", "writing", "draft", "journal", "blog", "note"},
            {"lock", "private", "secret", "password", "security"},
            {"key", "key", "rent", "landlord", "estate", "property"},
            {"cloud", "cloud", "server", "hosting", "backup"},
            {"clock", "time", "deadline", "urgent", "soon", "later", "waiting"},
            {"sun", "morning", "sun", "daily", "routine", "habit"},
            {"moon", "night", "evening", "sleep", "dream"},
    };

    private static boolean iconWordMatches(String word, String key) {
        return word.equals(key)
                || word.equals(key + "s")
                || word.equals(key + "es")
                || (key.length() > 3 && word.startsWith(key));
    }

    public static String suggestCategoryIcon(String name) {
        if (name == null || name.trim().isEmpty()) return DEFAULT_CATEGORY_ICON;
        String lower = name.toLowerCase(Locale.getDefault());
        java.util.regex.Matcher m = WORD_RE.matcher(lower);
        String best = DEFAULT_CATEGORY_ICON;
        int bestLength = 0;
        while (m.find()) {
            String word = m.group();
            for (String[] row : CATEGORY_ICON_WORDS) {
                String icon = row[0];
                for (int i = 1; i < row.length; i++) {
                    String key = row[i];
                    if (key.length() > bestLength && iconWordMatches(word, key)) {
                        best = icon;
                        bestLength = key.length();
                    }
                }
            }
        }
        return CATEGORY_ICON_SET.contains(best) ? best : DEFAULT_CATEGORY_ICON;
    }

    /** Crisp 24x24 Omarchy vector icon view centered inside its measured bounds. */
    private static final Map<String, Path> PARSED_PATHS = new HashMap<>();

    static Path parsedPath(String pathData) {
        if (pathData == null) return null;
        synchronized (PARSED_PATHS) {
            Path p = PARSED_PATHS.get(pathData);
            if (p != null) return p;
            try {
                p = PathParser.createPathFromPathData(pathData);
                if (p != null) PARSED_PATHS.put(pathData, p);
                return p;
            } catch (RuntimeException ignored) {
                return null;
            }
        }
    }

    static void drawIcon(
            Canvas canvas,
            String iconName,
            float ox,
            float oy,
            float iconPx,
            float baseStrokeWidth,
            Paint paint,
            Path drawPath,
            Matrix matrix
    ) {
        ShapeSpec[] shapes = ICONS.get(iconName);
        if (shapes == null) shapes = ICONS.get(DEFAULT_CATEGORY_ICON);
        if (shapes == null) return;

        float scale = iconPx / 24f;
        matrix.reset();
        matrix.setScale(scale, scale);
        matrix.postTranslate(ox, oy);

        for (ShapeSpec spec : shapes) {
            float sw = (spec.strokeWidth > 0f ? spec.strokeWidth : baseStrokeWidth) * scale;
            paint.setStrokeWidth(sw);
            if (spec.pathData != null) {
                Path parsed = parsedPath(spec.pathData);
                if (parsed != null) {
                    drawPath.reset();
                    parsed.transform(matrix, drawPath);
                    canvas.drawPath(drawPath, paint);
                }
            } else if (spec.circle != null) {
                canvas.drawCircle(
                        ox + spec.circle[0] * scale,
                        oy + spec.circle[1] * scale,
                        spec.circle[2] * scale,
                        paint);
            } else if (spec.rect != null) {
                float l = ox + spec.rect[0] * scale;
                float t = oy + spec.rect[1] * scale;
                float r = l + spec.rect[2] * scale;
                float b = t + spec.rect[3] * scale;
                if (spec.rect[4] > 0f) {
                    float rx = spec.rect[4] * scale;
                    canvas.drawRoundRect(l, t, r, b, rx, rx, paint);
                } else {
                    canvas.drawRect(l, t, r, b, paint);
                }
            }
        }
    }

    static final class IconView extends View {
        private final float density;
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Matrix matrix = new Matrix();
        private final Path drawPath = new Path();
        private String iconName;
        private float iconSizeDp;
        private float baseStrokeWidth = 1.6f;

        IconView(Context ctx, String iconName, float iconSizeDp, int color) {
            super(ctx);
            this.density = ctx.getResources().getDisplayMetrics().density;
            this.iconName = iconName;
            this.iconSizeDp = iconSizeDp;
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeCap(Paint.Cap.SQUARE);
            paint.setStrokeJoin(Paint.Join.MITER);
            paint.setColor(color);
        }

        void setIcon(String name) {
            this.iconName = name;
            invalidate();
        }

        void setTint(int color) {
            paint.setColor(color);
            invalidate();
        }

        void setBaseStrokeWidth(float sw) {
            this.baseStrokeWidth = sw;
            invalidate();
        }

        @Override
        protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
            int def = Math.round(iconSizeDp * density);
            int w = resolveSize(def, widthMeasureSpec);
            int h = resolveSize(def, heightMeasureSpec);
            setMeasuredDimension(w, h);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            float iconPx = iconSizeDp * density;
            float ox = (getWidth() - iconPx) * 0.5f;
            float oy = (getHeight() - iconPx) * 0.5f;
            drawIcon(canvas, iconName, ox, oy, iconPx, baseStrokeWidth, paint, drawPath, matrix);
        }
    }

    /** Noticas sharp square brand mark (`packages/board/favicon.svg`): #7AA2F7 square + #1A1B26 checkmark. */
    static View brandMarkView(Context ctx, int sizeDp) {
        return new View(ctx) {
            private final float density = ctx.getResources().getDisplayMetrics().density;
            private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
            private final Paint stroke = new Paint(Paint.ANTI_ALIAS_FLAG);
            private final Path check = new Path();

            {
                fill.setStyle(Paint.Style.FILL);
                fill.setColor(0xFF7AA2F7);
                stroke.setStyle(Paint.Style.STROKE);
                stroke.setColor(0xFF1A1B26);
                stroke.setStrokeCap(Paint.Cap.SQUARE);
                stroke.setStrokeJoin(Paint.Join.MITER);
            }

            @Override
            protected void onMeasure(int wSpec, int hSpec) {
                int px = Math.round(sizeDp * density);
                setMeasuredDimension(px, px);
            }

            @Override
            protected void onDraw(Canvas canvas) {
                int size = Math.min(getWidth(), getHeight());
                float scale = size / 24f;
                canvas.drawRect(0, 0, size, size, fill);
                stroke.setStrokeWidth(3f * scale);
                check.reset();
                check.moveTo(6.4f * scale, 12.4f * scale);
                check.lineTo(10.1f * scale, 16.1f * scale);
                check.lineTo(17.6f * scale, 7.9f * scale);
                canvas.drawPath(check, stroke);
            }
        };
    }
}
