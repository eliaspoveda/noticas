package com.grupico.noticas;

import android.app.Dialog;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.drawable.ColorDrawable;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.GridLayout;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.YearMonth;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.function.Consumer;

/**
 * 3-view in-place Omarchy Reminder Picker matching `packages/board/src/reminder-picker.js`:
 * 1. Date View: 7-column sharp-square calendar grid (Mon/Sun week start) + Time row + Repeat row.
 * 2. Time View: 44sp [HH]:[MM] readout + touch-draggable circular Analog Clock Dial + keyboard toggle.
 * 3. Repeat View: interval, unit, 7 weekday toggles, Starts, and Ends (Never / On / After N occurrences).
 */
final class ReminderPickerDialog {
    private static final DateTimeFormatter MONTH_FMT = DateTimeFormatter.ofPattern("MMMM yyyy", Locale.getDefault());

    private ReminderPickerDialog() {}

    // Earliest selectable minute of the chosen day: 0 for future days, 1440 for past days, next minute for today.
    static int minMinute(LocalDate selectedDate, LocalDateTime now) {
        LocalDate today = now.toLocalDate();
        if (selectedDate.isAfter(today)) return 0;
        if (selectedDate.isBefore(today)) return 1440;
        return now.getHour() * 60 + now.getMinute() + 1;
    }

    static int nextDialSlot(int minMinute) {
        return ((minMinute + 4) / 5) * 5;
    }

    static boolean isPastDialHour(int hour24, int minMinute) {
        return hour24 * 60 + 55 < minMinute;
    }

    static boolean isPastMinute(int hour24, int minute, int minMinute) {
        return hour24 * 60 + minute < minMinute;
    }

    static boolean isPastMeridiem(boolean am, boolean typing, int minMinute) {
        return minMinute >= 1440 || (am && 11 * 60 + (typing ? 59 : 55) < minMinute);
    }

    static String pastTimeError(LocalDate date, String time, String view, boolean is24Hour, LocalDate today) {
        if (date.isBefore(today)) {
            return "time".equals(view)
                    ? "This date is in the past. Cancel and choose a future date."
                    : "That date is in the past. Choose today or a future date.";
        }
        if (date.equals(today)) {
            if (time == null || time.isEmpty()) {
                String defaultLabel = formatClockTime("09:00", is24Hour);
                return "repeat".equals(view)
                        ? "Today\u2019s default time (" + defaultLabel + ") has passed. Start tomorrow or set a later time."
                        : "Today\u2019s default time (" + defaultLabel + ") has passed. Set a later time or pick another day.";
            }
            if ("time".equals(view)) return "That time has passed today. Choose a later time or change the date.";
            if ("repeat".equals(view)) return "That time has passed today. Choose a later time or a future start date.";
            return "That time has passed today. Choose a later time or pick another day.";
        }
        return "Choose a later time or a future date.";
    }

    static void show(
            Context ctx, JSONObject initialReminder, boolean isSharedList,
            boolean weekStartsMonday, boolean is24Hour, boolean haptics,
            ThemePalette palette, UiStyle.Fonts fonts,
            Consumer<JSONObject> onResult) {
        String hint = null;
        if (android.os.Build.VERSION.SDK_INT >= 33
                && ctx.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            hint = "Notifications are off for Noticas. Turn them on in system settings to get alerts.";
        }
        show(ctx, initialReminder, isSharedList, weekStartsMonday, is24Hour, haptics, palette, fonts, hint, onResult);
    }

    static void show(
            Context ctx, JSONObject initialReminder, boolean isSharedList,
            boolean weekStartsMonday, boolean is24Hour, boolean haptics,
            ThemePalette palette, UiStyle.Fonts fonts, String hint,
            Consumer<JSONObject> onResult) {
        LocalDate initialToday = LocalDate.now();
        java.util.function.BiPredicate<LocalDate, String> isPastReminder = (date, time) -> {
            LocalTime t = LocalTime.of(9, 0);
            if (time != null && !time.isEmpty()) {
                try { t = LocalTime.parse(time); } catch (RuntimeException ignored) {}
            }
            return !LocalDateTime.of(date, t).isAfter(LocalDateTime.now());
        };
        LocalDate initialDate = initialToday;
        String initialTime = "";
        JSONObject initialRepeat = null;
        if (initialReminder != null) {
            try { initialDate = LocalDate.parse(initialReminder.optString("date", "")); }
            catch (RuntimeException ignored) {}
            initialTime = initialReminder.optString("time", "");
            JSONObject rawRepeat = initialReminder.optJSONObject("repeat");
            if (rawRepeat != null) {
                try { initialRepeat = new JSONObject(rawRepeat.toString()); } catch (JSONException ignored) {}
            }
        }

        final LocalDate[] selectedDate = {initialDate};
        final YearMonth[] shownMonth = {YearMonth.from(initialDate.isBefore(initialToday) ? initialToday : initialDate)};
        final String[] selectedTime = {initialTime};
        final JSONObject[] selectedRepeat = {initialRepeat};
        final boolean hasInitial = initialReminder != null;
        final LocalDate initialDateSnapshot = initialDate;
        final String initialTimeSnapshot = initialTime;
        final String initialRepeatSnapshot = initialRepeat != null ? initialRepeat.toString() : "";
        java.util.function.BooleanSupplier draftChanged = () ->
                !selectedDate[0].equals(initialDateSnapshot)
                || !selectedTime[0].equals(initialTimeSnapshot)
                || !(selectedRepeat[0] != null ? selectedRepeat[0].toString() : "").equals(initialRepeatSnapshot);

        // Back on the time or repeat view returns to the date view, as Cancel there does (reminder-picker.js).
        // Tapping outside saves any changes (matching reminder-picker.js dismissOnBackdrop).
        final boolean[] onDateView = {true};
        final boolean[] viewDirty = {false};
        final java.util.function.BooleanSupplier[] applyView = {null};
        final Runnable[] backToDate = new Runnable[1];
        final Runnable[] dismissOnOutside = new Runnable[1];
        final TextView[] dateErrorRef = {null};
        Dialog dialog = new Dialog(ctx, android.R.style.Theme_DeviceDefault_Dialog_NoActionBar) {
            @Override
            public boolean onTouchEvent(MotionEvent ev) {
                if (ev.getAction() == MotionEvent.ACTION_OUTSIDE
                        || (ev.getAction() == MotionEvent.ACTION_UP && isOutside(ev))) {
                    if (dismissOnOutside[0] != null) dismissOnOutside[0].run();
                    return true;
                }
                return super.onTouchEvent(ev);
            }

            private boolean isOutside(MotionEvent ev) {
                View decor = getWindow() != null ? getWindow().getDecorView() : null;
                if (decor == null) return false;
                int slop = android.view.ViewConfiguration.get(ctx).getScaledWindowTouchSlop();
                float x = ev.getX(), y = ev.getY();
                return x < -slop || y < -slop || x > decor.getWidth() + slop || y > decor.getHeight() + slop;
            }

            @Override
            public void onBackPressed() {
                if (!onDateView[0] && backToDate[0] != null) backToDate[0].run();
                else super.onBackPressed();
            }
        };
        dialog.setCanceledOnTouchOutside(false);
        FrameLayout stage = new FrameLayout(ctx);
        UiStyle.stylePanel(ctx, stage, palette, false);
        int padH = UiStyle.dp(ctx, 16);
        stage.setPadding(padH, UiStyle.dp(ctx, 20), padH, UiStyle.dp(ctx, 16));

        final Runnable[] showDateView = new Runnable[1];
        final Runnable[] showTimeView = new Runnable[1];
        final Runnable[] showRepeatView = new Runnable[1];

        Runnable commitAndClose = () -> {
            if (hasInitial && !draftChanged.getAsBoolean()) {
                dialog.dismiss();
                return;
            }
            try {
                JSONObject out = new JSONObject().put("date", selectedDate[0].toString());
                if (!selectedTime[0].isEmpty()) out.put("time", selectedTime[0]);
                if (!isSharedList && selectedRepeat[0] != null) out.put("repeat", selectedRepeat[0]);
                dialog.dismiss();
                onResult.accept(out);
            } catch (JSONException ignored) {}
        };

        showDateView[0] = () -> {
            onDateView[0] = true;
            viewDirty[0] = false;
            applyView[0] = null;
            stage.removeAllViews();
            LinearLayout root = new LinearLayout(ctx);
            root.setOrientation(LinearLayout.VERTICAL);

            // Month header
            LinearLayout monthHdr = new LinearLayout(ctx);
            monthHdr.setOrientation(LinearLayout.HORIZONTAL);
            monthHdr.setGravity(Gravity.CENTER_VERTICAL);
            monthHdr.setPadding(UiStyle.dp(ctx, 8), 0, 0, UiStyle.dp(ctx, 8));

            TextView monthTitle = new TextView(ctx);
            monthTitle.setText(shownMonth[0].atDay(1).format(MONTH_FMT));
            monthTitle.setTypeface(fonts.medium);
            monthTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            monthTitle.setTextColor(palette.foreground);
            monthHdr.addView(monthTitle, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

            LocalDate today = LocalDate.now();
            YearMonth currentMonth = YearMonth.from(today);
            if (shownMonth[0].isBefore(currentMonth)) shownMonth[0] = currentMonth;
            boolean canPrevMonth = shownMonth[0].isAfter(currentMonth);

            NoticasIcons.IconView prevM = new NoticasIcons.IconView(ctx, "chevron-left", 20f, canPrevMonth ? palette.muted : palette.subtle);
            prevM.setContentDescription("Previous month");
            prevM.setEnabled(canPrevMonth);
            prevM.setAlpha(canPrevMonth ? 1f : 0.4f);
            if (canPrevMonth) {
                prevM.setBackground(UiStyle.pressedToolbarSquare(ctx, palette));
                prevM.setOnClickListener(v -> {
                    shownMonth[0] = shownMonth[0].minusMonths(1);
                    showDateView[0].run();
                });
            }
            monthHdr.addView(prevM, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 40), UiStyle.dp(ctx, 40)));

            NoticasIcons.IconView nextM = new NoticasIcons.IconView(ctx, "chevron-right", 20f, palette.muted);
            nextM.setContentDescription("Next month");
            nextM.setBackground(UiStyle.pressedToolbarSquare(ctx, palette));
            nextM.setOnClickListener(v -> {
                shownMonth[0] = shownMonth[0].plusMonths(1);
                showDateView[0].run();
            });
            LinearLayout.LayoutParams nmlp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 40), UiStyle.dp(ctx, 40));
            nmlp.leftMargin = UiStyle.dp(ctx, 4);
            monthHdr.addView(nextM, nmlp);
            root.addView(monthHdr);

            // 7-column calendar grid (swipe left/right to change month)
            final int swipeSlop = android.view.ViewConfiguration.get(ctx).getScaledTouchSlop();
            final int swipeMin = UiStyle.dp(ctx, 40);
            GridLayout grid = new GridLayout(ctx) {
                private float downX, downY;
                private boolean swiping;

                @Override
                public boolean onInterceptTouchEvent(MotionEvent ev) {
                    switch (ev.getActionMasked()) {
                        case MotionEvent.ACTION_DOWN:
                            downX = ev.getX();
                            downY = ev.getY();
                            swiping = false;
                            break;
                        case MotionEvent.ACTION_MOVE: {
                            float dx = ev.getX() - downX;
                            float dy = ev.getY() - downY;
                            if (Math.abs(dx) > swipeSlop && Math.abs(dx) > Math.abs(dy) * 1.2f) {
                                swiping = true;
                                return true;
                            }
                            break;
                        }
                        case MotionEvent.ACTION_UP:
                        case MotionEvent.ACTION_CANCEL:
                            swiping = false;
                            break;
                    }
                    return false;
                }

                @Override
                public boolean onTouchEvent(MotionEvent ev) {
                    switch (ev.getActionMasked()) {
                        case MotionEvent.ACTION_DOWN:
                            downX = ev.getX();
                            downY = ev.getY();
                            swiping = false;
                            return true;
                        case MotionEvent.ACTION_MOVE: {
                            float dx = ev.getX() - downX;
                            float dy = ev.getY() - downY;
                            if (Math.abs(dx) > swipeSlop && Math.abs(dx) > Math.abs(dy) * 1.2f) {
                                swiping = true;
                            }
                            return true;
                        }
                        case MotionEvent.ACTION_UP:
                            if (swiping) {
                                float dx = ev.getX() - downX;
                                float dy = ev.getY() - downY;
                                swiping = false;
                                if (Math.abs(dx) >= swipeMin && Math.abs(dx) > Math.abs(dy) * 1.2f) {
                                    boolean rtl = getLayoutDirection() == LAYOUT_DIRECTION_RTL;
                                    int step = (dx < 0 ? 1 : -1) * (rtl ? -1 : 1);
                                    if (step > 0) {
                                        if (haptics) performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                                        shownMonth[0] = shownMonth[0].plusMonths(1);
                                        showDateView[0].run();
                                    } else if (shownMonth[0].isAfter(currentMonth)) {
                                        if (haptics) performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                                        shownMonth[0] = shownMonth[0].minusMonths(1);
                                        showDateView[0].run();
                                    }
                                }
                                return true;
                            }
                            break;
                        case MotionEvent.ACTION_CANCEL:
                            swiping = false;
                            return true;
                    }
                    return super.onTouchEvent(ev);
                }
            };
            grid.setColumnCount(7);
            int[] dayOrder = weekStartsMonday
                    ? new int[]{1, 2, 3, 4, 5, 6, 7}
                    : new int[]{7, 1, 2, 3, 4, 5, 6};
            for (int dowVal : dayOrder) {
                String dl = java.time.DayOfWeek.of(dowVal).getDisplayName(
                        java.time.format.TextStyle.NARROW, Locale.getDefault());
                TextView dh = new TextView(ctx);
                dh.setText(dl);
                dh.setTypeface(fonts.medium);
                dh.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                dh.setTextColor(palette.foreground);
                dh.setGravity(Gravity.CENTER);
                GridLayout.LayoutParams glp = new GridLayout.LayoutParams();
                glp.width = 0;
                glp.height = UiStyle.dp(ctx, 36);
                glp.columnSpec = GridLayout.spec(GridLayout.UNDEFINED, 1f);
                grid.addView(dh, glp);
            }

            LocalDate firstOfMonth = shownMonth[0].atDay(1);
            int dow = firstOfMonth.getDayOfWeek().getValue(); // 1=Mon..7=Sun
            int lead = weekStartsMonday ? (dow - 1) : (dow % 7);
            LocalDate cursor = firstOfMonth.minusDays(lead);
            int totalCells = lead + shownMonth[0].lengthOfMonth();
            int rows = totalCells > 35 ? 6 : 5;

            int dialogMaxW = Math.min(ctx.getResources().getDisplayMetrics().widthPixels - UiStyle.dp(ctx, 24), UiStyle.dp(ctx, 360));
            int cellSize = Math.min(UiStyle.dp(ctx, 38), Math.max(UiStyle.dp(ctx, 28), (dialogMaxW - UiStyle.dp(ctx, 32)) / 7 - UiStyle.dp(ctx, 4)));
            for (int c = 0; c < rows * 7; c++) {
                final LocalDate cellDate = cursor;
                boolean inMonth = YearMonth.from(cellDate).equals(shownMonth[0]);
                boolean isPast = cellDate.isBefore(today);
                boolean isSel = cellDate.equals(selectedDate[0]);
                boolean isToday = cellDate.equals(today);

                TextView dayTv = new TextView(ctx);
                dayTv.setText(String.valueOf(cellDate.getDayOfMonth()));
                dayTv.setTypeface(isToday || isSel ? fonts.bold : fonts.regular);
                dayTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                dayTv.setGravity(Gravity.CENTER);
                if (isToday && !isSel) {
                    dayTv.setPaintFlags(dayTv.getPaintFlags() | Paint.UNDERLINE_TEXT_FLAG);
                }
                if (isSel) {
                    dayTv.setBackground(UiStyle.controlBox(ctx, palette, palette.primaryFill, 0, 0f));
                    dayTv.setTextColor(palette.primaryInk);
                } else if (isPast) {
                    dayTv.setTextColor(palette.subtle);
                    dayTv.setAlpha(0.45f);
                } else {
                    dayTv.setBackground(UiStyle.pressedControl(ctx, palette));
                    dayTv.setTextColor(inMonth ? palette.foreground : palette.subtle);
                }
                if (!isPast) {
                    dayTv.setOnClickListener(v -> {
                        if (haptics) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                        selectedDate[0] = cellDate;
                        shownMonth[0] = YearMonth.from(cellDate);
                        if (selectedRepeat[0] != null) {
                            try {
                                selectedRepeat[0].put("start", cellDate.toString());
                                if ("week".equals(selectedRepeat[0].optString("unit"))) {
                                    org.json.JSONArray wds = selectedRepeat[0].optJSONArray("weekdays");
                                    if (wds != null && wds.length() == 1) {
                                        selectedRepeat[0].put("weekdays",
                                                new org.json.JSONArray().put(cellDate.getDayOfWeek().getValue() % 7));
                                    } else if (wds != null && wds.length() > 1) {
                                        java.util.Set<Integer> allowed = new java.util.HashSet<>();
                                        for (int wi = 0; wi < wds.length(); wi++) allowed.add(wds.optInt(wi));
                                        if (!allowed.contains(cellDate.getDayOfWeek().getValue() % 7)) {
                                            for (int step = 1; step < 7; step++) {
                                                LocalDate candidate = cellDate.plusDays(step);
                                                if (allowed.contains(candidate.getDayOfWeek().getValue() % 7)) {
                                                    selectedDate[0] = candidate;
                                                    shownMonth[0] = YearMonth.from(candidate);
                                                    break;
                                                }
                                            }
                                        }
                                    }
                                }
                            } catch (JSONException ignored) {}
                        }
                        showDateView[0].run();
                    });
                } else {
                    dayTv.setEnabled(false);
                }

                GridLayout.LayoutParams glp = new GridLayout.LayoutParams();
                glp.width = cellSize;
                glp.height = cellSize;
                glp.columnSpec = GridLayout.spec(GridLayout.UNDEFINED, 1f);
                glp.setGravity(Gravity.CENTER);
                glp.setMargins(UiStyle.dp(ctx, 2), UiStyle.dp(ctx, 2), UiStyle.dp(ctx, 2), UiStyle.dp(ctx, 2));
                grid.addView(dayTv, glp);
                cursor = cursor.plusDays(1);
            }
            root.addView(grid, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

            // Time row
            String timeLabel = selectedTime[0].isEmpty() ? "Set time" : formatClockTime(selectedTime[0], is24Hour);
            root.addView(pickerRow(ctx, palette, fonts, "clock", timeLabel, !selectedTime[0].isEmpty(),
                    () -> showTimeView[0].run(),
                    () -> {
                        selectedTime[0] = "";
                        showDateView[0].run();
                    }));

            // Repeat row (hidden on shared lists)
            if (!isSharedList) {
                String repLabel = selectedRepeat[0] == null ? "Repeat" : ReminderFormatter.describeRepeat(selectedRepeat[0]);
                root.addView(pickerRow(ctx, palette, fonts, "repeat", repLabel, selectedRepeat[0] != null,
                        () -> showRepeatView[0].run(),
                        () -> {
                            selectedRepeat[0] = null;
                            showDateView[0].run();
                        }));
            }

            // Optional permission hint (matching web reminder-picker.js)
            if (hint != null && !hint.isEmpty()) {
                TextView hintTv = new TextView(ctx);
                hintTv.setText(hint);
                hintTv.setTypeface(fonts.regular);
                hintTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                hintTv.setLineSpacing(0, 1.3f);
                hintTv.setTextColor(palette.muted);
                LinearLayout.LayoutParams hlp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                hlp.topMargin = UiStyle.dp(ctx, 12);
                root.addView(hintTv, hlp);
            }

            TextView dateError = new TextView(ctx);
            dateErrorRef[0] = dateError;
            dateError.setTypeface(fonts.regular);
            dateError.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            dateError.setTextColor(palette.danger);
            dateError.setVisibility(View.GONE);
            LinearLayout.LayoutParams delp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            delp.setMargins(UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 8), 0);
            root.addView(dateError, delp);

            // Footer
            LinearLayout footer = new LinearLayout(ctx);
            footer.setOrientation(LinearLayout.HORIZONTAL);
            footer.setGravity(Gravity.CENTER_VERTICAL);
            LinearLayout.LayoutParams flp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            flp.topMargin = UiStyle.dp(ctx, 20);

            if (hasInitial) {
                Button removeBtn = new Button(ctx);
                removeBtn.setText("Remove");
                UiStyle.styleTextButton(removeBtn, ctx, palette, palette.danger, fonts);
                removeBtn.setOnClickListener(v -> {
                    dialog.dismiss();
                    onResult.accept(null);
                });
                footer.addView(removeBtn);
            }
            View spacer = new View(ctx);
            footer.addView(spacer, new LinearLayout.LayoutParams(0, 1, 1f));

            Button cancelBtn = new Button(ctx);
            cancelBtn.setText("Cancel");
            UiStyle.styleTextButton(cancelBtn, ctx, palette, palette.accentText, fonts);
            cancelBtn.setOnClickListener(v -> dialog.dismiss());
            footer.addView(cancelBtn);

            Button doneBtn = new Button(ctx);
            doneBtn.setText("Done");
            UiStyle.stylePrimaryButton(doneBtn, ctx, palette, fonts);
            doneBtn.setMinWidth(UiStyle.dp(ctx, 88));
            doneBtn.setOnClickListener(v -> {
                if (isPastReminder.test(selectedDate[0], selectedTime[0])) {
                    dateError.setText(pastTimeError(selectedDate[0], selectedTime[0], "date", is24Hour, LocalDate.now()));
                    dateError.setVisibility(View.VISIBLE);
                    return;
                }
                String until = selectedRepeat[0] != null ? selectedRepeat[0].optString("until", "") : "";
                if (!until.isEmpty() && selectedDate[0].toString().compareTo(until) > 0) {
                    dateError.setText("End date must be on or after the reminder date.");
                    dateError.setVisibility(View.VISIBLE);
                    return;
                }
                commitAndClose.run();
            });
            LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            dlp.leftMargin = UiStyle.dp(ctx, 8);
            footer.addView(doneBtn, dlp);

            root.addView(footer, flp);
            stage.addView(root);
        };

        showTimeView[0] = () -> {
            onDateView[0] = false;
            viewDirty[0] = false;
            stage.removeAllViews();
            int initH = 9, initM = 0;
            if (!selectedTime[0].isEmpty()) {
                try {
                    LocalTime lt = LocalTime.parse(selectedTime[0]);
                    initH = lt.getHour();
                    initM = lt.getMinute();
                } catch (RuntimeException ignored) {}
            } else if (selectedDate[0].equals(LocalDate.now())) {
                LocalTime nowTime = LocalTime.now();
                if (nowTime.getHour() < 23) {
                    initH = nowTime.getHour() + 1;
                    initM = 0;
                } else {
                    initH = 23;
                    initM = Math.min(59, ((nowTime.getMinute() + 5) / 5) * 5);
                }
            }
            final int[] hour24 = {initH};
            final int[] minute = {initM};
            final boolean[] pickingMinute = {false};
            final boolean[] typingMode = {false};

            LinearLayout root = new LinearLayout(ctx);
            root.setOrientation(LinearLayout.VERTICAL);

            TextView heading = new TextView(ctx);
            heading.setText("Select time \u00b7 " + ReminderFormatter.formatDate(selectedDate[0], LocalDate.now()));
            heading.setTypeface(fonts.medium);
            heading.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            heading.setTextColor(palette.muted);
            heading.setPadding(0, 0, 0, UiStyle.dp(ctx, 16));
            root.addView(heading);

            FrameLayout contentSlot = new FrameLayout(ctx);
            root.addView(contentSlot, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

            TextView timeError = new TextView(ctx);
            timeError.setTypeface(fonts.regular);
            timeError.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            timeError.setTextColor(palette.danger);
            timeError.setPadding(UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 8), 0);
            timeError.setVisibility(View.GONE);
            root.addView(timeError, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

            final EditText[] typedH = new EditText[1];
            final EditText[] typedM = new EditText[1];
            final TextView[] errTv = {timeError};

            LinearLayout footer = new LinearLayout(ctx);
            footer.setOrientation(LinearLayout.HORIZONTAL);
            footer.setGravity(Gravity.CENTER_VERTICAL);
            LinearLayout.LayoutParams flp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            flp.topMargin = UiStyle.dp(ctx, 20);

            NoticasIcons.IconView modeToggle = new NoticasIcons.IconView(ctx, "keyboard", 20f, palette.muted);
            modeToggle.setContentDescription("Type the time");
            modeToggle.setBackground(UiStyle.pressedToolbarSquare(ctx, palette));
            footer.addView(modeToggle, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 40), UiStyle.dp(ctx, 40)));

            footer.addView(new View(ctx), new LinearLayout.LayoutParams(0, 1, 1f));

            Button cancelBtn = new Button(ctx);
            cancelBtn.setText("Cancel");
            UiStyle.styleTextButton(cancelBtn, ctx, palette, palette.accentText, fonts);
            cancelBtn.setOnClickListener(v -> showDateView[0].run());
            footer.addView(cancelBtn);

            Button okBtn = new Button(ctx);
            okBtn.setText("OK");
            UiStyle.stylePrimaryButton(okBtn, ctx, palette, fonts);
            okBtn.setMinWidth(UiStyle.dp(ctx, 88));
            LinearLayout.LayoutParams olp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            olp.leftMargin = UiStyle.dp(ctx, 8);
            footer.addView(okBtn, olp);
            root.addView(footer, flp);

            Runnable renderTimeBody = () -> {
                contentSlot.removeAllViews();
                LinearLayout body = new LinearLayout(ctx);
                body.setOrientation(LinearLayout.VERTICAL);
                body.setGravity(Gravity.CENTER_HORIZONTAL);

                if (typingMode[0]) {
                    modeToggle.setIcon("clock");
                    modeToggle.setContentDescription("Pick on clock");
                    LinearLayout row = new LinearLayout(ctx);
                    row.setOrientation(LinearLayout.HORIZONTAL);
                    row.setGravity(Gravity.CENTER);

                    int dispH = is24Hour ? hour24[0] : ((hour24[0] % 12 == 0) ? 12 : hour24[0] % 12);
                    typedH[0] = timeNumInput(ctx, palette, fonts, String.format(Locale.US, "%02d", dispH));
                    typedH[0].setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(2)});
                    typedM[0] = timeNumInput(ctx, palette, fonts, String.format(Locale.US, "%02d", minute[0]));
                    typedM[0].setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(2)});
                    typedH[0].addTextChangedListener(new android.text.TextWatcher() {
                        @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
                        @Override public void onTextChanged(CharSequence s, int start, int before, int count) {}
                        @Override public void afterTextChanged(android.text.Editable s) {
                            viewDirty[0] = true;
                            errTv[0].setVisibility(View.GONE);
                            if (s != null && s.length() == 2 && typedM[0] != null) {
                                typedM[0].requestFocus();
                                typedM[0].selectAll();
                            }
                        }
                    });
                    typedM[0].addTextChangedListener(new android.text.TextWatcher() {
                        @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
                        @Override public void onTextChanged(CharSequence s, int start, int before, int count) {}
                        @Override public void afterTextChanged(android.text.Editable s) {
                            viewDirty[0] = true;
                            errTv[0].setVisibility(View.GONE);
                        }
                    });

                    LinearLayout hCol = new LinearLayout(ctx);
                    hCol.setOrientation(LinearLayout.VERTICAL);
                    hCol.setGravity(Gravity.CENTER_HORIZONTAL);
                    hCol.addView(typedH[0], new LinearLayout.LayoutParams(UiStyle.dp(ctx, 88), UiStyle.dp(ctx, 72)));
                    TextView hLbl = new TextView(ctx);
                    hLbl.setText("Hour");
                    hLbl.setTypeface(fonts.regular);
                    hLbl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                    hLbl.setTextColor(palette.muted);
                    hLbl.setPadding(0, UiStyle.dp(ctx, 6), 0, 0);
                    hCol.addView(hLbl);
                    row.addView(hCol);

                    TextView colon = new TextView(ctx);
                    colon.setText(":");
                    colon.setTypeface(fonts.regular);
                    colon.setTextSize(TypedValue.COMPLEX_UNIT_SP, 44);
                    colon.setTextColor(palette.muted);
                    colon.setPadding(UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 18));
                    row.addView(colon);

                    LinearLayout mCol = new LinearLayout(ctx);
                    mCol.setOrientation(LinearLayout.VERTICAL);
                    mCol.setGravity(Gravity.CENTER_HORIZONTAL);
                    mCol.addView(typedM[0], new LinearLayout.LayoutParams(UiStyle.dp(ctx, 88), UiStyle.dp(ctx, 72)));
                    TextView mLbl = new TextView(ctx);
                    mLbl.setText("Minute");
                    mLbl.setTypeface(fonts.regular);
                    mLbl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                    mLbl.setTextColor(palette.muted);
                    mLbl.setPadding(0, UiStyle.dp(ctx, 6), 0, 0);
                    mCol.addView(mLbl);
                    row.addView(mCol);

                    if (!is24Hour) {
                        int min = minMinute(selectedDate[0], LocalDateTime.now());
                        boolean amDis = isPastMeridiem(true, true, min);
                        boolean pmDis = isPastMeridiem(false, true, min);
                        row.addView(meridiemStack(ctx, palette, fonts, hour24, amDis, pmDis, () -> {
                            viewDirty[0] = true;
                            errTv[0].setVisibility(View.GONE);
                        }));
                    }
                    body.addView(row);

                    typedH[0].post(() -> {
                        typedH[0].requestFocus();
                        typedH[0].selectAll();
                    });
                } else {
                    modeToggle.setIcon("keyboard");
                    modeToggle.setContentDescription("Type the time");
                    LinearLayout headRow = new LinearLayout(ctx);
                    headRow.setOrientation(LinearLayout.HORIZONTAL);
                    headRow.setGravity(Gravity.CENTER);

                    int dispH = is24Hour ? hour24[0] : ((hour24[0] % 12 == 0) ? 12 : hour24[0] % 12);
                    TextView hBox = readoutBox(ctx, palette, fonts, String.format(Locale.US, "%02d", dispH), !pickingMinute[0]);
                    TextView mBox = readoutBox(ctx, palette, fonts, String.format(Locale.US, "%02d", minute[0]), pickingMinute[0]);

                    TextView colon = new TextView(ctx);
                    colon.setText(":");
                    colon.setTypeface(fonts.regular);
                    colon.setTextSize(TypedValue.COMPLEX_UNIT_SP, 44);
                    colon.setTextColor(palette.muted);
                    colon.setPadding(UiStyle.dp(ctx, 6), 0, UiStyle.dp(ctx, 6), 0);

                    headRow.addView(hBox, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 88), UiStyle.dp(ctx, 72)));
                    headRow.addView(colon);
                    headRow.addView(mBox, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 88), UiStyle.dp(ctx, 72)));

                    AnalogClockDialView dial = new AnalogClockDialView(
                            ctx, palette, fonts, is24Hour, haptics, selectedDate[0],
                            hour24[0], minute[0], pickingMinute[0],
                            (newH, newM, switchToMin) -> {
                                viewDirty[0] = true;
                                errTv[0].setVisibility(View.GONE);
                                hour24[0] = newH;
                                minute[0] = newM;
                                int dh = is24Hour ? newH : ((newH % 12 == 0) ? 12 : newH % 12);
                                hBox.setText(String.format(Locale.US, "%02d", dh));
                                mBox.setText(String.format(Locale.US, "%02d", newM));
                                if (switchToMin && !pickingMinute[0]) {
                                    pickingMinute[0] = true;
                                    hBox.setBackground(UiStyle.controlBox(ctx, palette, palette.card, 0, 0f));
                                    hBox.setTextColor(palette.muted);
                                    mBox.setBackground(UiStyle.controlBox(ctx, palette, palette.accentTintStrong, 0, 0f));
                                    mBox.setTextColor(palette.foreground);
                                }
                            });

                    hBox.setOnClickListener(v -> {
                        pickingMinute[0] = false;
                        hBox.setBackground(UiStyle.controlBox(ctx, palette, palette.accentTintStrong, 0, 0f));
                        hBox.setTextColor(palette.foreground);
                        mBox.setBackground(UiStyle.controlBox(ctx, palette, palette.card, 0, 0f));
                        mBox.setTextColor(palette.muted);
                        dial.setPickingMinute(false);
                    });
                    mBox.setOnClickListener(v -> {
                        pickingMinute[0] = true;
                        hBox.setBackground(UiStyle.controlBox(ctx, palette, palette.card, 0, 0f));
                        hBox.setTextColor(palette.muted);
                        mBox.setBackground(UiStyle.controlBox(ctx, palette, palette.accentTintStrong, 0, 0f));
                        mBox.setTextColor(palette.foreground);
                        dial.setPickingMinute(true);
                    });

                    if (!is24Hour) {
                        int min = minMinute(selectedDate[0], LocalDateTime.now());
                        boolean amDis = isPastMeridiem(true, false, min);
                        boolean pmDis = isPastMeridiem(false, false, min);
                        headRow.addView(meridiemStack(ctx, palette, fonts, hour24, amDis, pmDis, () -> {
                            viewDirty[0] = true;
                            errTv[0].setVisibility(View.GONE);
                            int minNow = minMinute(selectedDate[0], LocalDateTime.now());
                            boolean isPm = hour24[0] >= 12;
                            if (isPastMinute(hour24[0], minute[0], minNow)) {
                                int snapped = nextDialSlot(minNow);
                                if (snapped < 1440 && isPm == (snapped >= 720)) {
                                    hour24[0] = snapped / 60;
                                    minute[0] = snapped % 60;
                                }
                            }
                            int dh = (hour24[0] % 12 == 0) ? 12 : hour24[0] % 12;
                            hBox.setText(String.format(Locale.US, "%02d", dh));
                            mBox.setText(String.format(Locale.US, "%02d", minute[0]));
                            dial.setTime(hour24[0], minute[0]);
                        }));
                    }
                    body.addView(headRow);

                    int dialPx = Math.min(UiStyle.dp(ctx, 288),
                            ctx.getResources().getDisplayMetrics().widthPixels - UiStyle.dp(ctx, 64));
                    LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(dialPx, dialPx);
                    dlp.topMargin = UiStyle.dp(ctx, 20);
                    body.addView(dial, dlp);
                }
                contentSlot.addView(body);
            };

            modeToggle.setOnClickListener(v -> {
                if (typingMode[0] && typedH[0] != null && typedM[0] != null) {
                    try {
                        int hVal = Integer.parseInt(typedH[0].getText().toString().trim());
                        int mVal = Integer.parseInt(typedM[0].getText().toString().trim());
                        boolean valid = is24Hour
                                ? (hVal >= 0 && hVal <= 23 && mVal >= 0 && mVal <= 59)
                                : (hVal >= 1 && hVal <= 12 && mVal >= 0 && mVal <= 59);
                        if (valid) {
                            if (!is24Hour) {
                                boolean isPm = hour24[0] >= 12;
                                hVal = (hVal % 12) + (isPm ? 12 : 0);
                            }
                            hour24[0] = hVal;
                            minute[0] = mVal;
                        }
                    } catch (NumberFormatException ignored) {}
                }
                typingMode[0] = !typingMode[0];
                errTv[0].setVisibility(View.GONE);
                renderTimeBody.run();
            });

            java.util.function.BooleanSupplier applyTime = () -> {
                if (typingMode[0] && typedH[0] != null && typedM[0] != null) {
                    try {
                        int hVal = Integer.parseInt(typedH[0].getText().toString().trim());
                        int mVal = Integer.parseInt(typedM[0].getText().toString().trim());
                        if (is24Hour && (hVal < 0 || hVal > 23 || mVal < 0 || mVal > 59)) {
                            errTv[0].setText("Enter an hour from 0 to 23 and minutes from 0 to 59.");
                            errTv[0].setVisibility(View.VISIBLE);
                            return false;
                        }
                        if (!is24Hour && (hVal < 1 || hVal > 12 || mVal < 0 || mVal > 59)) {
                            errTv[0].setText("Enter an hour from 1 to 12 and minutes from 0 to 59.");
                            errTv[0].setVisibility(View.VISIBLE);
                            return false;
                        }
                        if (!is24Hour) {
                            boolean isPm = hour24[0] >= 12;
                            hVal = (hVal % 12) + (isPm ? 12 : 0);
                        }
                        hour24[0] = hVal;
                        minute[0] = mVal;
                    } catch (NumberFormatException e) {
                        errTv[0].setText("Enter a valid hour and minute.");
                        errTv[0].setVisibility(View.VISIBLE);
                        return false;
                    }
                }
                String candidateTime = String.format(Locale.US, "%02d:%02d", hour24[0], minute[0]);
                if (!selectedDate[0].isAfter(LocalDate.now()) && isPastReminder.test(selectedDate[0], candidateTime)) {
                    errTv[0].setText(pastTimeError(selectedDate[0], candidateTime, "time", is24Hour, LocalDate.now()));
                    errTv[0].setVisibility(View.VISIBLE);
                    return false;
                }
                selectedTime[0] = candidateTime;
                return true;
            };
            applyView[0] = applyTime;
            okBtn.setOnClickListener(v -> {
                if (applyTime.getAsBoolean()) showDateView[0].run();
            });

            renderTimeBody.run();
            stage.addView(root);
        };

        showRepeatView[0] = () -> {
            onDateView[0] = false;
            viewDirty[0] = false;
            // reminder-picker.js showRepeatView: Repeats every [n][unit], weekdays for weeks, Starts, Ends.
            stage.removeAllViews();
            ScrollView scroll = new ScrollView(ctx);
            LinearLayout root = new LinearLayout(ctx);
            root.setOrientation(LinearLayout.VERTICAL);
            root.setPadding(UiStyle.dp(ctx, 6), 0, UiStyle.dp(ctx, 6), 0);
            scroll.addView(root);

            JSONObject rep0 = selectedRepeat[0];
            final String[] unit = {rep0 != null ? rep0.optString("unit", "day") : "day"};
            final Set<Integer> weekdays = new HashSet<>();
            JSONArray wd0 = rep0 != null ? rep0.optJSONArray("weekdays") : null;
            if (wd0 != null) for (int i = 0; i < wd0.length(); i++) weekdays.add(wd0.optInt(i));
            else weekdays.add(selectedDate[0].getDayOfWeek().getValue() % 7);
            final LocalDate[] start = {selectedDate[0]};
            final LocalDate[] until = {selectedDate[0].plusDays(30)};
            if (rep0 != null && !rep0.optString("until", "").isEmpty()) {
                try { until[0] = LocalDate.parse(rep0.optString("until")); } catch (RuntimeException ignored) {}
            }
            final String[] ends = {rep0 != null && !rep0.optString("until", "").isEmpty() ? "until"
                    : rep0 != null && rep0.optInt("count", 0) > 0 ? "count" : "never"};

            root.addView(repeatLabel(ctx, palette, fonts, "Repeats every", true));
            LinearLayout everyRow = new LinearLayout(ctx);
            everyRow.setOrientation(LinearLayout.HORIZONTAL);
            EditText everyInput = repeatField(ctx, palette, fonts);
            everyInput.setText(String.valueOf(rep0 != null ? Math.max(1, rep0.optInt("every", 1)) : 1));
            everyInput.setInputType(InputType.TYPE_CLASS_NUMBER);
            LinearLayout.LayoutParams elp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 96), UiStyle.dp(ctx, 48));
            elp.rightMargin = UiStyle.dp(ctx, 8);
            everyRow.addView(everyInput, elp);
            TextView unitField = repeatSelect(ctx, palette, fonts);
            everyRow.addView(unitField, new LinearLayout.LayoutParams(0, UiStyle.dp(ctx, 48), 1f));
            root.addView(everyRow);

            LinearLayout wdRow = new LinearLayout(ctx);
            wdRow.setOrientation(LinearLayout.HORIZONTAL);
            LinearLayout.LayoutParams wlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            wlp.topMargin = UiStyle.dp(ctx, 12);
            root.addView(wdRow, wlp);
            int[] wdOrder = weekStartsMonday ? new int[]{1, 2, 3, 4, 5, 6, 0} : new int[]{0, 1, 2, 3, 4, 5, 6};
            for (int k = 0; k < wdOrder.length; k++) {
                int dVal = wdOrder[k];
                TextView b = new TextView(ctx);
                DayOfWeek dow = DayOfWeek.of(dVal == 0 ? 7 : dVal);
                b.setText(dow.getDisplayName(java.time.format.TextStyle.NARROW, Locale.getDefault()));
                b.setContentDescription(dow.getDisplayName(java.time.format.TextStyle.FULL, Locale.getDefault()));
                b.setTypeface(fonts.medium);
                b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                b.setGravity(Gravity.CENTER);
                Runnable paint = () -> {
                    boolean on = weekdays.contains(dVal);
                    b.setBackground(UiStyle.controlBox(ctx, palette, on ? palette.primaryFill : palette.card, 0, 0f));
                    b.setTextColor(on ? palette.primaryInk : palette.foreground);
                };
                paint.run();
                b.setOnClickListener(v -> {
                    viewDirty[0] = true;
                    if (!weekdays.remove(dVal)) weekdays.add(dVal);
                    paint.run();
                });
                wdRow.addView(b, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 38), UiStyle.dp(ctx, 38)));
                if (k < wdOrder.length - 1) {
                    wdRow.addView(new View(ctx), new LinearLayout.LayoutParams(0, 1, 1f));
                }
            }

            Runnable syncUnit = () -> {
                int n = 1;
                try { n = Integer.parseInt(everyInput.getText().toString().trim()); } catch (NumberFormatException ignored) {}
                unitField.setText(unit[0] + (n > 1 ? "s" : ""));
                wdRow.setVisibility("week".equals(unit[0]) ? View.VISIBLE : View.GONE);
            };
            syncUnit.run();
            everyInput.addTextChangedListener(new android.text.TextWatcher() {
                @Override public void beforeTextChanged(CharSequence c, int a, int b2, int d) {}
                @Override public void onTextChanged(CharSequence c, int a, int b2, int d) {}
                @Override public void afterTextChanged(android.text.Editable e) { viewDirty[0] = true; syncUnit.run(); }
            });
            unitField.setOnClickListener(v -> {
                android.widget.PopupMenu menu = new android.widget.PopupMenu(ctx, unitField);
                String[] units = {"day", "week", "month", "year"};
                int n = 1;
                try { n = Integer.parseInt(everyInput.getText().toString().trim()); } catch (NumberFormatException ignored) {}
                for (int k = 0; k < units.length; k++) menu.getMenu().add(0, k, k, units[k] + (n > 1 ? "s" : ""));
                menu.setOnMenuItemClickListener(item -> {
                    unit[0] = units[item.getItemId()];
                    viewDirty[0] = true;
                    syncUnit.run();
                    return true;
                });
                menu.show();
            });

            root.addView(repeatLabel(ctx, palette, fonts, "Starts", false));
            TextView startField = repeatSelect(ctx, palette, fonts);
            root.addView(startField, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, UiStyle.dp(ctx, 48)));
            DateTimeFormatter dateFmt = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.getDefault());
            startField.setText(start[0].format(dateFmt));
            startField.setOnClickListener(v -> new android.app.DatePickerDialog(ctx, (dp, y, m, d) -> {
                start[0] = LocalDate.of(y, m + 1, d);
                viewDirty[0] = true;
                startField.setText(start[0].format(dateFmt));
            }, start[0].getYear(), start[0].getMonthValue() - 1, start[0].getDayOfMonth()).show());

            root.addView(repeatLabel(ctx, palette, fonts, "Ends", false));
            final android.widget.RadioButton[] radios = new android.widget.RadioButton[3];
            String[] endKeys = {"never", "until", "count"};
            TextView untilField = repeatSelect(ctx, palette, fonts);
            untilField.setText(until[0].format(dateFmt));
            untilField.setOnClickListener(v -> new android.app.DatePickerDialog(ctx, (dp, y, m, d) -> {
                until[0] = LocalDate.of(y, m + 1, d);
                viewDirty[0] = true;
                untilField.setText(until[0].format(dateFmt));
            }, until[0].getYear(), until[0].getMonthValue() - 1, until[0].getDayOfMonth()).show());
            EditText countInput = repeatField(ctx, palette, fonts);
            countInput.setInputType(InputType.TYPE_CLASS_NUMBER);
            int c0 = rep0 != null ? rep0.optInt("count", 0) : 0;
            countInput.setText(String.valueOf(c0 > 0 ? c0 : 30));
            countInput.addTextChangedListener(new android.text.TextWatcher() {
                @Override public void beforeTextChanged(CharSequence c, int a, int b2, int d) {}
                @Override public void onTextChanged(CharSequence c, int a, int b2, int d) {}
                @Override public void afterTextChanged(android.text.Editable e) { viewDirty[0] = true; }
            });
            Runnable syncEnds = () -> {
                for (int k = 0; k < 3; k++) radios[k].setChecked(endKeys[k].equals(ends[0]));
                boolean u = "until".equals(ends[0]), c = "count".equals(ends[0]);
                untilField.setEnabled(u);
                untilField.setAlpha(u ? 1f : 0.5f);
                countInput.setEnabled(c);
                countInput.setAlpha(c ? 1f : 0.5f);
            };
            for (int k = 0; k < 3; k++) {
                final int idx = k;
                LinearLayout line = new LinearLayout(ctx);
                line.setOrientation(LinearLayout.HORIZONTAL);
                line.setGravity(Gravity.CENTER_VERTICAL);
                line.setMinimumHeight(UiStyle.dp(ctx, 48));
                android.widget.RadioButton rb = new android.widget.RadioButton(ctx);
                rb.setButtonTintList(android.content.res.ColorStateList.valueOf(palette.accentText));
                rb.setPadding(0, 0, 0, 0);
                rb.setMinWidth(0);
                rb.setMinimumWidth(0);
                radios[k] = rb;
                // The system circle sits 6dp inside a 32dp drawable: a smaller view would cut it off.
                LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 32), UiStyle.dp(ctx, 32));
                rlp.leftMargin = -UiStyle.dp(ctx, 6);
                line.addView(rb, rlp);
                TextView label = new TextView(ctx);
                label.setText(k == 0 ? "Never" : k == 1 ? "On" : "After");
                label.setTypeface(fonts.regular);
                label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
                label.setTextColor(palette.foreground);
                LinearLayout.LayoutParams llp = new LinearLayout.LayoutParams(
                        k == 0 ? 0 : UiStyle.dp(ctx, 52), ViewGroup.LayoutParams.WRAP_CONTENT, k == 0 ? 1f : 0f);
                llp.leftMargin = UiStyle.dp(ctx, 8);
                line.addView(label, llp);
                if (k == 1) {
                    LinearLayout.LayoutParams ulp = new LinearLayout.LayoutParams(0, UiStyle.dp(ctx, 48), 1f);
                    ulp.leftMargin = UiStyle.dp(ctx, 10);
                    line.addView(untilField, ulp);
                } else if (k == 2) {
                    LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 84), UiStyle.dp(ctx, 48));
                    clp.leftMargin = UiStyle.dp(ctx, 10);
                    line.addView(countInput, clp);
                    TextView occ = new TextView(ctx);
                    occ.setText("occurrences");
                    occ.setTypeface(fonts.regular);
                    occ.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
                    occ.setTextColor(palette.muted);
                    LinearLayout.LayoutParams olp = new LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                    olp.leftMargin = UiStyle.dp(ctx, 10);
                    line.addView(occ, olp);
                }
                View.OnClickListener pick = v -> {
                    ends[0] = endKeys[idx];
                    viewDirty[0] = true;
                    syncEnds.run();
                    if ("count".equals(ends[0])) {
                        countInput.requestFocus();
                        countInput.selectAll();
                    }
                };
                rb.setOnClickListener(pick);
                label.setOnClickListener(pick);
                LinearLayout.LayoutParams lnp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                lnp.topMargin = UiStyle.dp(ctx, k == 0 ? 6 : 8);
                root.addView(line, lnp);
            }
            syncEnds.run();

            TextView error = new TextView(ctx);
            error.setTypeface(fonts.regular);
            error.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            error.setTextColor(palette.danger);
            error.setVisibility(View.GONE);
            LinearLayout.LayoutParams erp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            erp.setMargins(UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 12), UiStyle.dp(ctx, 8), 0);
            root.addView(error, erp);

            LinearLayout footer = new LinearLayout(ctx);
            footer.setOrientation(LinearLayout.HORIZONTAL);
            footer.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
            LinearLayout.LayoutParams flp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            flp.topMargin = UiStyle.dp(ctx, 20);

            Button cancelBtn = new Button(ctx);
            cancelBtn.setText("Cancel");
            UiStyle.styleTextButton(cancelBtn, ctx, palette, palette.accentText, fonts);
            cancelBtn.setOnClickListener(v -> showDateView[0].run());
            footer.addView(cancelBtn);

            Button doneBtn = new Button(ctx);
            doneBtn.setText("Done");
            UiStyle.stylePrimaryButton(doneBtn, ctx, palette, fonts);
            doneBtn.setMinWidth(UiStyle.dp(ctx, 88));
            java.util.function.BooleanSupplier applyRepeat = () -> {
                String problem = null;
                int every = -1;
                try { every = Integer.parseInt(everyInput.getText().toString().trim()); } catch (NumberFormatException ignored) {}
                JSONObject rep = new JSONObject();
                try {
                    if (every < 1 || every > 999) problem = "Repeat every 1 to 999.";
                    else if (start[0].isBefore(LocalDate.now())) problem = "Choose a start date from today onwards.";
                    else {
                        rep.put("every", every).put("unit", unit[0]).put("start", start[0].toString());
                        if ("week".equals(unit[0])) {
                            if (weekdays.isEmpty()) problem = "Choose at least one day of the week.";
                            else {
                                JSONArray arr = new JSONArray();
                                for (int dVal : wdOrder) if (weekdays.contains(dVal)) arr.put(dVal);
                                rep.put("weekdays", arr);
                            }
                        }
                        if (problem == null && "until".equals(ends[0])) {
                            if (until[0].isBefore(start[0])) problem = "Choose an end date after the start date.";
                            else rep.put("until", until[0].toString());
                        } else if (problem == null && "count".equals(ends[0])) {
                            int cnt = -1;
                            try { cnt = Integer.parseInt(countInput.getText().toString().trim()); } catch (NumberFormatException ignored) {}
                            if (cnt < 1 || cnt > 999) problem = "End after 1 to 999 occurrences.";
                            else rep.put("count", cnt);
                        }
                    }
                } catch (JSONException ignored) {}
                if (problem != null) {
                    error.setText(problem);
                    error.setVisibility(View.VISIBLE);
                    return false;
                }
                // The first occurrence is the first matching day on or after the start date.
                LocalDate first = start[0];
                if ("week".equals(unit[0])) {
                    for (int k = 0; k < 7; k++) {
                        LocalDate d = start[0].plusDays(k);
                        if (weekdays.contains(d.getDayOfWeek().getValue() % 7)) { first = d; break; }
                    }
                }
                if (isPastReminder.test(first, selectedTime[0])) {
                    error.setText(pastTimeError(first, selectedTime[0], "repeat", is24Hour, LocalDate.now()));
                    error.setVisibility(View.VISIBLE);
                    return false;
                }
                try { rep.put("start", first.toString()); } catch (JSONException ignored) {}
                selectedDate[0] = first;
                selectedRepeat[0] = rep;
                return true;
            };
            applyView[0] = applyRepeat;
            doneBtn.setOnClickListener(v -> {
                if (applyRepeat.getAsBoolean()) commitAndClose.run();
            });
            LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            dlp.leftMargin = UiStyle.dp(ctx, 8);
            footer.addView(doneBtn, dlp);
            root.addView(footer, flp);

            stage.addView(scroll);
        };

        backToDate[0] = () -> showDateView[0].run();
        dismissOnOutside[0] = () -> {
            if (!onDateView[0] && viewDirty[0] && applyView[0] != null) {
                if (!applyView[0].getAsBoolean()) return;
            }
            if (draftChanged.getAsBoolean()) {
                if (isPastReminder.test(selectedDate[0], selectedTime[0])) {
                    if (!onDateView[0]) showDateView[0].run();
                    if (dateErrorRef[0] != null) {
                        dateErrorRef[0].setText(pastTimeError(selectedDate[0], selectedTime[0], "date", is24Hour, LocalDate.now()));
                        dateErrorRef[0].setVisibility(View.VISIBLE);
                    }
                    return;
                }
                String until = selectedRepeat[0] != null ? selectedRepeat[0].optString("until", "") : "";
                if (!until.isEmpty() && selectedDate[0].toString().compareTo(until) > 0) {
                    if (!onDateView[0]) showDateView[0].run();
                    if (dateErrorRef[0] != null) {
                        dateErrorRef[0].setText("End date must be on or after the reminder date.");
                        dateErrorRef[0].setVisibility(View.VISIBLE);
                    }
                    return;
                }
                commitAndClose.run();
            } else {
                dialog.dismiss();
            }
        };
        dialog.setOnKeyListener((d, keyCode, ev) -> {
            if (keyCode != android.view.KeyEvent.KEYCODE_BACK || onDateView[0]) return false;
            if (ev.getAction() == android.view.KeyEvent.ACTION_UP) backToDate[0].run();
            return true;
        });
        showDateView[0].run();
        dialog.setContentView(stage);
        Window w = dialog.getWindow();
        if (w != null) {
            int maxW = Math.min(ctx.getResources().getDisplayMetrics().widthPixels - UiStyle.dp(ctx, 24), UiStyle.dp(ctx, 360));
            w.setLayout(maxW, ViewGroup.LayoutParams.WRAP_CONTENT);
            w.setBackgroundDrawable(new ColorDrawable(0x00000000));
            w.setDimAmount(0.44f);
            UiStyle.applyWindowBlur(w, ctx, palette);
        }
        UiStyle.dialogIn(dialog, stage);
        UiStyle.show(dialog);
    }

    // A section label in the repeat view (.reminder-repeat-view .reminder-section-label): 15sp, 500.
    private static TextView repeatLabel(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String text, boolean first) {
        TextView tv = new TextView(ctx);
        tv.setText(text);
        tv.setTypeface(fonts.medium);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        tv.setTextColor(p.foreground);
        tv.setPadding(0, first ? 0 : UiStyle.dp(ctx, 14), 0, UiStyle.dp(ctx, 8));
        return tv;
    }

    // .reminder-picker input: --hover fill, 15sp, 10/14 padding, an accent line under it while focused.
    private static EditText repeatField(Context ctx, ThemePalette p, UiStyle.Fonts fonts) {
        EditText et = new EditText(ctx);
        et.setTypeface(fonts.regular);
        et.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        et.setTextColor(p.foreground);
        et.setPadding(UiStyle.dp(ctx, 14), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 14), UiStyle.dp(ctx, 10));
        et.setSingleLine(true);
        android.graphics.drawable.StateListDrawable bg = new android.graphics.drawable.StateListDrawable();
        bg.addState(new int[]{android.R.attr.state_focused}, underlined(ctx, p, p.accentText));
        bg.addState(new int[]{}, UiStyle.controlBox(ctx, p, p.card, 0, 0f));
        et.setBackground(bg);
        et.setClipToOutline(p.surfaceStyle.radiusControlDp > 0f);
        return et;
    }

    // A select or date field: the same box, tapped to choose.
    private static TextView repeatSelect(Context ctx, ThemePalette p, UiStyle.Fonts fonts) {
        TextView tv = new TextView(ctx);
        tv.setTypeface(fonts.regular);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        tv.setTextColor(p.foreground);
        tv.setGravity(Gravity.CENTER_VERTICAL);
        tv.setPadding(UiStyle.dp(ctx, 14), 0, UiStyle.dp(ctx, 14), 0);
        tv.setBackground(UiStyle.controlBox(ctx, p, p.card, 0, 0f));
        return tv;
    }

    private static android.graphics.drawable.Drawable underlined(Context ctx, ThemePalette p, int line) {
        return UiStyle.edgeRule(UiStyle.controlBox(ctx, p, p.card, 0, 0f), line, UiStyle.dp(ctx, 2), Gravity.BOTTOM);
    }

    private static LinearLayout pickerRow(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts,
            String iconName, String label, boolean hasValue,
            Runnable onTap, Runnable onClear) {
        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(UiStyle.dp(ctx, 48));
        row.setPadding(UiStyle.dp(ctx, 14), 0, 0, 0);
        row.setBackground(UiStyle.pressedControl(ctx, p));
        LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rlp.topMargin = UiStyle.dp(ctx, 10);
        row.setLayoutParams(rlp);

        NoticasIcons.IconView iv = new NoticasIcons.IconView(ctx, iconName, 20f, p.muted);
        LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20));
        ilp.rightMargin = UiStyle.dp(ctx, 14);
        row.addView(iv, ilp);

        TextView tv = new TextView(ctx);
        tv.setText(label);
        tv.setTypeface(fonts.regular);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        tv.setTextColor(p.foreground);
        tv.setPadding(0, UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 10));
        row.setOnClickListener(v -> onTap.run());
        row.addView(tv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        if (hasValue) {
            NoticasIcons.IconView clr = new NoticasIcons.IconView(ctx, "close", 20f, p.muted);
            clr.setContentDescription("Clear");
            clr.setBackground(UiStyle.pressedToolbarSquare(ctx, p));
            clr.setOnClickListener(v -> onClear.run());
            row.addView(clr, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 40), UiStyle.dp(ctx, 40)));
        }
        return row;
    }

    private static TextView readoutBox(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String text, boolean active) {
        TextView tv = new TextView(ctx);
        tv.setText(text);
        tv.setTypeface(fonts.regular);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 44);
        tv.setGravity(Gravity.CENTER);
        tv.setBackground(UiStyle.controlBox(ctx, p, active ? p.accentTintStrong : p.card, 0, 0f));
        tv.setTextColor(active ? p.foreground : p.muted);
        return tv;
    }

    private static EditText timeNumInput(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String text) {
        EditText et = new EditText(ctx);
        et.setText(text);
        et.setInputType(InputType.TYPE_CLASS_NUMBER);
        et.setTypeface(fonts.regular);
        et.setTextSize(TypedValue.COMPLEX_UNIT_SP, 44);
        et.setTextColor(p.foreground);
        et.setGravity(Gravity.CENTER);
        android.graphics.drawable.StateListDrawable bg = new android.graphics.drawable.StateListDrawable();
        bg.addState(new int[]{android.R.attr.state_focused}, underlined(ctx, p, p.accentText));
        bg.addState(new int[]{}, UiStyle.controlBox(ctx, p, p.card, 0, 0f));
        et.setBackground(bg);
        et.setClipToOutline(p.surfaceStyle.radiusControlDp > 0f);
        return et;
    }

    private static LinearLayout meridiemStack(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts, int[] hour24,
            boolean amDisabled, boolean pmDisabled, Runnable onChanged) {
        LinearLayout stack = new LinearLayout(ctx);
        stack.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 72));
        slp.leftMargin = UiStyle.dp(ctx, 16);
        stack.setLayoutParams(slp);

        TextView am = new TextView(ctx);
        TextView pm = new TextView(ctx);
        Runnable sync = () -> {
            boolean isPm = hour24[0] >= 12;
            am.setText("AM");
            am.setTypeface(fonts.medium);
            am.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            am.setGravity(Gravity.CENTER);
            am.setBackground(UiStyle.controlBox(ctx, p, !isPm ? p.chosenFill : 0x00000000,
                    !isPm ? p.chosenLine : p.line, 1f));
            am.setTextColor(!isPm ? p.foreground : (amDisabled ? p.subtle : p.muted));
            am.setAlpha(amDisabled && isPm ? 0.45f : 1f);
            am.setEnabled(!amDisabled);

            pm.setText("PM");
            pm.setTypeface(fonts.medium);
            pm.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            pm.setGravity(Gravity.CENTER);
            pm.setBackground(UiStyle.controlBox(ctx, p, isPm ? p.chosenFill : 0x00000000,
                    isPm ? p.chosenLine : p.line, 1f));
            pm.setTextColor(isPm ? p.foreground : (pmDisabled ? p.subtle : p.muted));
            pm.setAlpha(pmDisabled && !isPm ? 0.45f : 1f);
            pm.setEnabled(!pmDisabled);
        };
        sync.run();
        if (!amDisabled) {
            am.setOnClickListener(v -> {
                if (hour24[0] >= 12) hour24[0] -= 12;
                sync.run();
                onChanged.run();
            });
        }
        if (!pmDisabled) {
            pm.setOnClickListener(v -> {
                if (hour24[0] < 12) hour24[0] += 12;
                sync.run();
                onChanged.run();
            });
        }
        LinearLayout.LayoutParams aLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f);
        aLp.bottomMargin = UiStyle.dp(ctx, 4);
        stack.addView(am, aLp);
        stack.addView(pm, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return stack;
    }

    private static String formatClockTime(String hhmm, boolean is24h) {
        try {
            LocalTime t = LocalTime.parse(hhmm);
            return t.format(DateTimeFormatter.ofPattern(is24h ? "HH:mm" : "h:mm a", Locale.getDefault()));
        } catch (RuntimeException e) {
            return hhmm;
        }
    }

    /** Touch-draggable circular analog clock dial (`.reminder-dial`, Section 4.2). */
    private static final class AnalogClockDialView extends View {
        interface ChangeListener {
            void onTimeChanged(int hour24, int minute, boolean switchToMinute);
        }

        private final float density;
        private final ThemePalette palette;
        private final UiStyle.Fonts fonts;
        private final boolean is24Hour;
        private final boolean haptics;
        private final LocalDate selectedDate;
        private final ChangeListener listener;
        private final Paint bgPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint handPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint selPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint textPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        { UiStyle.exactPaint(textPaint); }

        private int hour24;
        private int minute;
        private boolean pickingMinute;
        private boolean touchedValid;

        AnalogClockDialView(
                Context ctx, ThemePalette palette, UiStyle.Fonts fonts, boolean is24Hour, boolean haptics,
                LocalDate selectedDate, int hour24, int minute, boolean pickingMinute, ChangeListener listener) {
            super(ctx);
            this.density = ctx.getResources().getDisplayMetrics().density;
            this.palette = palette;
            this.fonts = fonts;
            this.is24Hour = is24Hour;
            this.haptics = haptics;
            this.selectedDate = selectedDate;
            this.hour24 = hour24;
            this.minute = minute;
            this.pickingMinute = pickingMinute;
            this.listener = listener;

            bgPaint.setStyle(Paint.Style.FILL);
            bgPaint.setColor(palette.card);
            handPaint.setStyle(Paint.Style.STROKE);
            handPaint.setStrokeWidth(2f * density);
            handPaint.setColor(palette.primaryFill);
            selPaint.setStyle(Paint.Style.FILL);
            selPaint.setColor(palette.primaryFill);
            textPaint.setTextAlign(Paint.Align.CENTER);
            textPaint.setTypeface(fonts.regular);
        }

        void setPickingMinute(boolean pm) {
            this.pickingMinute = pm;
            invalidate();
        }

        void setTime(int h, int m) {
            this.hour24 = h;
            this.minute = m;
            invalidate();
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float cx = getWidth() * 0.5f;
            float cy = getHeight() * 0.5f;
            float r = Math.min(cx, cy);
            canvas.drawCircle(cx, cy, r, bgPaint);

            float outerR = r * 0.78f;
            float innerR = r * 0.50f;
            float selCircleR = 19f * density;

            // Active angle & radius
            double angleRad;
            float handR;
            if (pickingMinute) {
                angleRad = Math.toRadians(minute * 6.0 - 90.0);
                handR = outerR;
            } else if (is24Hour) {
                boolean inner = hour24 >= 12;
                int step = hour24 % 12;
                angleRad = Math.toRadians(step * 30.0 - 90.0);
                handR = inner ? innerR : outerR;
            } else {
                int step = hour24 % 12;
                angleRad = Math.toRadians(step * 30.0 - 90.0);
                handR = outerR;
            }

            float tipX = cx + (float) (Math.cos(angleRad) * handR);
            float tipY = cy + (float) (Math.sin(angleRad) * handR);
            canvas.drawLine(cx, cy, tipX, tipY, handPaint);
            canvas.drawCircle(cx, cy, 4f * density, selPaint);
            canvas.drawCircle(tipX, tipY, selCircleR, selPaint);

            int min = minMinute(selectedDate, LocalDateTime.now());
            if (pickingMinute) {
                textPaint.setTextSize(15f * density);
                for (int i = 0; i < 12; i++) {
                    int m = i * 5;
                    double a = Math.toRadians(i * 30.0 - 90.0);
                    float x = cx + (float) (Math.cos(a) * outerR);
                    float y = cy + (float) (Math.sin(a) * outerR);
                    boolean sel = minute == m;
                    boolean past = isPastMinute(hour24, m, min);
                    setDialTextPaint(sel, past, palette.foreground);
                    drawCenteredText(canvas, String.format(Locale.US, "%02d", m), x, y);
                }
            } else {
                textPaint.setTextSize(15f * density);
                boolean isPm = hour24 >= 12;
                for (int i = 0; i < 12; i++) {
                    int hVal = is24Hour ? i : (i + (isPm ? 12 : 0));
                    int disp = is24Hour ? i : (i == 0 ? 12 : i);
                    double a = Math.toRadians(i * 30.0 - 90.0);
                    float x = cx + (float) (Math.cos(a) * outerR);
                    float y = cy + (float) (Math.sin(a) * outerR);
                    boolean sel = is24Hour ? (hour24 == i) : ((hour24 % 12) == i);
                    boolean past = isPastDialHour(hVal, min);
                    setDialTextPaint(sel, past, palette.foreground);
                    drawCenteredText(canvas, is24Hour ? String.format(Locale.US, "%02d", disp) : String.valueOf(disp), x, y);
                }
                if (is24Hour) {
                    textPaint.setTextSize(13f * density);
                    for (int i = 0; i < 12; i++) {
                        int h = i + 12;
                        double a = Math.toRadians(i * 30.0 - 90.0);
                        float x = cx + (float) (Math.cos(a) * innerR);
                        float y = cy + (float) (Math.sin(a) * innerR);
                        boolean sel = hour24 == h;
                        boolean past = isPastDialHour(h, min);
                        setDialTextPaint(sel, past, palette.muted);
                        drawCenteredText(canvas, String.valueOf(h), x, y);
                    }
                }
            }
            textPaint.setAlpha(255);
        }

        private void setDialTextPaint(boolean selected, boolean past, int normalColor) {
            if (selected) {
                textPaint.setColor(palette.primaryInk);
                textPaint.setAlpha(255);
            } else if (past) {
                textPaint.setColor(palette.subtle);
                textPaint.setAlpha(Math.round(0.45f * 255));
            } else {
                textPaint.setColor(normalColor);
                textPaint.setAlpha(255);
            }
        }

        private void drawCenteredText(Canvas c, String s, float x, float y) {
            Paint.FontMetrics fm = textPaint.getFontMetrics();
            float baseline = y - (fm.ascent + fm.descent) * 0.5f;
            c.drawText(s, x, baseline, textPaint);
        }

        @Override
        public boolean onTouchEvent(MotionEvent event) {
            int act = event.getActionMasked();
            if (act != MotionEvent.ACTION_DOWN && act != MotionEvent.ACTION_MOVE && act != MotionEvent.ACTION_UP) {
                return super.onTouchEvent(event);
            }
            float cx = getWidth() * 0.5f;
            float cy = getHeight() * 0.5f;
            float dx = event.getX() - cx;
            float dy = event.getY() - cy;
            double deg = Math.toDegrees(Math.atan2(dy, dx)) + 90.0;
            if (deg < 0) deg += 360.0;

            if (act == MotionEvent.ACTION_DOWN) touchedValid = false;
            int min = minMinute(selectedDate, LocalDateTime.now());
            boolean changed = false;
            if (pickingMinute) {
                int newM = ((int) Math.round(deg / 30.0) % 12) * 5;
                if (!isPastMinute(hour24, newM, min)) {
                    touchedValid = true;
                    if (newM != minute) {
                        minute = newM;
                        changed = true;
                    }
                }
            } else {
                int step = (int) Math.round(deg / 30.0) % 12;
                int newH;
                if (is24Hour) {
                    float dist = (float) Math.hypot(dx, dy);
                    boolean inner = dist < Math.min(cx, cy) * 0.64f;
                    newH = inner ? (step + 12) : step;
                } else {
                    boolean isPm = hour24 >= 12;
                    newH = step + (isPm ? 12 : 0);
                }
                if (!isPastDialHour(newH, min)) {
                    touchedValid = true;
                    if (newH != hour24) {
                        hour24 = newH;
                        changed = true;
                    }
                }
            }
            if (!touchedValid) return true;
            if (changed && haptics) performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
            boolean switchToMin = !pickingMinute && act == MotionEvent.ACTION_UP;
            if (switchToMin) {
                if (isPastMinute(hour24, minute, min)) {
                    minute = nextDialSlot(min) % 60;
                }
                pickingMinute = true;
            }
            listener.onTimeChanged(hour24, minute, switchToMin);
            invalidate();
            return true;
        }
    }
}
