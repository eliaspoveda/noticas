// Which day calendars start their weeks on: Monday (1) or Sunday (0). Until someone picks one, the day follows the region of the device's time zone.
// The time zone is read on the device to pick a day and is never stored or sent anywhere.
import { zoneWeekStarts } from './week-start-zones.js';

const key = 'noticas.week-start.v1';
export const weekStartChoices = ['monday', 'sunday'];
const days = { monday: 1, sunday: 0 };

let zoneDays = null;
// Zones under these areas belong to a country; anything else (UTC, Etc/GMT+5, Antarctica) says nothing about the region.
const regionalZone = /^(Africa|America|Asia|Atlantic|Australia|Europe|Indian|Pacific|Brazil|Canada|Chile|Mexico|US)\//;

/** The first day of the week in the time zone's country, or null when the zone does not name one. */
export function zoneWeekStart(timeZone) {
  if (!timeZone) return null;
  if (!zoneDays) {
    zoneDays = new Map();
    for (const [day, groups] of Object.entries(zoneWeekStarts)) {
      for (const zone of groups.join(' ').split(' ')) zoneDays.set(zone, Number(day));
    }
  }
  if (zoneDays.has(timeZone)) return zoneDays.get(timeZone);
  return regionalZone.test(timeZone) ? 1 : null;
}

/** The first day of the week in the language's region, or null when the browser cannot tell. */
export function languageWeekStart(language) {
  try {
    const locale = new Intl.Locale(language);
    const info = locale.getWeekInfo?.() ?? locale.weekInfo;
    if (info?.firstDay) return info.firstDay % 7;
  } catch { /* No usable language tag. */ }
  return null;
}

// The time zone comes first because many devices keep a US English language wherever they are.
export function regionWeekStart() {
  let timeZone;
  try { timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { /* Fall back to the language. */ }
  return zoneWeekStart(timeZone) ?? languageWeekStart(navigator.language) ?? 1;
}

let session = null;

// Regions that start on Saturday or Friday get Sunday, the nearer of the two days on offer.
export function regionWeekStartChoice() {
  return regionWeekStart() === 1 ? 'monday' : 'sunday';
}

// Nothing is stored until someone picks a day, so the region keeps deciding until then. An old stored 'auto' counts as no pick.
export function weekStartChoice() {
  let value = session;
  try { value = window.localStorage.getItem(key) ?? session; } catch { /* Use this session's choice. */ }
  return weekStartChoices.includes(value) ? value : regionWeekStartChoice();
}

export function weekStart() {
  return days[weekStartChoice()];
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
