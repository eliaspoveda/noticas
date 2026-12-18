package com.grupico.noticas;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;

// Shows a due reminder, takes Done, Snooze and Later from its notification, and schedules reminders again after a restart, an app update or a
// change to the clock, time zone or exact alarm permission.
public final class ReminderReceiver extends BroadcastReceiver {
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
                Reminders.act(context, action, id, Reminders.dateOf(intent), Reminders.timeOf(intent));
            }
        } else {
            Reminders.rescheduleAll(context);
        }
    }
}
