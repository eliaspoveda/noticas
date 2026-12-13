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
        else if (diff >= 2 && diff <= 6) dayLabel = date.format(SHORT_WEEKDAY);
        else if (date.getYear() == today.getYear()) dayLabel = date.format(DAY_MONTH);
        else dayLabel = date.format(DAY_MONTH_YEAR);

        String timeStr = reminder.optString("time", "").trim();
        if (timeStr.isEmpty()) return dayLabel;
        try {
            LocalTime t = LocalTime.parse(timeStr);
            return dayLabel + ", " + t.format(is24Hour ? TIME_24H : TIME_12H);
        } catch (RuntimeException e) {
            return dayLabel + ", " + timeStr;
        }
    }

    public static boolean isOverdue(JSONObject reminder, boolean taskDone, long nowMs) {
        if (reminder == null || taskDone) return false;
        String dateStr = reminder.optString("date", "").trim();
        if (dateStr.isEmpty()) return false;
        try {
            LocalDate date = LocalDate.parse(dateStr);
            String timeStr = reminder.optString("time", "").trim();
            ZoneId zone = ZoneId.systemDefault();
            if (timeStr.isEmpty()) {
                LocalDate today = Instant.ofEpochMilli(nowMs).atZone(zone).toLocalDate();
                return date.isBefore(today);
            }
            LocalTime t = LocalTime.parse(timeStr);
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
