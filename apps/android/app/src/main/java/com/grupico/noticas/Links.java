package com.grupico.noticas;

import android.content.Context;
import android.content.Intent;
import android.graphics.Canvas;
import android.graphics.ColorFilter;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.drawable.Drawable;
import android.net.Uri;
import android.text.Layout;
import android.text.SpannableStringBuilder;
import android.text.Spanned;
import android.text.TextPaint;
import android.text.TextUtils;
import android.text.style.ClickableSpan;
import android.text.style.ImageSpan;
import android.text.style.ReplacementSpan;
import android.view.MotionEvent;
import android.view.View;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The website addresses in a task's or note's text, found and shown as main's board did (text.js findLinks, linkify,
 * linkButtonsHTML): only explicit http(s) and www addresses, each drawn as a link icon before its site and path, in
 * the colour of the text around it, opening the page when tapped.
 */
final class Links {
    private Links() {}

    private static final Pattern PATTERN = Pattern.compile("(?:https?://|www\\.)[^\\s<>\"]+", Pattern.CASE_INSENSITIVE);

    private static boolean isTrailingPunct(char c) {
        return c == '.' || c == ',' || c == '!' || c == '?' || c == ':' || c == ';'
                || c == '\'' || c == '"' || c == '\u201D' || c == '\u2019' || c == '\u00BB' || c == '\u2026'
                || c == '*' || c == '_' || c == '~' || c == '`';
    }

    static final class Found {
        final int start;
        final int end;
        final String written;
        /** The address it opens, or null when it isn't a website address after all. */
        final Uri href;

        Found(int start, int end, String written, Uri href) {
            this.start = start;
            this.end = end;
            this.written = written;
            this.href = href;
        }
    }

    static List<Found> find(CharSequence text) {
        List<Found> out = new ArrayList<>();
        if (text == null || text.length() == 0) return out;
        Matcher m = PATTERN.matcher(text);
        while (m.find()) {
            String raw = m.group();
            int end = raw.length();
            while (end > 0) {
                int prev = end;
                while (end > 0 && isTrailingPunct(raw.charAt(end - 1))) end--;
                // A closing bracket belongs to the address only when the address opened one.
                int openCount = 0;
                int closeCount = 0;
                for (int i = 0; i < end; i++) {
                    char c = raw.charAt(i);
                    if (c == '(' || c == '[' || c == '{') openCount++;
                    else if (c == ')' || c == ']' || c == '}') closeCount++;
                }
                while (end > 0 && closeCount > openCount) {
                    char c = raw.charAt(end - 1);
                    if (c == ')' || c == ']' || c == '}') {
                        end--;
                        closeCount--;
                    } else {
                        break;
                    }
                }
                if (end == prev) break;
            }
            if (end <= 0) continue;
            String url = end == raw.length() ? raw : raw.substring(0, end);
            out.add(new Found(m.start(), m.start() + url.length(), url, websiteAddress(url)));
        }
        return out;
    }

    private static Uri websiteAddress(String url) {
        try {
            String full = url.regionMatches(true, 0, "www.", 0, 4) ? "https://" + url : url;
            Uri parsed = Uri.parse(full);
            String scheme = parsed.getScheme() == null ? "" : parsed.getScheme().toLowerCase(Locale.ROOT);
            String host = parsed.getHost();
            if (!scheme.equals("http") && !scheme.equals("https")) return null;
            if (host == null || !host.contains(".") || parsed.getUserInfo() != null) return null;
            // As URL does, the scheme and site are lower case however they were typed.
            return parsed.buildUpon().scheme(scheme).encodedAuthority(parsed.getEncodedAuthority().toLowerCase(Locale.ROOT)).build();
        } catch (RuntimeException e) {
            return null;
        }
    }

    static String label(Uri href) {
        return SharedTask.linkLabel(href);
    }

    /** Site and path without scheme, leading www., query, or fragment; appends ellipsis when query/fragment dropped. */
    static String displayLabel(Uri href) {
        if (href == null) return "";
        String host = href.getHost() == null ? "" : href.getHost().replaceFirst("(?i)^www\\.", "");
        String path = href.getPath() == null ? "" : href.getPath().replaceAll("/+$", "");
        String full = host + path;
        String query = href.getEncodedQuery();
        String fragment = href.getEncodedFragment();
        boolean more = (query != null && !query.isEmpty()) || (fragment != null && !fragment.isEmpty());
        return more ? full + "…" : full;
    }

    /** Just the website's main host without a leading www., for compact link pills. */
    static String domain(Uri href) {
        if (href == null) return "";
        String host = href.getHost();
        if (host == null || host.isEmpty()) return label(href);
        String lower = host.toLowerCase(Locale.ROOT);
        return lower.startsWith("www.") ? lower.substring(4) : lower;
    }

    /** Compact domain-only link pill shared by list-view cards and full-screen task/note views. */
    static View createPill(
            Context ctx, Uri href, ThemePalette palette, UiStyle.Fonts fonts, int ink, int minHeightDp) {
        String text = domain(href);
        android.widget.LinearLayout pill = new android.widget.LinearLayout(ctx);
        pill.setOrientation(android.widget.LinearLayout.HORIZONTAL);
        pill.setGravity(android.view.Gravity.CENTER_VERTICAL);
        pill.setMinimumHeight(UiStyle.dp(ctx, minHeightDp));
        int padH = UiStyle.dp(ctx, 8);
        pill.setPadding(padH, 0, padH, 0);
        float r = UiStyle.dp(ctx, palette.surfaceStyle.radiusChipDp);
        android.graphics.drawable.GradientDrawable base = UiStyle.surfaceBox(palette.selection, 0, 0, 0, r);
        android.graphics.drawable.LayerDrawable pressed = new android.graphics.drawable.LayerDrawable(
                new android.graphics.drawable.Drawable[]{
                        UiStyle.surfaceBox(palette.selection, 0, 0, 0, r),
                        UiStyle.surfaceBox(palette.hoverHighlight, 0, 0, 0, r)
                });
        android.graphics.drawable.StateListDrawable bg = new android.graphics.drawable.StateListDrawable();
        bg.setExitFadeDuration(120);
        bg.addState(new int[]{android.R.attr.state_pressed}, pressed);
        bg.addState(new int[0], base);
        pill.setBackground(bg);
        pill.setContentDescription(text);
        pill.setOnClickListener(v -> open(ctx, href));

        int iconSize = UiStyle.dp(ctx, 13);
        NoticasIcons.IconView ic = new NoticasIcons.IconView(ctx, "link", 13f, ink);
        android.widget.LinearLayout.LayoutParams ilp =
                new android.widget.LinearLayout.LayoutParams(iconSize, iconSize);
        ilp.rightMargin = UiStyle.dp(ctx, 6);
        pill.addView(ic, ilp);

        TextView tv = new TextView(ctx);
        UiStyle.applyExactText(tv);
        tv.setText(text);
        tv.setTypeface(fonts.regular);
        tv.setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 12);
        tv.setTextColor(ink);
        tv.setSingleLine(true);
        tv.setEllipsize(android.text.TextUtils.TruncateAt.END);
        pill.addView(tv, new android.widget.LinearLayout.LayoutParams(
                android.view.ViewGroup.LayoutParams.WRAP_CONTENT,
                android.view.ViewGroup.LayoutParams.WRAP_CONTENT));
        return pill;
    }

    /** Each address in the texts once, for an item's page (linkButtonsHTML). */
    static List<Found> distinct(CharSequence... texts) {
        Set<String> seen = new LinkedHashSet<>();
        List<Found> out = new ArrayList<>();
        for (CharSequence text : texts) {
            for (Found f : find(text)) {
                if (f.href != null && seen.add(f.href.toString())) out.add(f);
            }
        }
        return out;
    }

    /** Opens the page in the browser, as main's app did for a link tapped in the board. */
    static void open(Context ctx, Uri href) {
        try {
            ctx.startActivity(new Intent(Intent.ACTION_VIEW, href).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (RuntimeException ignored) {}
    }

    private static final class LinkSpan extends ClickableSpan {
        final Uri href;

        LinkSpan(Uri href) {
            this.href = href;
        }

        @Override
        public void onClick(View widget) {
            open(widget.getContext(), href);
        }

        // .task :is(h3,p) a: the link reads as the text around it.
        @Override
        public void updateDrawState(TextPaint ds) {}
    }

    /**
     * Replaces each explicit website address with a single-line truncating span as plain, non-clickable text, for
     * list-view cards where tapping the card opens the item and dedicated link pills open each address.
     */
    static CharSequence plainLinkify(CharSequence text) {
        return plainLinkify(text, 0);
    }

    static CharSequence plainLinkify(CharSequence text, int maxWidthPx) {
        List<Found> found = find(text);
        boolean any = false;
        for (Found f : found) any |= f.href != null;
        if (!any) return text;
        SpannableStringBuilder out = new SpannableStringBuilder();
        int cursor = 0;
        for (Found f : found) {
            out.append(text.subSequence(cursor, f.start));
            if (f.href == null) {
                out.append(f.written);
            } else {
                String display = displayLabel(f.href);
                int at = out.length();
                out.append(display);
                out.setSpan(new SingleLineUrlSpan(display, maxWidthPx), at, out.length(),
                        Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            }
            cursor = f.end;
        }
        out.append(text.subSequence(cursor, text.length()));
        return out;
    }

    /** Draws a website address on a single line, truncating with an ellipsis at maxWidthPx so it never wraps. */
    static final class SingleLineUrlSpan extends ReplacementSpan {
        private final String display;
        private final int maxWidthPx;

        SingleLineUrlSpan(String display, int maxWidthPx) {
            this.display = display;
            this.maxWidthPx = maxWidthPx;
        }

        private CharSequence fit(Paint paint) {
            if (maxWidthPx <= 0 || paint.measureText(display) <= maxWidthPx) return display;
            TextPaint tp = paint instanceof TextPaint ? (TextPaint) paint : new TextPaint(paint);
            return TextUtils.ellipsize(display, tp, maxWidthPx, TextUtils.TruncateAt.END);
        }

        @Override
        public int getSize(Paint paint, CharSequence text, int start, int end, Paint.FontMetricsInt fm) {
            if (fm != null) {
                Paint.FontMetricsInt pfm = paint.getFontMetricsInt();
                fm.ascent = pfm.ascent;
                fm.descent = pfm.descent;
                fm.top = pfm.top;
                fm.bottom = pfm.bottom;
            }
            CharSequence fitted = fit(paint);
            return (int) Math.ceil(paint.measureText(fitted, 0, fitted.length()));
        }

        @Override
        public void draw(
                Canvas canvas, CharSequence text, int start, int end,
                float x, int top, int y, int bottom, Paint paint) {
            CharSequence fitted = fit(paint);
            canvas.drawText(fitted, 0, fitted.length(), x, y, paint);
        }
    }

    /** TextView that keeps every inline URL address truncated to a single line at the view's available width. */
    static final class PlainTextView extends TextView {
        private CharSequence rawText;
        private boolean hasLinks;
        private int appliedWidth = -1;

        PlainTextView(Context ctx) {
            super(ctx);
        }

        void setPlainText(CharSequence raw) {
            rawText = raw;
            List<Found> found = find(raw);
            hasLinks = false;
            for (Found f : found) {
                if (f.href != null) {
                    hasLinks = true;
                    break;
                }
            }
            if (!hasLinks) {
                appliedWidth = -1;
                setText(raw);
                return;
            }
            int avail = getWidth() - getTotalPaddingLeft() - getTotalPaddingRight();
            appliedWidth = avail > 0 ? avail : -1;
            setText(plainLinkify(raw, Math.max(0, avail)));
        }

        @Override
        protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
            if (hasLinks && rawText != null && MeasureSpec.getMode(widthMeasureSpec) != MeasureSpec.UNSPECIFIED) {
                int avail = MeasureSpec.getSize(widthMeasureSpec) - getTotalPaddingLeft() - getTotalPaddingRight();
                if (avail > 0 && avail != appliedWidth) {
                    appliedWidth = avail;
                    setText(plainLinkify(rawText, avail));
                }
            }
            super.onMeasure(widthMeasureSpec, heightMeasureSpec);
        }

        @Override
        protected void onSizeChanged(int w, int h, int oldw, int oldh) {
            super.onSizeChanged(w, h, oldw, oldh);
            if (hasLinks && rawText != null && w != oldw) {
                int avail = w - getTotalPaddingLeft() - getTotalPaddingRight();
                if (avail > 0 && avail != appliedWidth) {
                    appliedWidth = avail;
                    setText(plainLinkify(rawText, avail));
                }
            }
        }
    }

    /**
     * The text with each address as a link icon and its label (linkify). The icon is 1em, sits .15em below the
     * baseline's line box and keeps .3em before the label; it takes the text's colour.
     */
    static CharSequence linkify(Context ctx, CharSequence text, float textSizePx, int color) {
        List<Found> found = find(text);
        boolean any = false;
        for (Found f : found) any |= f.href != null;
        if (!any) return text;
        SpannableStringBuilder out = new SpannableStringBuilder();
        int cursor = 0;
        for (Found f : found) {
            out.append(text.subSequence(cursor, f.start));
            if (f.href == null) {
                out.append(f.written);
            } else {
                int at = out.length();
                out.append('￼').append(label(f.href));
                out.setSpan(new ImageSpan(new IconDrawable(ctx, textSizePx, color), ImageSpan.ALIGN_BASELINE),
                        at, at + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
                out.setSpan(new LinkSpan(f.href), at, out.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            }
            cursor = f.end;
        }
        out.append(text.subSequence(cursor, text.length()));
        return out;
    }

    /**
     * A tap on one of the text's links opens it; any other touch goes on to the row as before, so the row still
     * opens, is held to drag, and so on.
     */
    static void attachTaps(TextView view) {
        final LinkSpan[] pressed = new LinkSpan[1];
        view.setOnTouchListener((v, e) -> {
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    pressed[0] = spanAt(view, e);
                    return pressed[0] != null;
                case MotionEvent.ACTION_MOVE:
                    if (pressed[0] != null && spanAt(view, e) != pressed[0]) pressed[0] = null;
                    return pressed[0] != null;
                case MotionEvent.ACTION_UP:
                    if (pressed[0] != null && spanAt(view, e) == pressed[0]) {
                        LinkSpan span = pressed[0];
                        pressed[0] = null;
                        span.onClick(view);
                        return true;
                    }
                    pressed[0] = null;
                    return false;
                default:
                    pressed[0] = null;
                    return false;
            }
        });
    }

    private static LinkSpan spanAt(TextView view, MotionEvent e) {
        if (!(view.getText() instanceof Spanned)) return null;
        Layout layout = view.getLayout();
        if (layout == null) return null;
        int x = (int) e.getX() - view.getTotalPaddingLeft() + view.getScrollX();
        int y = (int) e.getY() - view.getTotalPaddingTop() + view.getScrollY();
        if (y < 0 || y > layout.getHeight()) return null;
        int line = layout.getLineForVertical(y);
        if (x < layout.getLineLeft(line) || x > layout.getLineRight(line)) return null;
        int offset = layout.getOffsetForHorizontal(line, x);
        LinkSpan[] spans = ((Spanned) view.getText()).getSpans(offset, offset, LinkSpan.class);
        return spans.length > 0 ? spans[0] : null;
    }

    /** The link icon, drawn directly via cached SVG Path without instantiating a View. */
    private static final class IconDrawable extends Drawable {
        private final float textSizePx;
        private final int drop;
        private final android.graphics.Paint paint = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
        private final android.graphics.Path drawPath = new android.graphics.Path();
        private final android.graphics.Matrix matrix = new android.graphics.Matrix();

        IconDrawable(Context ctx, float textSizePx, int color) {
            this.textSizePx = textSizePx;
            int size = Math.round(textSizePx);
            drop = Math.round(textSizePx * .15f);
            paint.setColor(color);
            setBounds(0, 0, size + Math.round(textSizePx * .3f), size);
        }

        @Override
        public void draw(Canvas canvas) {
            NoticasIcons.drawIcon(
                    canvas,
                    "link",
                    getBounds().left,
                    getBounds().top + drop,
                    textSizePx,
                    2f,
                    paint,
                    drawPath,
                    matrix);
        }

        @Override public void setAlpha(int alpha) { paint.setAlpha(alpha); }
        @Override public void setColorFilter(ColorFilter cf) { paint.setColorFilter(cf); }
        @Override public int getOpacity() { return PixelFormat.TRANSLUCENT; }
    }
}
