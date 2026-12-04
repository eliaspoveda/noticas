// Whether reminder times read as 12-hour (9:30 PM) or 24-hour (21:30). Until someone picks one, the region of the device's
// time zone decides, then its language, the way the week start does. The choice is kept per device, like the week start.
// The time zone is read on the device to pick a clock and is never stored or sent anywhere.
import { zoneTwelveHour } from './time-format-zones.js';
import { regionalZone } from './regional-zone.js';

const key = 'noticas.time-format.v1';
// 24 hours comes first: it sits under Monday in Settings, the week start most 24-hour regions use.
export const timeFormatChoices = ['24h', '12h'];

/** @type {Set<string> | null} */
let twelveHourZones = null;

/** The clock of the time zone's country, or null when the zone does not name one. @param {string} [timeZone] */
export function zoneTimeFormat(timeZone) {
  if (!timeZone) return null;
  twelveHourZones ??= new Set(zoneTwelveHour.join(' ').split(' '));
  if (twelveHourZones.has(timeZone)) return '12h';
  return regionalZone.test(timeZone) ? '24h' : null;
}

/** The clock the language's region uses, or null when the browser cannot tell. @param {string} [language] */
export function languageTimeFormat(language) {
  try {
    const { hourCycle } = new Intl.DateTimeFormat(language, { hour: 'numeric' }).resolvedOptions();
    if (hourCycle) return hourCycle === 'h11' || hourCycle === 'h12' ? '12h' : '24h';
  } catch { /* No usable language tag. */ }
  return null;
}

// The time zone comes first because many devices keep a US English language wherever they are.
function regionTimeFormat() {
  let timeZone;
  try { timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { /* Fall back to the language. */ }
  return zoneTimeFormat(timeZone) ?? languageTimeFormat(globalThis.navigator?.language) ?? '24h';
}

/** @type {string | null} */
let session = null;

// Nothing is stored until someone picks one, so the region keeps deciding until then.
export function timeFormatChoice() {
  let value = session;
  try { value = window.localStorage.getItem(key) ?? session; } catch { /* Use this session's choice. */ }
  if (value && timeFormatChoices.includes(value)) return value;
  return regionTimeFormat();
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
