package com.grupico.noticas;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.Locale;

/**
 * Human-readable reminder formatting and overdue detection matching `packages/board/src/reminder-format.js`.
 * Pure java.time (API 30+) so it runs identically in host JVM unit tests and on Android devices.
 */
public final class ReminderFormatter {
    private static final DateTimeFormatter SHORT_WEEKDAY = DateTimeFormatter.ofPattern("EEE", Locale.getDefault());
    private static final DateTimeFormatter DAY_MONTH = DateTimeFormatter.ofPattern("d MMM", Locale.getDefault());
    private static final DateTimeFormatter DAY_MONTH_YEAR = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.getDefault());
    private static final DateTimeFormatter TIME_24H = DateTimeFormatter.ofPattern("HH:mm", Locale.getDefault());
    private static final DateTimeFormatter TIME_12H = DateTimeFormatter.ofPattern("h:mm a", Locale.getDefault());

    private ReminderFormatter() {}

    public static String format(JSONObject reminder, long nowMs, boolean is24Hour) {
        return format(reminder, nowMs, is24Hour, false);
    }

    /** The long form (task page) always names the date, with its weekday: "Fri, 18 Dec". */
    public static String format(JSONObject reminder, long nowMs, boolean is24Hour, boolean longForm) {
        if (reminder == null) return "";
        String dateStr = reminder.optString("date", "").trim();
        if (dateStr.isEmpty()) return "";
        LocalDate date;
        try {
            date = LocalDate.parse(dateStr);
        } catch (RuntimeException e) {
            return dateStr;
        }
        LocalDate today = Instant.ofEpochMilli(nowMs).atZone(ZoneId.systemDefault()).toLocalDate();
        long diff = ChronoUnit.DAYS.between(today, date);
        String dayLabel;
        if (diff == 0) dayLabel = "Today";
        else if (diff == 1) dayLabel = "Tomorrow";
        else if (diff == -1) dayLabel = "Yesterday";
        else if (diff >= 2 && diff <= 6 && !longForm) dayLabel = date.format(SHORT_WEEKDAY);
        else {
            dayLabel = date.format(date.getYear() == today.getYear() ? DAY_MONTH : DAY_MONTH_YEAR);
            if (longForm) dayLabel = date.format(SHORT_WEEKDAY) + ", " + dayLabel;
        }

        String timeStr = reminder.optString("time", "").trim();
        if (timeStr.isEmpty()) return dayLabel;
        try {
            LocalTime t = LocalTime.parse(timeStr);
            return dayLabel + ", " + t.format(is24Hour ? TIME_24H : TIME_12H);
        } catch (RuntimeException e) {
            return dayLabel + ", " + timeStr;
        }
    }

    /** reminder-format.js describeRepeat: Daily, Weekly, Every 2 weeks on Mon, Wed, Fri. */
    public static String describeRepeat(JSONObject repeat) {
        if (repeat == null) return "";
        int every = Math.max(1, repeat.optInt("every", 1));
        String unit = repeat.optString("unit", "day");
        JSONArray wd = repeat.optJSONArray("weekdays");
        String days = "";
        if ("week".equals(unit) && wd != null && wd.length() > 0) {
            if (wd.length() == 7) days = " on every day";
            else {
                StringBuilder b = new StringBuilder(" on ");
                java.time.format.TextStyle style = wd.length() > 2 ? java.time.format.TextStyle.SHORT : java.time.format.TextStyle.FULL;
                for (int i = 0; i < wd.length(); i++) {
                    int d = wd.optInt(i);
                    if (i > 0) b.append(", ");
                    b.append(java.time.DayOfWeek.of(d == 0 ? 7 : d).getDisplayName(style, Locale.getDefault()));
                }
                days = b.toString();
            }
        }
        if (every == 1 && days.isEmpty()) {
            switch (unit) {
                case "day": return "Daily";
                case "week": return "Weekly";
                case "month": return "Monthly";
                case "year": return "Yearly";
                default: break;
            }
        }
        return "Every " + (every == 1 ? unit : every + " " + unit + "s") + days;
    }

    public static boolean isOverdue(JSONObject reminder, boolean taskDone, long nowMs) {
        if (reminder == null || taskDone) return false;
        String dateStr = reminder.optString("date", "").trim();
        if (dateStr.isEmpty()) return false;
        try {
            LocalDate date = LocalDate.parse(dateStr);
            String timeStr = reminder.optString("time", "").trim();
            ZoneId zone = ZoneId.systemDefault();
            // A reminder without a time is due at the start of the working day (core reminders DEFAULT_REMINDER_TIME).
            LocalTime t = timeStr.isEmpty() ? LocalTime.of(9, 0) : LocalTime.parse(timeStr);
            long dueMs = LocalDateTime.of(date, t).atZone(zone).toInstant().toEpochMilli();
            return dueMs <= nowMs;
        } catch (RuntimeException e) {
            return false;
        }
    }

    public static boolean listHasOverdue(JSONObject list, long nowMs) {
        if (list == null || "notes".equals(list.optString("kind"))) return false;
        JSONArray tasks = list.optJSONArray("tasks");
        if (tasks == null) return false;
        for (int i = 0; i < tasks.length(); i++) {
            JSONObject t = tasks.optJSONObject(i);
            if (t != null && isOverdue(t.optJSONObject("reminder"), t.optBoolean("done"), nowMs)) {
                return true;
            }
        }
        return false;
    }

    public static boolean categoryHasOverdue(JSONObject category, long nowMs) {
        if (category == null) return false;
        JSONArray lists = category.optJSONArray("lists");
        if (lists == null) return false;
        for (int i = 0; i < lists.length(); i++) {
            if (listHasOverdue(lists.optJSONObject(i), nowMs)) return true;
        }
        return false;
    }
}
