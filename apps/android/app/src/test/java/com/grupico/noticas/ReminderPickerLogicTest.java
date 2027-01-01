package com.grupico.noticas;

import org.junit.Test;

import java.time.LocalDate;
import java.time.LocalDateTime;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public final class ReminderPickerLogicTest {

    @Test
    public void pastDialHoursAndMinutesDisableOnlyPastTimesToday() {
        LocalDate today = LocalDate.of(2026, 12, 22);
        LocalDate tomorrow = today.plusDays(1);
        LocalDate yesterday = today.minusDays(1);
        int min = ReminderPickerDialog.minMinute(today, LocalDateTime.of(2026, 12, 22, 19, 42));

        // Today at 19:42: hours 0..18 are past, 19..23 are selectable.
        assertTrue(ReminderPickerDialog.isPastDialHour(18, min));
        assertFalse(ReminderPickerDialog.isPastDialHour(19, min));
        assertFalse(ReminderPickerDialog.isPastDialHour(20, min));

        // Today at 19:55: no 5-minute dial mark remains in hour 19.
        int lateMin = ReminderPickerDialog.minMinute(today, LocalDateTime.of(2026, 12, 22, 19, 55));
        assertTrue(ReminderPickerDialog.isPastDialHour(19, lateMin));
        assertFalse(ReminderPickerDialog.isPastDialHour(20, lateMin));

        // Minutes in hour 19 at 19:42: 00..40 are past, 45..55 are future.
        assertTrue(ReminderPickerDialog.isPastMinute(19, 40, min));
        assertFalse(ReminderPickerDialog.isPastMinute(19, 45, min));
        assertFalse(ReminderPickerDialog.isPastMinute(20, 0, min));
        assertEquals(19 * 60 + 45, ReminderPickerDialog.nextDialSlot(min));
        assertEquals(20 * 60, ReminderPickerDialog.nextDialSlot(lateMin));

        // Tomorrow: nothing is disabled.
        int tomorrowMin = ReminderPickerDialog.minMinute(tomorrow, LocalDateTime.of(2026, 12, 22, 19, 42));
        assertEquals(0, tomorrowMin);
        assertFalse(ReminderPickerDialog.isPastDialHour(0, tomorrowMin));
        assertFalse(ReminderPickerDialog.isPastMinute(0, 0, tomorrowMin));

        // Past date: everything is disabled.
        int pastMin = ReminderPickerDialog.minMinute(yesterday, LocalDateTime.of(2026, 12, 22, 19, 42));
        assertEquals(1440, pastMin);
        assertTrue(ReminderPickerDialog.isPastDialHour(23, pastMin));
        assertTrue(ReminderPickerDialog.isPastMinute(23, 55, pastMin));
    }

    @Test
    public void meridiemDisablesAmInAfternoonToday() {
        LocalDate today = LocalDate.of(2026, 12, 22);
        LocalDate tomorrow = today.plusDays(1);
        int afternoon = ReminderPickerDialog.minMinute(today, LocalDateTime.of(2026, 12, 22, 14, 10));
        int lateMorning = ReminderPickerDialog.minMinute(today, LocalDateTime.of(2026, 12, 22, 11, 56));
        int tomorrowMin = ReminderPickerDialog.minMinute(tomorrow, LocalDateTime.of(2026, 12, 22, 14, 10));

        assertTrue(ReminderPickerDialog.isPastMeridiem(true, false, afternoon));
        assertTrue(ReminderPickerDialog.isPastMeridiem(true, true, afternoon));
        assertFalse(ReminderPickerDialog.isPastMeridiem(false, false, afternoon));
        assertFalse(ReminderPickerDialog.isPastMeridiem(true, false, tomorrowMin));

        // At 11:56 AM, AM has no dial hours left, but typing 11:58 AM is still possible.
        assertTrue(ReminderPickerDialog.isPastMeridiem(true, false, lateMorning));
        assertFalse(ReminderPickerDialog.isPastMeridiem(true, true, lateMorning));
    }

    @Test
    public void pastTimeErrorsMentionTodayAndDefaultTime() {
        LocalDate today = LocalDate.of(2026, 12, 22);
        LocalDate yesterday = today.minusDays(1);

        assertTrue(ReminderPickerDialog.pastTimeError(today, "18:00", "time", true, today).contains("today"));
        assertTrue(ReminderPickerDialog.pastTimeError(today, "", "date", true, today).contains("09:00"));
        assertTrue(ReminderPickerDialog.pastTimeError(yesterday, "18:00", "time", true, today).contains("past"));
        assertEquals("Today", ReminderFormatter.formatDate(today, today));
        assertEquals("Tomorrow", ReminderFormatter.formatDate(today.plusDays(1), today));
    }

    @Test
    public void remindersAlarmEntryPointsAreSynchronizedAgainstClearAndActRaces() throws Exception {
        Class<?> cls = Reminders.class;
        java.lang.reflect.Method[] methods = new java.lang.reflect.Method[]{
                cls.getDeclaredMethod("rescheduleAll", android.content.Context.class),
                cls.getDeclaredMethod("schedule", android.content.Context.class),
                cls.getDeclaredMethod("show", android.content.Context.class, String.class),
                cls.getDeclaredMethod("clear", android.content.Context.class),
                cls.getDeclaredMethod("snooze", android.content.Context.class, String.class, String.class, String.class),
        };
        for (java.lang.reflect.Method m : methods) {
            assertTrue("Reminders." + m.getName() + " must be synchronized",
                    java.lang.reflect.Modifier.isSynchronized(m.getModifiers()));
        }
    }
}
