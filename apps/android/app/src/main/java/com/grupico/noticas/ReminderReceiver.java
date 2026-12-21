package com.grupico.noticas;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

// Shows a due reminder, takes Done, Snooze and Later from its notification, and schedules reminders again after a restart, an app update or a
// change to the clock, time zone or exact alarm permission.
public final class ReminderReceiver extends BroadcastReceiver {
    private static final ExecutorService ACTION_EXECUTOR = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "noticas-reminder-action");
        t.setDaemon(true);
        return t;
    });

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        Uri data = intent.getData();
        String id = data == null ? null : data.getSchemeSpecificPart();
        if (Reminders.ACTION_REMIND.equals(action)) {
            if (id != null) Reminders.show(context, id);
        } else if (Reminders.ACTION_SNOOZE.equals(action)) {
            if (id != null && id.matches("[a-zA-Z0-9-]{1,80}")) {
                Reminders.snooze(context, id, Reminders.dateOf(intent), Reminders.timeOf(intent));
            }
        } else if (Reminders.ACTION_DONE.equals(action) || Reminders.ACTION_LATER.equals(action)) {
            if (id != null && id.matches("[a-zA-Z0-9-]{1,80}")) {
                final Context appContext = context.getApplicationContext();
                final String date = Reminders.dateOf(intent);
                final String time = Reminders.timeOf(intent);
                final PendingResult pending = goAsync();
                ACTION_EXECUTOR.execute(() -> {
                    try {
                        Reminders.act(appContext, action, id, date, time, true);
                    } finally {
                        pending.finish();
                    }
                });
            }
        } else {
            Reminders.rescheduleAll(context);
        }
    }
}
