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

    static void show(
            Context ctx, JSONObject initialReminder, boolean isSharedList,
            boolean weekStartsMonday, boolean is24Hour, boolean haptics,
            ThemePalette palette, UiStyle.Fonts fonts,
            Consumer<JSONObject> onResult) {
        LocalDate initialDate = LocalDate.now();
        String initialTime = "";
        JSONObject initialRepeat = null;
        if (initialReminder != null) {
            try { initialDate = LocalDate.parse(initialReminder.optString("date", "")); }
            catch (RuntimeException ignored) {}
            initialTime = initialReminder.optString("time", "");
            initialRepeat = initialReminder.optJSONObject("repeat");
        }

        final LocalDate[] selectedDate = {initialDate};
        final YearMonth[] shownMonth = {YearMonth.from(initialDate)};
        final String[] selectedTime = {initialTime};
        final JSONObject[] selectedRepeat = {initialRepeat};
        final boolean hasInitial = initialReminder != null;

        Dialog dialog = new Dialog(ctx, android.R.style.Theme_DeviceDefault_Dialog_NoActionBar);
        FrameLayout stage = new FrameLayout(ctx);
        stage.setBackground(UiStyle.sharpBox(palette.background, palette.accent, UiStyle.dp(ctx, 2)));
        int padH = UiStyle.dp(ctx, 16);
        stage.setPadding(padH, UiStyle.dp(ctx, 20), padH, UiStyle.dp(ctx, 16));

        final Runnable[] showDateView = new Runnable[1];
        final Runnable[] showTimeView = new Runnable[1];
        final Runnable[] showRepeatView = new Runnable[1];

        Runnable commitAndClose = () -> {
            try {
                JSONObject out = new JSONObject().put("date", selectedDate[0].toString());
                if (!selectedTime[0].isEmpty()) out.put("time", selectedTime[0]);
                if (!isSharedList && selectedRepeat[0] != null) out.put("repeat", selectedRepeat[0]);
                dialog.dismiss();
                onResult.accept(out);
            } catch (JSONException ignored) {}
        };

        showDateView[0] = () -> {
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

            NoticasIcons.IconView prevM = new NoticasIcons.IconView(ctx, "chevron-left", 20f, palette.muted);
            prevM.setContentDescription("Previous month");
            prevM.setOnClickListener(v -> {
                shownMonth[0] = shownMonth[0].minusMonths(1);
                showDateView[0].run();
            });
            monthHdr.addView(prevM, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 40), UiStyle.dp(ctx, 40)));

            NoticasIcons.IconView nextM = new NoticasIcons.IconView(ctx, "chevron-right", 20f, palette.muted);
            nextM.setContentDescription("Next month");
            nextM.setOnClickListener(v -> {
                shownMonth[0] = shownMonth[0].plusMonths(1);
                showDateView[0].run();
            });
            monthHdr.addView(nextM, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 40), UiStyle.dp(ctx, 40)));
            root.addView(monthHdr);

            // 7-column calendar grid
            GridLayout grid = new GridLayout(ctx);
            grid.setColumnCount(7);
            String[] dayLetters = weekStartsMonday
                    ? new String[]{"M", "T", "W", "T", "F", "S", "S"}
                    : new String[]{"S", "M", "T", "W", "T", "F", "S"};
            for (String dl : dayLetters) {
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
            LocalDate today = LocalDate.now();
            int totalCells = lead + shownMonth[0].lengthOfMonth();
            int rows = totalCells > 35 ? 6 : 5;

            for (int c = 0; c < rows * 7; c++) {
                final LocalDate cellDate = cursor;
                boolean inMonth = YearMonth.from(cellDate).equals(shownMonth[0]);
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
                    dayTv.setBackgroundColor(palette.primaryFill);
                    dayTv.setTextColor(palette.primaryInk);
                } else {
                    dayTv.setTextColor(inMonth ? palette.foreground : palette.subtle);
                }
                dayTv.setOnClickListener(v -> {
                    if (haptics) v.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
                    selectedDate[0] = cellDate;
                    shownMonth[0] = YearMonth.from(cellDate);
                    showDateView[0].run();
                });

                GridLayout.LayoutParams glp = new GridLayout.LayoutParams();
                glp.width = 0;
                glp.height = UiStyle.dp(ctx, 38);
                glp.columnSpec = GridLayout.spec(GridLayout.UNDEFINED, 1f);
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
                String repLabel = selectedRepeat[0] == null ? "Repeat" : formatRepeatSummary(selectedRepeat[0]);
                root.addView(pickerRow(ctx, palette, fonts, "repeat", repLabel, selectedRepeat[0] != null,
                        () -> showRepeatView[0].run(),
                        () -> {
                            selectedRepeat[0] = null;
                            showDateView[0].run();
                        }));
            }

            // Footer
            LinearLayout footer = new LinearLayout(ctx);
            footer.setOrientation(LinearLayout.HORIZONTAL);
            footer.setGravity(Gravity.CENTER_VERTICAL);
            LinearLayout.LayoutParams flp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            flp.topMargin = UiStyle.dp(ctx, 18);

            if (hasInitial) {
                Button removeBtn = new Button(ctx);
                removeBtn.setText("Remove");
                UiStyle.styleTextButton(removeBtn, ctx, palette.danger, fonts);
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
            UiStyle.styleTextButton(cancelBtn, ctx, palette.accentText, fonts);
            cancelBtn.setOnClickListener(v -> dialog.dismiss());
            footer.addView(cancelBtn);

            Button doneBtn = new Button(ctx);
            doneBtn.setText("Done");
            UiStyle.stylePrimaryButton(doneBtn, ctx, palette, fonts);
            doneBtn.setMinWidth(UiStyle.dp(ctx, 84));
            doneBtn.setOnClickListener(v -> commitAndClose.run());
            LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            dlp.leftMargin = UiStyle.dp(ctx, 8);
            footer.addView(doneBtn, dlp);

            root.addView(footer, flp);
            stage.addView(root);
        };

        showTimeView[0] = () -> {
            stage.removeAllViews();
            int initH = 9, initM = 0;
            if (!selectedTime[0].isEmpty()) {
                try {
                    LocalTime lt = LocalTime.parse(selectedTime[0]);
                    initH = lt.getHour();
                    initM = lt.getMinute();
                } catch (RuntimeException ignored) {}
            } else if (selectedDate[0].equals(LocalDate.now())) {
                initH = Math.min(23, LocalTime.now().getHour() + 1);
                initM = 0;
            }
            final int[] hour24 = {initH};
            final int[] minute = {initM};
            final boolean[] pickingMinute = {false};
            final boolean[] typingMode = {false};

            LinearLayout root = new LinearLayout(ctx);
            root.setOrientation(LinearLayout.VERTICAL);

            TextView heading = new TextView(ctx);
            heading.setText("Select time");
            heading.setTypeface(fonts.medium);
            heading.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            heading.setTextColor(palette.muted);
            heading.setPadding(0, 0, 0, UiStyle.dp(ctx, 14));
            root.addView(heading);

            FrameLayout contentSlot = new FrameLayout(ctx);
            root.addView(contentSlot, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

            final EditText[] typedH = new EditText[1];
            final EditText[] typedM = new EditText[1];
            final TextView[] errTv = new TextView[1];

            LinearLayout footer = new LinearLayout(ctx);
            footer.setOrientation(LinearLayout.HORIZONTAL);
            footer.setGravity(Gravity.CENTER_VERTICAL);
            LinearLayout.LayoutParams flp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            flp.topMargin = UiStyle.dp(ctx, 16);

            NoticasIcons.IconView modeToggle = new NoticasIcons.IconView(ctx, "keyboard", 20f, palette.muted);
            modeToggle.setContentDescription("Type the time");
            footer.addView(modeToggle, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 40), UiStyle.dp(ctx, 40)));

            footer.addView(new View(ctx), new LinearLayout.LayoutParams(0, 1, 1f));

            Button cancelBtn = new Button(ctx);
            cancelBtn.setText("Cancel");
            UiStyle.styleTextButton(cancelBtn, ctx, palette.accentText, fonts);
            cancelBtn.setOnClickListener(v -> showDateView[0].run());
            footer.addView(cancelBtn);

            Button okBtn = new Button(ctx);
            okBtn.setText("OK");
            UiStyle.stylePrimaryButton(okBtn, ctx, palette, fonts);
            okBtn.setMinWidth(UiStyle.dp(ctx, 72));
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
                    LinearLayout row = new LinearLayout(ctx);
                    row.setOrientation(LinearLayout.HORIZONTAL);
                    row.setGravity(Gravity.CENTER);

                    int dispH = is24Hour ? hour24[0] : ((hour24[0] % 12 == 0) ? 12 : hour24[0] % 12);
                    typedH[0] = timeNumInput(ctx, palette, fonts, String.format(Locale.US, "%02d", dispH));
                    row.addView(typedH[0], new LinearLayout.LayoutParams(UiStyle.dp(ctx, 84), UiStyle.dp(ctx, 68)));

                    TextView colon = new TextView(ctx);
                    colon.setText(":");
                    colon.setTypeface(fonts.regular);
                    colon.setTextSize(TypedValue.COMPLEX_UNIT_SP, 40);
                    colon.setTextColor(palette.muted);
                    colon.setPadding(UiStyle.dp(ctx, 8), 0, UiStyle.dp(ctx, 8), 0);
                    row.addView(colon);

                    typedM[0] = timeNumInput(ctx, palette, fonts, String.format(Locale.US, "%02d", minute[0]));
                    row.addView(typedM[0], new LinearLayout.LayoutParams(UiStyle.dp(ctx, 84), UiStyle.dp(ctx, 68)));

                    if (!is24Hour) {
                        row.addView(meridiemStack(ctx, palette, fonts, hour24, () -> {}));
                    }
                    body.addView(row);

                    errTv[0] = new TextView(ctx);
                    errTv[0].setTypeface(fonts.regular);
                    errTv[0].setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                    errTv[0].setTextColor(palette.danger);
                    errTv[0].setPadding(0, UiStyle.dp(ctx, 10), 0, 0);
                    errTv[0].setVisibility(View.GONE);
                    body.addView(errTv[0]);
                } else {
                    modeToggle.setIcon("keyboard");
                    LinearLayout headRow = new LinearLayout(ctx);
                    headRow.setOrientation(LinearLayout.HORIZONTAL);
                    headRow.setGravity(Gravity.CENTER);

                    int dispH = is24Hour ? hour24[0] : ((hour24[0] % 12 == 0) ? 12 : hour24[0] % 12);
                    TextView hBox = readoutBox(ctx, palette, fonts, String.format(Locale.US, "%02d", dispH), !pickingMinute[0]);
                    TextView mBox = readoutBox(ctx, palette, fonts, String.format(Locale.US, "%02d", minute[0]), pickingMinute[0]);

                    TextView colon = new TextView(ctx);
                    colon.setText(":");
                    colon.setTypeface(fonts.regular);
                    colon.setTextSize(TypedValue.COMPLEX_UNIT_SP, 40);
                    colon.setTextColor(palette.muted);
                    colon.setPadding(UiStyle.dp(ctx, 6), 0, UiStyle.dp(ctx, 6), 0);

                    headRow.addView(hBox, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 84), UiStyle.dp(ctx, 68)));
                    headRow.addView(colon);
                    headRow.addView(mBox, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 84), UiStyle.dp(ctx, 68)));

                    AnalogClockDialView dial = new AnalogClockDialView(
                            ctx, palette, fonts, is24Hour, haptics,
                            hour24[0], minute[0], pickingMinute[0],
                            (newH, newM, switchToMin) -> {
                                hour24[0] = newH;
                                minute[0] = newM;
                                int dh = is24Hour ? newH : ((newH % 12 == 0) ? 12 : newH % 12);
                                hBox.setText(String.format(Locale.US, "%02d", dh));
                                mBox.setText(String.format(Locale.US, "%02d", newM));
                                if (switchToMin && !pickingMinute[0]) {
                                    pickingMinute[0] = true;
                                    hBox.setBackgroundColor(palette.card);
                                    hBox.setTextColor(palette.muted);
                                    mBox.setBackgroundColor(palette.accentTintStrong);
                                    mBox.setTextColor(palette.foreground);
                                }
                            });

                    hBox.setOnClickListener(v -> {
                        pickingMinute[0] = false;
                        hBox.setBackgroundColor(palette.accentTintStrong);
                        hBox.setTextColor(palette.foreground);
                        mBox.setBackgroundColor(palette.card);
                        mBox.setTextColor(palette.muted);
                        dial.setPickingMinute(false);
                    });
                    mBox.setOnClickListener(v -> {
                        pickingMinute[0] = true;
                        hBox.setBackgroundColor(palette.card);
                        hBox.setTextColor(palette.muted);
                        mBox.setBackgroundColor(palette.accentTintStrong);
                        mBox.setTextColor(palette.foreground);
                        dial.setPickingMinute(true);
                    });

                    if (!is24Hour) {
                        headRow.addView(meridiemStack(ctx, palette, fonts, hour24, () -> dial.setHour24(hour24[0])));
                    }
                    body.addView(headRow);

                    int dialPx = UiStyle.dp(ctx, 256);
                    LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(dialPx, dialPx);
                    dlp.topMargin = UiStyle.dp(ctx, 18);
                    body.addView(dial, dlp);
                }
                contentSlot.addView(body);
            };

            modeToggle.setOnClickListener(v -> {
                typingMode[0] = !typingMode[0];
                renderTimeBody.run();
            });

            okBtn.setOnClickListener(v -> {
                if (typingMode[0] && typedH[0] != null && typedM[0] != null) {
                    try {
                        int hVal = Integer.parseInt(typedH[0].getText().toString().trim());
                        int mVal = Integer.parseInt(typedM[0].getText().toString().trim());
                        if (is24Hour && (hVal < 0 || hVal > 23 || mVal < 0 || mVal > 59)) {
                            errTv[0].setText("Enter an hour from 0 to 23 and minutes from 0 to 59.");
                            errTv[0].setVisibility(View.VISIBLE);
                            return;
                        }
                        if (!is24Hour && (hVal < 1 || hVal > 12 || mVal < 0 || mVal > 59)) {
                            errTv[0].setText("Enter an hour from 1 to 12 and minutes from 0 to 59.");
                            errTv[0].setVisibility(View.VISIBLE);
                            return;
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
                        return;
                    }
                }
                selectedTime[0] = String.format(Locale.US, "%02d:%02d", hour24[0], minute[0]);
                showDateView[0].run();
            });

            renderTimeBody.run();
            stage.addView(root);
        };

        showRepeatView[0] = () -> {
            stage.removeAllViews();
            ScrollView scroll = new ScrollView(ctx);
            LinearLayout root = new LinearLayout(ctx);
            root.setOrientation(LinearLayout.VERTICAL);
            scroll.addView(root);

            int initEvery = selectedRepeat[0] != null ? Math.max(1, selectedRepeat[0].optInt("every", 1)) : 1;
            final String[] unit = {selectedRepeat[0] != null ? selectedRepeat[0].optString("unit", "week") : "week"};
            final Set<Integer> weekdays = new HashSet<>();
            if (selectedRepeat[0] != null && selectedRepeat[0].optJSONArray("days") != null) {
                JSONArray arr = selectedRepeat[0].optJSONArray("days");
                for (int i = 0; i < arr.length(); i++) weekdays.add(arr.optInt(i));
            }
            if (weekdays.isEmpty()) {
                // JS weekday numbering: 0=Sun..6=Sat
                weekdays.add(selectedDate[0].getDayOfWeek().getValue() % 7);
            }

            TextView hdr = new TextView(ctx);
            hdr.setText("Repeats every");
            hdr.setTypeface(fonts.medium);
            hdr.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            hdr.setTextColor(palette.foreground);
            hdr.setPadding(0, 0, 0, UiStyle.dp(ctx, 8));
            root.addView(hdr);

            LinearLayout everyRow = new LinearLayout(ctx);
            everyRow.setOrientation(LinearLayout.HORIZONTAL);
            EditText everyInput = new EditText(ctx);
            everyInput.setText(String.valueOf(initEvery));
            everyInput.setInputType(InputType.TYPE_CLASS_NUMBER);
            everyInput.setTypeface(fonts.regular);
            everyInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            everyInput.setTextColor(palette.foreground);
            everyInput.setGravity(Gravity.CENTER);
            everyInput.setBackgroundColor(palette.card);
            LinearLayout.LayoutParams elp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 84), UiStyle.dp(ctx, 48));
            elp.rightMargin = UiStyle.dp(ctx, 8);
            everyRow.addView(everyInput, elp);

            Button unitBtn = new Button(ctx);
            UiStyle.styleSecondaryButton(unitBtn, ctx, palette, fonts);
            unitBtn.setBackgroundColor(palette.card);
            unitBtn.setTextColor(palette.foreground);
            unitBtn.setText(unit[0]);
            everyRow.addView(unitBtn, new LinearLayout.LayoutParams(0, UiStyle.dp(ctx, 48), 1f));
            root.addView(everyRow);

            LinearLayout wdRow = new LinearLayout(ctx);
            wdRow.setOrientation(LinearLayout.HORIZONTAL);
            wdRow.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams wlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            wlp.topMargin = UiStyle.dp(ctx, 12);
            root.addView(wdRow, wlp);

            int[] wdOrder = weekStartsMonday ? new int[]{1, 2, 3, 4, 5, 6, 0} : new int[]{0, 1, 2, 3, 4, 5, 6};
            String[] wdLabels = {"S", "M", "T", "W", "T", "F", "S"};
            Runnable renderWeekdays = () -> {
                wdRow.removeAllViews();
                wdRow.setVisibility("week".equals(unit[0]) ? View.VISIBLE : View.GONE);
                for (int dVal : wdOrder) {
                    boolean active = weekdays.contains(dVal);
                    TextView b = new TextView(ctx);
                    b.setText(wdLabels[dVal]);
                    b.setTypeface(fonts.medium);
                    b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
                    b.setGravity(Gravity.CENTER);
                    b.setBackgroundColor(active ? palette.primaryFill : palette.card);
                    b.setTextColor(active ? palette.primaryInk : palette.foreground);
                    b.setOnClickListener(v -> {
                        if (weekdays.contains(dVal) && weekdays.size() > 1) weekdays.remove(dVal);
                        else weekdays.add(dVal);
                        b.setBackgroundColor(weekdays.contains(dVal) ? palette.primaryFill : palette.card);
                        b.setTextColor(weekdays.contains(dVal) ? palette.primaryInk : palette.foreground);
                    });
                    LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(0, UiStyle.dp(ctx, 38), 1f);
                    blp.setMargins(UiStyle.dp(ctx, 2), 0, UiStyle.dp(ctx, 2), 0);
                    wdRow.addView(b, blp);
                }
            };
            renderWeekdays.run();

            unitBtn.setOnClickListener(v -> {
                String[] units = {"day", "week", "month", "year"};
                int idx = 0;
                for (int i = 0; i < units.length; i++) if (units[i].equals(unit[0])) idx = i;
                unit[0] = units[(idx + 1) % units.length];
                unitBtn.setText(unit[0]);
                renderWeekdays.run();
            });

            // Ends section
            TextView endsHdr = new TextView(ctx);
            endsHdr.setText("Ends");
            endsHdr.setTypeface(fonts.medium);
            endsHdr.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            endsHdr.setTextColor(palette.foreground);
            endsHdr.setPadding(0, UiStyle.dp(ctx, 16), 0, UiStyle.dp(ctx, 6));
            root.addView(endsHdr);

            RadioGroup endsGroup = new RadioGroup(ctx);
            endsGroup.setOrientation(RadioGroup.VERTICAL);
            RadioButton neverRb = styledRadio(ctx, palette, fonts, "Never", 1);
            RadioButton afterRb = styledRadio(ctx, palette, fonts, "After occurrences", 2);
            endsGroup.addView(neverRb);
            endsGroup.addView(afterRb);

            EditText countInput = new EditText(ctx);
            countInput.setInputType(InputType.TYPE_CLASS_NUMBER);
            countInput.setTypeface(fonts.regular);
            countInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
            countInput.setTextColor(palette.foreground);
            countInput.setBackgroundColor(palette.card);
            countInput.setPadding(UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 8), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 8));
            int existingCount = selectedRepeat[0] != null ? selectedRepeat[0].optInt("count", 0) : 0;
            countInput.setText(String.valueOf(existingCount > 0 ? existingCount : 30));
            if (existingCount > 0) afterRb.setChecked(true);
            else neverRb.setChecked(true);
            countInput.setVisibility(existingCount > 0 ? View.VISIBLE : View.GONE);
            endsGroup.setOnCheckedChangeListener((g, id) -> countInput.setVisibility(id == 2 ? View.VISIBLE : View.GONE));
            root.addView(endsGroup);
            root.addView(countInput, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 110), UiStyle.dp(ctx, 44)));

            LinearLayout footer = new LinearLayout(ctx);
            footer.setOrientation(LinearLayout.HORIZONTAL);
            footer.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
            LinearLayout.LayoutParams flp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            flp.topMargin = UiStyle.dp(ctx, 18);

            Button cancelBtn = new Button(ctx);
            cancelBtn.setText("Cancel");
            UiStyle.styleTextButton(cancelBtn, ctx, palette.accentText, fonts);
            cancelBtn.setOnClickListener(v -> showDateView[0].run());
            footer.addView(cancelBtn);

            Button doneBtn = new Button(ctx);
            doneBtn.setText("Done");
            UiStyle.stylePrimaryButton(doneBtn, ctx, palette, fonts);
            doneBtn.setOnClickListener(v -> {
                int every = 1;
                try { every = Math.max(1, Math.min(999, Integer.parseInt(everyInput.getText().toString().trim()))); }
                catch (NumberFormatException ignored) {}
                try {
                    JSONObject rep = new JSONObject()
                            .put("every", every)
                            .put("unit", unit[0]);
                    if ("week".equals(unit[0]) && !weekdays.isEmpty()) {
                        List<Integer> sorted = new ArrayList<>(weekdays);
                        sorted.sort(Integer::compareTo);
                        JSONArray arr = new JSONArray();
                        for (int dVal : sorted) arr.put(dVal);
                        rep.put("days", arr);
                    }
                    if (endsGroup.getCheckedRadioButtonId() == 2) {
                        int cnt = 30;
                        try { cnt = Math.max(1, Math.min(999, Integer.parseInt(countInput.getText().toString().trim()))); }
                        catch (NumberFormatException ignored) {}
                        rep.put("count", cnt);
                    }
                    selectedRepeat[0] = rep;
                    commitAndClose.run();
                } catch (JSONException ignored) {}
            });
            LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            dlp.leftMargin = UiStyle.dp(ctx, 8);
            footer.addView(doneBtn, dlp);
            root.addView(footer, flp);

            stage.addView(scroll);
        };

        showDateView[0].run();
        dialog.setContentView(stage);
        Window w = dialog.getWindow();
        if (w != null) {
            int maxW = Math.min(ctx.getResources().getDisplayMetrics().widthPixels - UiStyle.dp(ctx, 24), UiStyle.dp(ctx, 360));
            w.setLayout(maxW, ViewGroup.LayoutParams.WRAP_CONTENT);
            w.setBackgroundDrawable(new ColorDrawable(0x00000000));
            w.setDimAmount(0.44f);
        }
        dialog.show();
    }

    private static LinearLayout pickerRow(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts,
            String iconName, String label, boolean hasValue,
            Runnable onTap, Runnable onClear) {
        LinearLayout row = new LinearLayout(ctx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(UiStyle.dp(ctx, 48));
        row.setPadding(UiStyle.dp(ctx, 8), 0, 0, 0);
        LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rlp.topMargin = UiStyle.dp(ctx, 8);
        row.setLayoutParams(rlp);

        NoticasIcons.IconView iv = new NoticasIcons.IconView(ctx, iconName, 20f, p.muted);
        LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 20), UiStyle.dp(ctx, 20));
        ilp.rightMargin = UiStyle.dp(ctx, 14);
        row.addView(iv, ilp);

        TextView tv = new TextView(ctx);
        tv.setText(label);
        tv.setTypeface(fonts.regular);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        tv.setTextColor(hasValue ? p.foreground : p.muted);
        tv.setPadding(UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 10), UiStyle.dp(ctx, 4), UiStyle.dp(ctx, 10));
        tv.setOnClickListener(v -> onTap.run());
        row.addView(tv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        if (hasValue) {
            NoticasIcons.IconView clr = new NoticasIcons.IconView(ctx, "close", 18f, p.muted);
            clr.setContentDescription("Clear");
            clr.setOnClickListener(v -> onClear.run());
            row.addView(clr, new LinearLayout.LayoutParams(UiStyle.dp(ctx, 40), UiStyle.dp(ctx, 40)));
        }
        return row;
    }

    private static TextView readoutBox(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String text, boolean active) {
        TextView tv = new TextView(ctx);
        tv.setText(text);
        tv.setTypeface(fonts.regular);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 40);
        tv.setGravity(Gravity.CENTER);
        tv.setBackgroundColor(active ? p.accentTintStrong : p.card);
        tv.setTextColor(active ? p.foreground : p.muted);
        return tv;
    }

    private static EditText timeNumInput(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String text) {
        EditText et = new EditText(ctx);
        et.setText(text);
        et.setInputType(InputType.TYPE_CLASS_NUMBER);
        et.setTypeface(fonts.regular);
        et.setTextSize(TypedValue.COMPLEX_UNIT_SP, 38);
        et.setTextColor(p.foreground);
        et.setGravity(Gravity.CENTER);
        et.setBackground(UiStyle.sharpBox(p.card, p.accent, UiStyle.dp(ctx, 1)));
        return et;
    }

    private static LinearLayout meridiemStack(
            Context ctx, ThemePalette p, UiStyle.Fonts fonts, int[] hour24, Runnable onChanged) {
        LinearLayout stack = new LinearLayout(ctx);
        stack.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(UiStyle.dp(ctx, 48), UiStyle.dp(ctx, 68));
        slp.leftMargin = UiStyle.dp(ctx, 8);
        stack.setLayoutParams(slp);

        TextView am = new TextView(ctx);
        TextView pm = new TextView(ctx);
        Runnable sync = () -> {
            boolean isPm = hour24[0] >= 12;
            am.setText("AM");
            am.setTypeface(fonts.medium);
            am.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            am.setGravity(Gravity.CENTER);
            am.setBackground(UiStyle.sharpBox(!isPm ? p.accentTintStrong : 0x00000000,
                    !isPm ? p.accent : p.line, UiStyle.dp(ctx, 1)));
            am.setTextColor(!isPm ? p.foreground : p.muted);

            pm.setText("PM");
            pm.setTypeface(fonts.medium);
            pm.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            pm.setGravity(Gravity.CENTER);
            pm.setBackground(UiStyle.sharpBox(isPm ? p.accentTintStrong : 0x00000000,
                    isPm ? p.accent : p.line, UiStyle.dp(ctx, 1)));
            pm.setTextColor(isPm ? p.foreground : p.muted);
        };
        sync.run();
        am.setOnClickListener(v -> {
            if (hour24[0] >= 12) hour24[0] -= 12;
            sync.run();
            onChanged.run();
        });
        pm.setOnClickListener(v -> {
            if (hour24[0] < 12) hour24[0] += 12;
            sync.run();
            onChanged.run();
        });
        LinearLayout.LayoutParams aLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f);
        aLp.bottomMargin = UiStyle.dp(ctx, 4);
        stack.addView(am, aLp);
        stack.addView(pm, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        return stack;
    }

    private static RadioButton styledRadio(Context ctx, ThemePalette p, UiStyle.Fonts fonts, String label, int id) {
        RadioButton rb = new RadioButton(ctx);
        rb.setId(id);
        rb.setText(label);
        rb.setTypeface(fonts.regular);
        rb.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        rb.setTextColor(p.foreground);
        rb.setMinHeight(UiStyle.dp(ctx, 44));
        return rb;
    }

    private static String formatClockTime(String hhmm, boolean is24h) {
        try {
            LocalTime t = LocalTime.parse(hhmm);
            return t.format(DateTimeFormatter.ofPattern(is24h ? "HH:mm" : "h:mm a", Locale.getDefault()));
        } catch (RuntimeException e) {
            return hhmm;
        }
    }

    private static String formatRepeatSummary(JSONObject rep) {
        int every = Math.max(1, rep.optInt("every", 1));
        String unit = rep.optString("unit", "week");
        if (every == 1) {
            if ("day".equals(unit)) return "Daily";
            if ("week".equals(unit)) return "Weekly";
            if ("month".equals(unit)) return "Monthly";
            if ("year".equals(unit)) return "Yearly";
        }
        return "Every " + every + " " + unit + (every > 1 ? "s" : "");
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
        private final ChangeListener listener;
        private final Paint bgPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint handPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint selPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint textPaint = new Paint(Paint.ANTI_ALIAS_FLAG);

        private int hour24;
        private int minute;
        private boolean pickingMinute;

        AnalogClockDialView(
                Context ctx, ThemePalette palette, UiStyle.Fonts fonts, boolean is24Hour, boolean haptics,
                int hour24, int minute, boolean pickingMinute, ChangeListener listener) {
            super(ctx);
            this.density = ctx.getResources().getDisplayMetrics().density;
            this.palette = palette;
            this.fonts = fonts;
            this.is24Hour = is24Hour;
            this.haptics = haptics;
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

        void setHour24(int h) {
            this.hour24 = h;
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

            if (pickingMinute) {
                textPaint.setTextSize(14f * density);
                for (int i = 0; i < 12; i++) {
                    int m = i * 5;
                    double a = Math.toRadians(i * 30.0 - 90.0);
                    float x = cx + (float) (Math.cos(a) * outerR);
                    float y = cy + (float) (Math.sin(a) * outerR);
                    boolean sel = (minute / 5) * 5 == m;
                    textPaint.setColor(sel ? palette.primaryInk : palette.foreground);
                    drawCenteredText(canvas, String.format(Locale.US, "%02d", m), x, y);
                }
            } else {
                textPaint.setTextSize(14f * density);
                for (int i = 0; i < 12; i++) {
                    int h = is24Hour ? i : (i == 0 ? 12 : i);
                    double a = Math.toRadians(i * 30.0 - 90.0);
                    float x = cx + (float) (Math.cos(a) * outerR);
                    float y = cy + (float) (Math.sin(a) * outerR);
                    boolean sel = is24Hour ? (hour24 == i) : ((hour24 % 12) == i);
                    textPaint.setColor(sel ? palette.primaryInk : palette.foreground);
                    drawCenteredText(canvas, is24Hour ? String.format(Locale.US, "%02d", h) : String.valueOf(h), x, y);
                }
                if (is24Hour) {
                    textPaint.setTextSize(12f * density);
                    for (int i = 0; i < 12; i++) {
                        int h = i + 12;
                        double a = Math.toRadians(i * 30.0 - 90.0);
                        float x = cx + (float) (Math.cos(a) * innerR);
                        float y = cy + (float) (Math.sin(a) * innerR);
                        boolean sel = hour24 == h;
                        textPaint.setColor(sel ? palette.primaryInk : palette.muted);
                        drawCenteredText(canvas, String.valueOf(h), x, y);
                    }
                }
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

            boolean changed = false;
            if (pickingMinute) {
                int newM = ((int) Math.round(deg / 30.0) % 12) * 5;
                if (newM != minute) {
                    minute = newM;
                    changed = true;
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
                if (newH != hour24) {
                    hour24 = newH;
                    changed = true;
                }
            }
            if (changed && haptics) performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
            boolean switchToMin = !pickingMinute && act == MotionEvent.ACTION_UP;
            if (switchToMin) pickingMinute = true;
            listener.onTimeChanged(hour24, minute, switchToMin);
            invalidate();
            return true;
        }
    }
}
