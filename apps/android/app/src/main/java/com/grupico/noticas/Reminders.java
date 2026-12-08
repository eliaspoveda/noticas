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
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

// Reminders for open tasks, scheduled with the system so they arrive while Noticas is closed.
// The board sends the whole list whenever it changes. Dates and times are local wall-clock
// values, so a reminder keeps its time when the device changes time zone.
final class Reminders {
    static final String ACTION_REMIND = "com.grupico.noticas.REMIND";
    static final String ACTION_OPEN_TASK = "com.grupico.noticas.OPEN_TASK";
    static final String EXTRA_TASK = "com.grupico.noticas.TASK";
    private static final String CHANNEL = "reminders";
    private static final String PREFS = "noticas-reminders";
    private static final String ITEMS = "items";
    private static final String SCHEDULED = "scheduled";
    // Android limits how many alarms an app can hold, so only the soonest are scheduled.
    private static final int MAX_SCHEDULED = 100;
    private static final String DEFAULT_TIME = "09:00";

    private Reminders() {
    }

    static void replace(Context context, JSONArray input) {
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
        prefs(context).edit().putString(ITEMS, items.toString()).apply();
        schedule(context);
    }

    static void schedule(Context context) {
        SharedPreferences prefs = prefs(context);
        AlarmManager alarms = context.getSystemService(AlarmManager.class);
        for (String id : prefs.getStringSet(SCHEDULED, Collections.emptySet())) {
            PendingIntent previous = alarm(context, id, PendingIntent.FLAG_NO_CREATE);
            if (previous != null) {
                alarms.cancel(previous);
                previous.cancel();
            }
        }

        long now = System.currentTimeMillis();
        List<long[]> upcoming = new ArrayList<>();
        JSONArray items = items(prefs);
        for (int i = 0; i < items.length(); i++) {
            Long at = moment(items.optJSONObject(i));
            if (at != null && at > now) upcoming.add(new long[]{at, i});
        }
        upcoming.sort((a, b) -> Long.compare(a[0], b[0]));

        boolean exact = Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms();
        Set<String> scheduled = new HashSet<>();
        for (long[] entry : upcoming.subList(0, Math.min(upcoming.size(), MAX_SCHEDULED))) {
            String id = items.optJSONObject((int) entry[1]).optString("id");
            PendingIntent intent = alarm(context, id, PendingIntent.FLAG_UPDATE_CURRENT);
            if (exact) alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, entry[0], intent);
            else alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, entry[0], intent);
            scheduled.add(id);
        }
        prefs.edit().putStringSet(SCHEDULED, scheduled).apply();
    }

    static void show(Context context, String id) {
        JSONObject item = find(context, id);
        Long at = item == null ? null : moment(item);
        // The task may have been completed, deleted or moved to another time since the alarm was set.
        if (at == null || at > System.currentTimeMillis() + 60_000) return;
        if (Build.VERSION.SDK_INT >= 33
                && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        NotificationManager notifications = context.getSystemService(NotificationManager.class);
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
        notifications.notify(id, 1, notification.build());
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

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static String truncate(String text, int length) {
        return text.length() <= length ? text : text.substring(0, length);
    }
}
