// Shared by the scripts that write per-zone region data: each zone's country from the IANA tz database, and a writer for
// the generated files.
import { readFileSync, writeFileSync } from 'node:fs';

const zoneinfo = process.env.ZONEINFO ?? '/usr/share/zoneinfo';
export const tzdataVersion = readFileSync(`${zoneinfo}/tzdata.zi`, 'utf8').match(/^# version (\S+)/m)?.[1] ?? 'unknown';

/** Every zone with a country, old names included, sorted by zone. @returns {[string, string][]} */
export function zoneCountries() {
  const country = new Map();
  for (const line of readFileSync(`${zoneinfo}/zone.tab`, 'utf8').split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const [code, , zone] = line.split('\t');
    country.set(zone, code);
  }
  // Old names such as Asia/Calcutta or US/Eastern, which some browsers still report.
  for (const line of readFileSync(`${zoneinfo}/tzdata.zi`, 'utf8').split('\n')) {
    const [kind, target, alias] = line.split(' ');
    if (kind === 'L' && !country.has(alias) && country.has(target)) country.set(alias, country.get(target));
  }
  return [...country].sort(([a], [b]) => a.localeCompare(b));
}

/** Zone names as quoted lines of about 100 characters, for a generated array. @param {string[]} zones */
export function zoneLines(zones, indent = '    ') {
  const out = [];
  let line = '';
  for (const zone of zones) {
    if (line && line.length + zone.length > 100) { out.push(line); line = ''; }
    line += (line ? ' ' : '') + zone;
  }
  if (line) out.push(line);
  return out.map(text => `${indent}'${text}',`).join('\n');
}

/** @param {string} file A path under src/. @param {string} text */
export const writeSource = (file, text) => writeFileSync(new URL(`../src/${file}`, import.meta.url), text);
