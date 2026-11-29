// Which day calendars start their weeks on. Auto follows the region set on the device; 0 is Sunday, 1 is Monday.
const key = 'noticas.week-start.v1';
export const weekStartChoices = ['auto', 'monday', 'sunday'];
const days = { monday: 1, sunday: 0 };

export function regionWeekStart() {
  try {
    const locale = new Intl.Locale(navigator.language);
    const info = locale.getWeekInfo?.() ?? locale.weekInfo;
    if (info?.firstDay) return info.firstDay % 7;
  } catch { /* Fall back to Monday. */ }
  return 1;
}

let session = null;

export function weekStartChoice() {
  let value = session;
  try { value = window.localStorage.getItem(key) ?? session; } catch { /* Use this session's choice. */ }
  return weekStartChoices.includes(value) ? value : 'auto';
}

export function weekStart() {
  const choice = weekStartChoice();
  return choice === 'auto' ? regionWeekStart() : days[choice];
}

/** Saves the choice and reports whether it was stored beyond this session. */
export function selectWeekStart(choice) {
  session = choice;
  try {
    window.localStorage.setItem(key, choice);
    return true;
  } catch {
    return false;
  }
}
