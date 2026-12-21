package com.grupico.noticas;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

// Reminders for open tasks, scheduled with the system so they arrive while Noticas is closed.
// The board sends the whole list whenever it changes. Dates and times are local wall-clock
// values, so a reminder keeps its time when the device changes time zone.
final class Reminders {
    static final String ACTION_REMIND = "com.grupico.noticas.REMIND";
    static final String ACTION_OPEN_TASK = "com.grupico.noticas.OPEN_TASK";
    static final String EXTRA_TASK = "com.grupico.noticas.TASK";
    static final String ACTION_DONE = "com.grupico.noticas.REMINDER_DONE";
    static final String ACTION_LATER = "com.grupico.noticas.REMINDER_LATER";
    static final String ACTION_SNOOZE = "com.grupico.noticas.REMINDER_SNOOZE";
    private static final String EXTRA_DATE = "com.grupico.noticas.DATE";
    private static final String EXTRA_TIME = "com.grupico.noticas.TIME";
    private static final String ACTIONS = "actions";
    // Presses kept for the board while Noticas stays closed; past this many the oldest give way.
    private static final int MAX_ACTIONS = 200;
    // Later today is three hours on, on the hour, while that is no later than 9 pm; after that Later is tomorrow at
    // the default time. The same as the reminder panel's Later today and Tomorrow (quickReminderPicks).
    private static final int LATER_HOURS = 3;
    private static final int LATEST_LATER_HOUR = 21;
    // Runs when Done or Later is pressed, so an open board applies it straight away.
    static Runnable actionsListener;
    private static final String CHANNEL = "reminders";
    private static final String PREFS = "noticas-reminders";
    private static final String ITEMS = "items";
    // Snoozed notifications, by task: the reminder each one showed and when it comes back.
    private static final String SNOOZED = "snoozed";
    private static final long SNOOZE_MILLIS = 15 * 60_000;
    private static final String SCHEDULED = "scheduled";
    private static final String SCHEDULED_TIMES = "scheduled_times";
    private static final String SCHEDULED_EXACT = "scheduled_exact";
    // Android limits how many alarms an app can hold, so only the soonest are scheduled.
    private static final int MAX_SCHEDULED = 100;
    private static final String DEFAULT_TIME = "09:00";

    private Reminders() {
    }

    // The list last set, and the core's stamp of the save it came from. Results come from several threads, and from an
    // activity already replaced by another, so one from an older save never undoes a newer one.
    private static String lastSet;
    private static long lastStamp = -1;

    static synchronized boolean isNews(String list, long stamp) {
        if (stamp >= 0 && stamp < lastStamp) return false;
        if (stamp >= 0) lastStamp = stamp;
        if (list.equals(lastSet)) return false;
        lastSet = list;
        return true;
    }

    /** Sets the reminders a core response carries, if any. */
    static synchronized void update(Context context, JSONObject response) {
        JSONArray input = response.optJSONArray("pendingReminders");
        if (input != null && isNews(input.toString(), response.optLong("stamp", -1))) replace(context, input);
    }

    /** Clears all stored reminders, cancels scheduled alarms and active notifications (e.g. on sign-out). */
    static synchronized void clear(Context context) {
        lastSet = null;
        lastStamp = -1;
        SharedPreferences prefs = prefs(context);
        prefs.edit().putString(ITEMS, "[]").putString(SNOOZED, "{}").putString(ACTIONS, "[]").apply();
        schedule(context);
        prefs.edit().clear().apply();
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm != null) nm.cancelAll();
    }

    private static void replace(Context context, JSONArray input) {
        JSONArray items = new JSONArray();
        for (int i = 0; i < input.length() && i < 2000; i++) {
            JSONObject item = input.optJSONObject(i);
            if (item == null) continue;
            String id = item.optString("id");
            String title = item.optString("title");
            if (!id.matches("[a-zA-Z0-9-]{1,80}") || title.trim().isEmpty() || title.length() > 1024) continue;
            if (moment(item) == null) continue;
            try {
                items.put(new JSONObject()
                        .put("id", id)
                        .put("title", title)
                        .put("details", truncate(item.optString("details"), 200))
                        .put("date", item.optString("date"))
                        .put("time", item.optString("time")));
            } catch (JSONException invalid) {
                throw new IllegalStateException(invalid);
            }
        }
        // A press the board hasn't applied yet still counts, so this list doesn't bring back what it did.
        JSONArray actions = actions(context);
        for (int i = 0; i < actions.length(); i++) applyAction(items, actions.optJSONObject(i));
        SharedPreferences prefs = prefs(context);
        prefs.edit().putString(ITEMS, items.toString()).putString(SNOOZED, currentSnoozes(items, snoozed(prefs)).toString()).apply();
        schedule(context);
    }

    // Snooze brings the notification back in a few minutes and leaves the task as it is, so it stays on this device
    // and needs nothing from the board. It lasts only while the reminder is the one the notification showed.
    static synchronized void snooze(Context context, String id, String date, String time) {
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm != null) nm.cancel(id, 1);
        SharedPreferences prefs = prefs(context);
        JSONObject snoozed = snoozed(prefs);
        try {
            snoozed.put(id, new JSONObject().put("date", date).put("time", time)
                    .put("until", System.currentTimeMillis() + SNOOZE_MILLIS));
        } catch (JSONException invalid) {
            throw new IllegalStateException(invalid);
        }
        prefs.edit().putString(SNOOZED, currentSnoozes(items(prefs), snoozed).toString()).apply();
        schedule(context);
    }

    // The snoozes whose reminder is still the one their notification showed.
    private static JSONObject currentSnoozes(JSONArray items, JSONObject snoozed) {
        JSONObject kept = new JSONObject();
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            JSONObject snooze = item == null ? null : snoozed.optJSONObject(item.optString("id"));
            if (snooze == null || !snooze.optString("date").equals(item.optString("date"))
                    || !snooze.optString("time").equals(item.optString("time"))) continue;
            try {
                kept.put(item.optString("id"), snooze);
            } catch (JSONException invalid) {
                throw new IllegalStateException(invalid);
            }
        }
        return kept;
    }

    // When a reminder is next due: its own time, or the end of its snooze.
    private static Long due(JSONObject item, JSONObject snoozed) {
        Long at = moment(item);
        if (at == null) return null;
        JSONObject snooze = snoozed.optJSONObject(item.optString("id"));
        if (snooze != null && snooze.optString("date").equals(item.optString("date"))
                && snooze.optString("time").equals(item.optString("time"))) {
            return Math.max(at, snooze.optLong("until"));
        }
        return at;
    }

    // Done or Later on a reminder's notification. Noticas may be closed, so the press waits for the board, which
    // applies it to the task and syncs it. Until then the reminder here acts on it at once: Done drops it, and Later
    // moves it to its new time, so it comes back then even if Noticas isn't opened in between.
    static synchronized void act(Context context, String type, String id, String date, String time) {
        act(context, type, id, date, time, false);
    }

    static synchronized void act(Context context, String type, String id, String date, String time, boolean syncCommit) {
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm != null) nm.cancel(id, 1);
        JSONArray actions = actions(context);
        for (int i = 0; i < actions.length(); i++) {
            JSONObject queued = actions.optJSONObject(i);
            // A second press before the notification went away.
            if (queued != null && id.equals(queued.optString("task")) && date.equals(queued.optString("date"))
                    && time.equals(queued.optString("time"))) return;
        }
        JSONObject action;
        try {
            action = new JSONObject()
                    .put("key", UUID.randomUUID().toString())
                    .put("type", ACTION_DONE.equals(type) ? "done" : "later")
                    .put("task", id)
                    .put("date", date)
                    .put("time", time)
                    .put("at", System.currentTimeMillis());
            if (ACTION_LATER.equals(type)) {
                LocalDateTime later = later(LocalDateTime.now());
                action.put("laterDate", later.toLocalDate().toString()).put("laterTime", later.toLocalTime().toString());
            }
        } catch (JSONException invalid) {
            throw new IllegalStateException(invalid);
        }
        try {
            String nativeKind = ACTION_DONE.equals(type)
                    ? "done|" + date + "|" + time
                    : "later|" + action.optString("laterDate") + "|" + action.optString("laterTime") + "|" + date + "|" + time;
            String res = NoticasCore.nativeApplyReminderAction(
                    context.getFilesDir().getAbsolutePath(), nativeKind, id, System.currentTimeMillis());
            if (res != null && new JSONObject(res).optBoolean("ok")) {
                action.put("appliedNative", true);
            }
        } catch (Throwable ignored) {
            // Fall back to queued delivery on next MainActivity resume.
        }
        JSONArray kept = new JSONArray();
        for (int i = Math.max(0, actions.length() - MAX_ACTIONS + 1); i < actions.length(); i++) kept.put(actions.opt(i));
        kept.put(action);
        SharedPreferences prefs = prefs(context);
        JSONArray items = items(prefs);
        applyAction(items, action);
        SharedPreferences.Editor editor = prefs.edit().putString(ACTIONS, kept.toString()).putString(ITEMS, items.toString());
        if (syncCommit) editor.commit();
        else editor.apply();
        schedule(context);
        if (actionsListener != null) actionsListener.run();
    }

    static LocalDateTime later(LocalDateTime now) {
        int hour = now.getHour() + LATER_HOURS;
        if (hour <= LATEST_LATER_HOUR) return now.toLocalDate().atTime(hour, 0);
        return now.toLocalDate().plusDays(1).atTime(LocalTime.parse(DEFAULT_TIME));
    }

    static boolean laterToday(LocalDateTime now) {
        return later(now).toLocalDate().equals(now.toLocalDate());
    }

    // Presses the board hasn't confirmed yet, oldest first.
    static JSONArray actions(Context context) {
        try {
            return new JSONArray(prefs(context).getString(ACTIONS, "[]"));
        } catch (JSONException invalid) {
            return new JSONArray();
        }
    }

    // The board applied these presses, or found them no longer apply.
    static synchronized void applied(Context context, JSONArray keys) {
        if (keys == null) return;
        // The next list is set even if it is the same as the last one: the presses changed what is scheduled.
        lastSet = null;
        Set<String> done = new HashSet<>();
        for (int i = 0; i < keys.length(); i++) done.add(keys.optString(i));
        JSONArray actions = actions(context);
        JSONArray kept = new JSONArray();
        for (int i = 0; i < actions.length(); i++) {
            JSONObject action = actions.optJSONObject(i);
            if (action != null && !done.contains(action.optString("key"))) kept.put(action);
        }
        prefs(context).edit().putString(ACTIONS, kept.toString()).apply();
    }

    // What a press does to the reminders here, while the reminder is still the one its notification showed.
    private static void applyAction(JSONArray items, JSONObject action) {
        if (action == null) return;
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item == null || !item.optString("id").equals(action.optString("task"))
                    || !item.optString("date").equals(action.optString("date"))
                    || !item.optString("time").equals(action.optString("time"))) continue;
            if ("done".equals(action.optString("type"))) {
                items.remove(i);
            } else {
                try {
                    item.put("date", action.optString("laterDate")).put("time", action.optString("laterTime"));
                } catch (JSONException invalid) {
                    throw new IllegalStateException(invalid);
                }
            }
            return;
        }
    }

    static void rescheduleAll(Context context) {
        SharedPreferences prefs = prefs(context);
        prefs.edit().remove(SCHEDULED_TIMES).apply();
        long now = System.currentTimeMillis();
        long dayAgo = now - 86_400_000L;
        JSONArray items = items(prefs);
        JSONObject snoozed = snoozed(prefs);
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            Long at = item == null ? null : due(item, snoozed);
            if (at != null && at >= dayAgo && at <= now) {
                String id = item.optString("id");
                if (!id.isEmpty()) show(context, id);
            }
        }
        schedule(context);
    }

    static void schedule(Context context) {
        SharedPreferences prefs = prefs(context);
        AlarmManager alarms = context.getSystemService(AlarmManager.class);
        if (alarms == null) return;
        long now = System.currentTimeMillis();
        List<long[]> upcoming = new ArrayList<>();
        JSONArray items = items(prefs);
        JSONObject snoozed = snoozed(prefs);
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            Long at = item == null ? null : due(item, snoozed);
            if (at != null && at > now) upcoming.add(new long[]{at, i});
        }
        upcoming.sort((a, b) -> Long.compare(a[0], b[0]));

        boolean exact = Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms();
        boolean prevExact = prefs.getBoolean(SCHEDULED_EXACT, !exact);
        JSONObject prevTimes;
        try {
            prevTimes = new JSONObject(prefs.getString(SCHEDULED_TIMES, "{}"));
        } catch (JSONException ignored) {
            prevTimes = new JSONObject();
        }

        java.util.LinkedHashMap<String, Long> desired = new java.util.LinkedHashMap<>();
        for (long[] entry : upcoming.subList(0, Math.min(upcoming.size(), MAX_SCHEDULED))) {
            String id = items.optJSONObject((int) entry[1]).optString("id");
            desired.put(id, entry[0]);
        }

        // Cancel alarms that were removed, moved to a different time, or whose exact-alarm mode changed.
        for (String id : prefs.getStringSet(SCHEDULED, Collections.emptySet())) {
            Long nextAt = desired.get(id);
            long prevAt = prevTimes.optLong(id, -1L);
            if (nextAt == null || prevAt != nextAt || prevExact != exact) {
                PendingIntent previous = alarm(context, id, PendingIntent.FLAG_NO_CREATE);
                if (previous != null) {
                    alarms.cancel(previous);
                    previous.cancel();
                }
            }
        }

        // Register only added or changed alarms (or ones missing from AlarmManager, e.g. after reboot).
        Set<String> scheduled = new HashSet<>();
        JSONObject nextTimes = new JSONObject();
        for (java.util.Map.Entry<String, Long> entry : desired.entrySet()) {
            String id = entry.getKey();
            long at = entry.getValue();
            long prevAt = prevTimes.optLong(id, -1L);
            boolean unchanged = prevExact == exact && prevAt == at
                    && alarm(context, id, PendingIntent.FLAG_NO_CREATE) != null;
            if (!unchanged) {
                PendingIntent intent = alarm(context, id, PendingIntent.FLAG_UPDATE_CURRENT);
                if (exact) {
                    try {
                        alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent);
                    } catch (SecurityException revoked) {
                        alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent);
                    }
                } else {
                    alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent);
                }
            }
            scheduled.add(id);
            try { nextTimes.put(id, at); } catch (JSONException ignored) {}
        }
        prefs.edit()
                .putStringSet(SCHEDULED, scheduled)
                .putString(SCHEDULED_TIMES, nextTimes.toString())
                .putBoolean(SCHEDULED_EXACT, exact)
                .apply();
    }

    static void show(Context context, String id) {
        JSONObject item = find(context, id);
        Long at = item == null ? null : moment(item);
        // The task may have been completed, deleted or moved to another time since the alarm was set, or snoozed.
        Long due = item == null ? null : due(item, snoozed(prefs(context)));
        if (at == null || due > System.currentTimeMillis() + 60_000) return;
        if (Build.VERSION.SDK_INT >= 33
                && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        NotificationManager notifications = context.getSystemService(NotificationManager.class);
        if (notifications == null) return;
        notifications.createNotificationChannel(new NotificationChannel(
                CHANNEL, "Task reminders", NotificationManager.IMPORTANCE_HIGH));

        // Tapping the notification opens Noticas at its task. The data keeps each reminder's tap apart, so one
        // notification's task doesn't replace another's.
        Intent open = new Intent(context, MainActivity.class)
                .setAction(ACTION_OPEN_TASK)
                .setData(Uri.fromParts("noticas-task", id, null))
                .putExtra(EXTRA_TASK, id)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent tap = PendingIntent.getActivity(context, 0, open,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        String details = item.optString("details");
        Notification.Builder notification = new Notification.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(item.optString("title"))
                .setCategory(Notification.CATEGORY_REMINDER)
                .setWhen(at)
                .setShowWhen(true)
                .setAutoCancel(true)
                .setContentIntent(tap);
        if (!details.isEmpty()) {
            notification.setContentText(details).setStyle(new Notification.BigTextStyle().bigText(details));
        }
        String date = item.optString("date");
        String time = item.optString("time");
        notification.addAction(new Notification.Action.Builder(null, "Done", action(context, ACTION_DONE, id, date, time)).build());
        notification.addAction(new Notification.Action.Builder(null, "Snooze", action(context, ACTION_SNOOZE, id, date, time)).build());
        notification.addAction(new Notification.Action.Builder(null, laterToday(LocalDateTime.now()) ? "Later today" : "Tomorrow",
                action(context, ACTION_LATER, id, date, time)).build());
        notifications.notify(id, 1, notification.build());
        if (items(prefs(context)).length() > MAX_SCHEDULED) {
            schedule(context);
        }
    }

    // The data keeps each reminder's buttons apart; the extras name the reminder the notification showed.
    private static PendingIntent action(Context context, String action, String id, String date, String time) {
        Intent intent = new Intent(context, ReminderReceiver.class)
                .setAction(action)
                .setData(Uri.fromParts("noticas-reminder", id, null))
                .putExtra(EXTRA_DATE, date)
                .putExtra(EXTRA_TIME, time);
        return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    static String dateOf(Intent intent) {
        String date = intent.getStringExtra(EXTRA_DATE);
        return date == null ? "" : date;
    }

    static String timeOf(Intent intent) {
        String time = intent.getStringExtra(EXTRA_TIME);
        return time == null ? "" : time;
    }

    private static PendingIntent alarm(Context context, String id, int flags) {
        Intent intent = new Intent(context, ReminderReceiver.class)
                .setAction(ACTION_REMIND)
                .setData(Uri.fromParts("noticas-reminder", id, null));
        return PendingIntent.getBroadcast(context, 0, intent, flags | PendingIntent.FLAG_IMMUTABLE);
    }

    private static JSONObject find(Context context, String id) {
        JSONArray items = items(prefs(context));
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item != null && id.equals(item.optString("id"))) return item;
        }
        return null;
    }

    private static Long moment(JSONObject item) {
        if (item == null) return null;
        try {
            String time = item.optString("time");
            return LocalDate.parse(item.optString("date"))
                    .atTime(LocalTime.parse(time.isEmpty() ? DEFAULT_TIME : time))
                    .atZone(ZoneId.systemDefault())
                    .toInstant()
                    .toEpochMilli();
        } catch (DateTimeParseException invalid) {
            return null;
        }
    }

    private static JSONArray items(SharedPreferences prefs) {
        try {
            return new JSONArray(prefs.getString(ITEMS, "[]"));
        } catch (JSONException invalid) {
            return new JSONArray();
        }
    }

    private static JSONObject snoozed(SharedPreferences prefs) {
        try {
            return new JSONObject(prefs.getString(SNOOZED, "{}"));
        } catch (JSONException invalid) {
            return new JSONObject();
        }
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static String truncate(String text, int length) {
        return text.length() <= length ? text : text.substring(0, length);
    }
}
