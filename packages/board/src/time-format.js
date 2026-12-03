// Whether reminder times read as 12-hour (9:30 PM) or 24-hour (21:30). Until someone picks one, the device's language and
// region decide, the way the week start follows the region. The choice is kept per device, like the week start.
const key = 'noticas.time-format.v1';
export const timeFormatChoices = ['12h', '24h'];

/** The clock the language's region uses, or null when the browser cannot tell. @param {string} [language] */
export function languageTimeFormat(language) {
  try {
    const { hourCycle } = new Intl.DateTimeFormat(language, { hour: 'numeric' }).resolvedOptions();
    if (hourCycle) return hourCycle === 'h11' || hourCycle === 'h12' ? '12h' : '24h';
  } catch { /* No usable language tag. */ }
  return null;
}

/** @type {string | null} */
let session = null;

// Nothing is stored until someone picks one, so the region keeps deciding until then.
export function timeFormatChoice() {
  let value = session;
  try { value = window.localStorage.getItem(key) ?? session; } catch { /* Use this session's choice. */ }
  if (value && timeFormatChoices.includes(value)) return value;
  return languageTimeFormat(globalThis.navigator?.language) ?? '24h';
}

/** Saves the choice and reports whether it was stored beyond this session. @param {string} choice */
export function selectTimeFormat(choice) {
  session = choice;
  try {
    window.localStorage.setItem(key, choice);
    return true;
  } catch {
    return false;
  }
}

/**
 * A stored HH:MM time as 9:30 PM or 21:30. Written out here rather than by the browser so the reminder picker can always read
 * back what it shows, whatever the device language.
 * @param {string} time @param {string} [choice]
 */
export function clockTime(time, choice = timeFormatChoice()) {
  const [hours, minutes] = time.split(':').map(Number);
  const mm = String(minutes).padStart(2, '0');
  if (choice === '24h') return `${String(hours).padStart(2, '0')}:${mm}`;
  return `${hours % 12 || 12}:${mm} ${hours < 12 ? 'AM' : 'PM'}`;
}
