import { TITLE_LIMIT } from './core.js';
import { linkLabel } from './text.js';

const LINK = /https?:\/\/[^\s<>"]+/gi;
const DETAILS_LIMIT = 10000;

// A link ends before punctuation that follows it in a sentence, like "see https://example.org."
/** @param {string} link */
function trimLink(link) {
  let end = link;
  for (;;) {
    const prev = end;
    end = end.replace(/[.,;:!?'"”’»…*_~`]+$/, '');
    while (/[)\]}]$/.test(end) && (end.match(/[)\]}]/g)?.length || 0) > (end.match(/[([{]/g)?.length || 0)) end = end.slice(0, -1);
    if (end === prev) break;
  }
  return end;
}

const X_HOSTS = new Set(['x.com', 'twitter.com', 'mobile.x.com', 'mobile.twitter.com']);

// A post on X is shared as its link alone, which says nothing of what the post is about, so its task is left for the
// person to name. Posts are at /user/status/id, or /i/status/id and /i/web/status/id.
/** @param {string} link */
function linkTitle(link) {
  const url = new URL(link);
  const isPost = X_HOSTS.has(url.hostname.replace(/^www\./i, '').toLowerCase())
    && /^\/(?:i(?:\/web)?|\w{1,15})\/status(?:es)?\/\d+(?:\/|$)/i.test(url.pathname);
  return isPost ? '' : linkLabel(url);
}

// Shared text becomes a new task: its words are the title and any links go on the details line.
/** @param {string} text */
export function sharedTask(text) {
  const trimmed = text.trim();
  const links = [...new Set((trimmed.match(LINK) ?? []).map(trimLink))];
  // Drop each link (keeping any trailing punctuation outside the link, and dropping wrapping quotes/brackets around it)
  // along with the separator apps put before it, like "Page title - https://…".
  const words = trimmed.replace(LINK, match => `\0${match.slice(trimLink(match).length).replace(/[^)\]}"'”’»]/g, '')}`)
    .replace(/[ \t]*(?:\(\s*\0\s*\)|\[\s*\0\s*\]|\{\s*\0\s*\}|"\0"|'\0'|“\s*\0\s*”|‘\s*\0\s*’|«\s*\0\s*»)[ \t]*|[ \t]*(?:[-–—|:•][ \t]*)?\0[ \t]*/g, ' ')
    .replace(/[ \t]+([)\]}])/g, '$1')
    .replace(/([([{])[ \t]+/g, '$1')
    .split(/\r?\n/).map(line => line.trim()).join('\n').trim();
  if (!words) {
    // A lone link goes on the details line, as any link does, and names the task by its site and path, so the task
    // can be saved in one tap. Noticas doesn't fetch the page for its name: that would tell the site, and opening some
    // links, like a sign-in link, uses them up. Browsers share the page's name with its link, which is the case above.
    let title = '';
    try { title = links[0] ? linkTitle(links[0]) : ''; } catch { /* not an address after all */ }
    return { title, details: links.join('\n').slice(0, DETAILS_LIMIT) };
  }
  const [first, ...rest] = words.split('\n');
  // A title too long for its field keeps the full text in the details.
  const body = first.length > TITLE_LIMIT ? words : rest.join('\n').trim();
  return {
    title: first.slice(0, TITLE_LIMIT),
    details: [body, ...links].filter(Boolean).join('\n').slice(0, DETAILS_LIMIT),
  };
}

// Something shared to Noticas goes to the list it was shared to, or else the last list something shared was saved to
// that still exists. Undefined leaves the choice to the board: the list on screen.
/**
 * @param {readonly { archivedAt?: number, lists: readonly { id: string, archivedAt?: number }[] }[]} categories
 * @param {readonly string[]} recentListIds the lists shared to, most recent first
 * @param {string} [listId] the list picked in the share sheet
 */
export function shareListId(categories, recentListIds, listId) {
  if (listId) return listId;
  const ids = new Set(
    categories
      .filter(category => !category.archivedAt)
      .flatMap(category => category.lists.filter(list => !list.archivedAt).map(list => list.id)),
  );
  return recentListIds.find(id => ids.has(id));
}
