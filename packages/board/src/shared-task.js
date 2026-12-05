import { TITLE_LIMIT } from './core.js';

const LINK = /https?:\/\/[^\s<>"]+/gi;
const DETAILS_LIMIT = 10000;

// A link ends before punctuation that follows it in a sentence, like "see https://example.org."
function trimLink(link) {
  let end = link.replace(/[.,;:!?'"]+$/, '');
  if (end.endsWith(')') && !end.includes('(')) end = end.slice(0, -1);
  return end;
}

// Shared text becomes a new task: its words are the title and any links go on the details line.
export function sharedTask(text) {
  const trimmed = text.trim();
  const links = [...new Set((trimmed.match(LINK) ?? []).map(trimLink))];
  // Drop each link with the separator apps put before it, like "Page title - https://…".
  const words = trimmed.replace(LINK, '\0')
    .replace(/[ \t]*(?:[-–—|:•][ \t]*)?\0[ \t]*/g, ' ')
    .split(/\r?\n/).map(line => line.trim()).join('\n').trim();
  if (!words) {
    // A lone link also fills the title, so the task can be saved in one tap.
    const title = links[0]?.length <= TITLE_LIMIT ? links[0] : '';
    return { title, details: links.filter(link => link !== title).join('\n').slice(0, DETAILS_LIMIT) };
  }
  const [first, ...rest] = words.split('\n');
  // A title too long for its field keeps the full text in the details.
  const body = first.length > TITLE_LIMIT ? words : rest.join('\n').trim();
  return {
    title: first.slice(0, TITLE_LIMIT),
    details: [body, ...links].filter(Boolean).join('\n').slice(0, DETAILS_LIMIT),
  };
}
