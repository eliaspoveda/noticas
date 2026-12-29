package com.grupico.noticas;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;

import org.json.JSONArray;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Something shared to Noticas from another app, as main's board read it (shared-task.js): its words are the new
 * item's title and any links go on the details line; a lone link is named by its site and path, and a post on X is
 * left for the person to name. It goes to the list it was shared to, or else the last list something shared was saved
 * to that still exists.
 */
final class SharedTask {
    private SharedTask() {}

    static final class Prefill {
        final String title;
        final String details;

        Prefill(String title, String details) {
            this.title = title;
            this.details = details;
        }
    }

    private static final Pattern LINK = Pattern.compile("https?://[^\\s<>\"]+", Pattern.CASE_INSENSITIVE);
    private static final int DETAILS_LIMIT = 10_000;
    private static final int LINK_LABEL_LIMIT = 40;
    private static final Set<String> X_HOSTS = Set.of("x.com", "twitter.com", "mobile.x.com", "mobile.twitter.com");
    private static final Pattern X_POST = Pattern.compile("^/(?:i(?:/web)?|\\w{1,15})/status(?:es)?/\\d+(?:/|$)", Pattern.CASE_INSENSITIVE);

    // A link ends before punctuation that follows it in a sentence, like "see https://example.org."
    private static String trimLink(String link) {
        String end = link;
        while (!end.isEmpty()) {
            String prev = end;
            end = end.replaceAll("[.,;:!?'\"\\u201D\\u2019\\u00BB\\u2026*_~`]+$", "");
            int open = 0, close = 0;
            for (int i = 0; i < end.length(); i++) {
                char c = end.charAt(i);
                if (c == '(' || c == '[' || c == '{') open++;
                else if (c == ')' || c == ']' || c == '}') close++;
            }
            while (!end.isEmpty() && close > open) {
                char c = end.charAt(end.length() - 1);
                if (c == ')' || c == ']' || c == '}') {
                    end = end.substring(0, end.length() - 1);
                    close--;
                } else {
                    break;
                }
            }
            if (end.equals(prev)) break;
        }
        return end;
    }

    /** A link's site and path, not the whole address (text.js linkLabel). */
    static String linkLabel(Uri parsed) {
        String host = parsed.getHost() == null ? "" : parsed.getHost().replaceFirst("(?i)^www\\.", "");
        String path = parsed.getPath() == null ? "" : parsed.getPath().replaceAll("/+$", "");
        String full = host + path;
        boolean cut = full.length() > LINK_LABEL_LIMIT;
        String label = cut ? full.substring(0, LINK_LABEL_LIMIT - 1).replaceAll("[/\\-_.]+$", "") : full;
        String query = parsed.getEncodedQuery();
        String fragment = parsed.getEncodedFragment();
        boolean more = cut || (query != null && !query.isEmpty()) || (fragment != null && !fragment.isEmpty());
        return more ? label + "…" : label;
    }

    private static String linkTitle(String link) {
        Uri url = Uri.parse(link);
        String host = url.getHost() == null ? "" : url.getHost().replaceFirst("(?i)^www\\.", "").toLowerCase(Locale.ROOT);
        String path = url.getPath() == null ? "" : url.getPath();
        if (X_HOSTS.contains(host) && X_POST.matcher(path).find()) return "";
        return host.isEmpty() ? "" : linkLabel(url);
    }

    /** Shared text as a new item: its words are the title and any links go on the details line. */
    static Prefill fromText(String text) {
        String trimmed = text == null ? "" : text.trim();
        LinkedHashSet<String> found = new LinkedHashSet<>();
        Matcher m = LINK.matcher(trimmed);
        while (m.find()) found.add(trimLink(m.group()));
        List<String> links = new ArrayList<>(found);
        // Drop each link (keeping trailing punctuation outside the link, and dropping wrapping brackets around it)
        // along with the separator apps put before it, like "Page title - https://…".
        StringBuffer markedBuf = new StringBuffer();
        Matcher rm = LINK.matcher(trimmed);
        while (rm.find()) {
            String raw = rm.group();
            String suffix = raw.substring(trimLink(raw).length()).replaceAll("[^)\\]}\"'\\u201D\\u2019\\u00BB]", "");
            rm.appendReplacement(markedBuf, Matcher.quoteReplacement("\u0000" + suffix));
        }
        rm.appendTail(markedBuf);
        String spaced = markedBuf.toString()
                .replaceAll("[ \\t]*(?:\\(\\s*\u0000\\s*\\)|\\[\\s*\u0000\\s*\\]|\\{\\s*\u0000\\s*\\}|\"\\s*\u0000\\s*\"|'\\s*\u0000\\s*'|\\u201C\\s*\u0000\\s*\\u201D|\\u2018\\s*\u0000\\s*\\u2019|\\u00AB\\s*\u0000\\s*\\u00BB)[ \\t]*|[ \\t]*(?:[-–—|:•][ \\t]*)?\u0000[ \\t]*", " ")
                .replaceAll("[ \\t]+([)\\]}])", "$1")
                .replaceAll("([(\\[{])[ \\t]+", "$1");
        StringBuilder lines = new StringBuilder();
        for (String line : spaced.split("\\r?\\n", -1)) {
            if (lines.length() > 0) lines.append('\n');
            lines.append(line.trim());
        }
        String words = lines.toString().trim();
        if (words.isEmpty()) {
            // A lone link goes on the details line and names the item by its site and path, so it can be saved in one
            // tap. The page isn't fetched for its name: that would tell the site, and opening some links uses them up.
            String title = "";
            try {
                if (!links.isEmpty()) title = linkTitle(links.get(0));
            } catch (RuntimeException ignored) {}
            return new Prefill(title, cap(String.join("\n", links), DETAILS_LIMIT));
        }
        int nl = words.indexOf('\n');
        String first = nl < 0 ? words : words.substring(0, nl);
        String rest = nl < 0 ? "" : words.substring(nl + 1).trim();
        // A title too long for its field keeps the full text in the details.
        String body = first.length() > TaskAndNoteScreens.TITLE_LIMIT ? words : rest;
        List<String> parts = new ArrayList<>();
        if (!body.isEmpty()) parts.add(body);
        parts.addAll(links);
        return new Prefill(cap(first, TaskAndNoteScreens.TITLE_LIMIT), cap(String.join("\n", parts), DETAILS_LIMIT));
    }

    private static String cap(String s, int limit) {
        return s.length() > limit ? s.substring(0, limit) : s;
    }

    // ---- The lists shared to, most recent first (app.js recentShareLists, rememberShareList) ----

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("noticas.share", Context.MODE_PRIVATE);
    }

    static List<String> recentLists(Context context) {
        List<String> out = new ArrayList<>();
        try {
            JSONArray a = new JSONArray(prefs(context).getString("lists", "[]"));
            for (int i = 0; i < a.length(); i++) {
                String id = a.optString(i, "");
                if (!id.isEmpty()) out.add(id);
            }
        } catch (org.json.JSONException ignored) {}
        return out;
    }

    static void rememberList(Context context, String listId) {
        if (listId == null || listId.isEmpty()) return;
        List<String> recent = recentLists(context);
        recent.remove(listId);
        recent.add(0, listId);
        JSONArray a = new JSONArray();
        for (int i = 0; i < Math.min(8, recent.size()); i++) a.put(recent.get(i));
        prefs(context).edit().putString("lists", a.toString()).apply();
    }

    // The kind last saved to each list, which the next new item in that list starts as (app.js lastKind). What is
    // shared from other apps keeps its own: saving links as notes says nothing about what is typed here.
    static final String SHARED_KIND = "kind";

    static String addedKindKey(String listId) {
        return "addedKind." + listId;
    }

    static boolean lastKindIsNote(Context context, String key) {
        return "note".equals(prefs(context).getString(key, "task"));
    }

    static void rememberKind(Context context, String key, boolean note) {
        prefs(context).edit().putString(key, note ? "note" : "task").apply();
    }

    static void forget(Context context) {
        prefs(context).edit().clear().apply();
    }
}
