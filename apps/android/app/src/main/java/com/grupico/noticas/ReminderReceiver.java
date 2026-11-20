package com.grupico.noticas;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;

// Shows a due reminder, and schedules reminders again after a restart, an app update or a
// change to the clock, time zone or exact alarm permission.
public final class ReminderReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (Reminders.ACTION_REMIND.equals(intent.getAction())) {
            Uri data = intent.getData();
            if (data != null && data.getSchemeSpecificPart() != null) Reminders.show(context, data.getSchemeSpecificPart());
        } else {
            Reminders.schedule(context);
        }
    }
}
