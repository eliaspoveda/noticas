// Export as Markdown: tasks and notes as files other apps can open, with their pictures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { exampleWorkspace } from './fixtures.mjs';
import { createMarkdownExport, fileName, markdownFiles, newImage, readZip, transition } from '../src/core.js';
import { reminderText } from '../src/backups.js';

const text = bytes => new TextDecoder().decode(bytes);
const fileText = (files, name) => files.find(file => file.name === name)?.text;

test('each tasks list is a checklist, with subtasks, details and completed tasks last', () => {
  let state = exampleWorkspace();
  state = transition(state, { type: 'task.subtask.add', categoryId: 'work', listId: 'today', taskId: 'draft', id: 'outline', title: 'Write the *outline*' });
  state = transition(state, { type: 'task.reminder', categoryId: 'work', listId: 'today', taskId: 'draft', reminder: { date: '2026-12-08', time: '09:30' } });
  const files = markdownFiles(state);
  assert.deepEqual(files.map(file => file.name), ['Work/Today.md', 'Work/Ideas.md', 'Work/Later.md', 'Personal/Home.md']);
  assert.equal(fileText(files, 'Work/Today.md'), [
    '# Today',
    '',
    '- [ ] Draft the brief  ',
    '  Start with the outline  ',
    '  Reminder: 2026-12-08 09:30',
    '  - [ ] Write the \\*outline\\*',
    '- [x] Review the brief',
    '',
  ].join('\n'));
  assert.equal(fileText(files, 'Work/Later.md'), '# Later\n');
});

test('a task’s title, details and reminder stay on lines of their own', () => {
  let state = exampleWorkspace();
  state = transition(state, { type: 'task.add', categoryId: 'personal', listId: 'home', id: 'shop', title: 'Shop', details: 'Buy:\n• milk' });
  state = transition(state, { type: 'task.reminder', categoryId: 'personal', listId: 'home', taskId: 'shop', reminder: { date: '2026-12-08' } });
  state = transition(state, { type: 'task.add', categoryId: 'personal', listId: 'home', id: 'list-first', title: 'Pack', details: '• socks' });
  const home = fileText(markdownFiles(state), 'Personal/Home.md');
  assert.ok(home.includes('- [ ] Pack\n  - socks\n'));
  assert.ok(home.includes('- [ ] Shop  \n  Buy:\n  - milk\n\n  Reminder: 2026-12-08\n'));
});

test('lines that look like Markdown headings, quotes, dividers or checkboxes show as typed', () => {
  const details = '# Not a heading\n#hashtag\n> not a quote\n---\nfoo\n===\n- [ ] not a box\n• [x] nor this\n- a bullet\n* another';
  let state = transition(exampleWorkspace(), { type: 'list.add', categoryId: 'personal', id: 'journal', name: 'Journal' });
  state = transition(state, { type: 'task.add', categoryId: 'personal', listId: 'journal', id: 'n1', kind: 'note', title: 'Raw', details });
  state = transition(state, { type: 'task.add', categoryId: 'personal', listId: 'home', id: 't1', title: 'Task', details: '> quoted' });
  const files = markdownFiles(state);
  assert.equal(fileText(files, 'Personal/Journal/Raw.md'), [
    '# Raw', '', '\\# Not a heading  ', '#hashtag  ', '\\> not a quote  ', '\\---  ', 'foo  ', '\\===',
    '- \\[ ] not a box', '- \\[x] nor this', '- a bullet', '* another', '',
  ].join('\n'));
  assert.ok(fileText(files, 'Personal/Home.md').includes('- [ ] Task  \n  \\> quoted\n'));
});

test('raw HTML tags and scriptable links in details are escaped while plain comparisons and https links stay intact', () => {
  const details = 'a < b and 1 < 2\n<script>alert(1)</script>\n<img src=x onerror=alert(1)>\n[click](javascript:alert(1))\n[pic](<data:text/html,hi>)\n[ok](https://noticas.org)';
  let state = transition(exampleWorkspace(), { type: 'list.add', categoryId: 'personal', id: 'safe', name: 'Safe' });
  state = transition(state, { type: 'task.add', categoryId: 'personal', listId: 'safe', id: 'n1', kind: 'note', title: 'Escaped', details });
  const md = fileText(markdownFiles(state), 'Personal/Safe/Escaped.md');
  assert.equal(md, [
    '# Escaped',
    '',
    'a < b and 1 < 2  ',
    '\\<script>alert(1)\\</script>  ',
    '\\<img src=x onerror=alert(1)>  ',
    '[click]\\(javascript:alert(1))  ',
    '[pic]\\(\\<data:text/html,hi>)  ',
    '[ok](https://noticas.org)',
    '',
  ].join('\n'));
});

test('a list’s notes are a folder with a file for each note, its lines and bullets kept', () => {
  let state = exampleWorkspace();
  state = transition(state, { type: 'list.add', categoryId: 'personal', id: 'journal', name: 'Journal' });
  state = transition(state, { type: 'task.add', categoryId: 'personal', listId: 'journal', id: 'n1', kind: 'note', title: 'Trip', details: 'Pack:\n• socks\n• map\nThen leave\nearly' });
  state = transition(state, { type: 'task.add', categoryId: 'personal', listId: 'journal', id: 'n2', kind: 'note', title: '', details: 'An idea: what/if?\nmore' });
  state = transition(state, { type: 'task.add', categoryId: 'personal', listId: 'journal', id: 'n3', kind: 'note', title: 'trip', details: 'Again' });
  const files = markdownFiles(state);
  const notes = files.filter(file => file.name.startsWith('Personal/Journal/')).map(file => file.name);
  // New notes go first, so the later "trip" took the name first.
  assert.deepEqual(notes, ['Personal/Journal/trip.md', 'Personal/Journal/An idea what if.md', 'Personal/Journal/Trip 2.md']);
  assert.equal(fileText(files, 'Personal/Journal/An idea what if.md'), 'An idea: what/if?  \nmore\n');
  assert.equal(fileText(files, 'Personal/Journal/Trip 2.md'), '# Trip\n\nPack:\n- socks\n- map\n\nThen leave  \nearly\n');
  // A list of notes alone has no file for tasks.
  assert.equal(fileText(files, 'Personal/Journal.md'), undefined);
});

test('a list holding tasks and notes is a file for its tasks and a folder of the same name for its notes', () => {
  let state = exampleWorkspace();
  state = transition(state, { type: 'task.add', categoryId: 'personal', listId: 'home', id: 't1', title: 'Water the plants' });
  state = transition(state, { type: 'task.add', categoryId: 'personal', listId: 'home', id: 'n1', kind: 'note', title: 'Door code', details: '1234' });
  // A list of the same name in the category takes another name for both its file and its folder.
  state = transition(state, { type: 'list.add', categoryId: 'personal', id: 'home2', name: 'home' });
  state = transition(state, { type: 'task.add', categoryId: 'personal', listId: 'home2', id: 'n2', kind: 'note', title: 'Wi-Fi', details: 'guest' });
  const files = markdownFiles(state);
  const home = fileText(files, 'Personal/Home.md');
  assert.equal(home, '# Home\n\n- [ ] Water the plants\n');
  assert.equal(fileText(files, 'Personal/Home/Door code.md'), '# Door code\n\n1234\n');
  assert.equal(fileText(files, 'Personal/home 2/Wi-Fi.md'), '# Wi-Fi\n\nguest\n');
  assert.ok(!files.some(file => file.name === 'Personal/home 2.md'));
  // An empty list is still a file, so it isn't lost.
  assert.equal(fileText(files, 'Work/Later.md'), '# Later\n');
});

test('names are made safe for files and kept apart', () => {
  assert.equal(fileName('a/b: c?', 'X'), 'a b c');
  assert.equal(fileName(' ..hidden. ', 'X'), 'hidden');
  assert.equal(fileName('***', 'X'), 'X');
  assert.equal(fileName('CON', 'X'), 'CON (1)');
  let state = exampleWorkspace();
  for (const [id, name] of [['images', 'Images'], ['work2', 'work']]) {
    state = transition(state, { type: 'category.add', id, name });
    state = transition(state, { type: 'list.add', categoryId: id, id: `${id}-list`, name: 'Today' });
  }
  const folders = [...new Set(markdownFiles(state).map(file => file.name.split('/')[0]))];
  assert.deepEqual(folders, ['Work', 'Personal', 'Images 2', 'work 2']);
});

test('the .zip holds the files and the pictures they show, and names any it lacks', async () => {
  const [a, b] = [newImage(800, 600), newImage(600, 800)];
  let state = transition(exampleWorkspace(), { type: 'task.images', listId: 'today', taskId: 'draft', images: [a, b] });
  state = transition(state, { type: 'list.add', categoryId: 'personal', id: 'journal', name: 'Journal' });
  state = transition(state, { type: 'task.add', categoryId: 'personal', listId: 'journal', id: 'n1', kind: 'note', title: 'Photo', details: '', images: [a] });
  const out = await createMarkdownExport(state, async image => image.id === a.id ? new Uint8Array([0xff, 0xd8, 1]) : null);
  assert.deepEqual([out.images, out.missing], [1, 1]);
  const zip = readZip(out.bytes);
  assert.ok(zip.some(file => file.name === `images/${a.id}.jpg`));
  assert.ok(!zip.some(file => file.name === `images/${b.id}.jpg`));
  const today = text(await zip.find(file => file.name === 'Work/Today.md').read());
  assert.match(today, new RegExp(`  !\\[\\]\\(\\.\\./images/${a.id}\\.jpg\\)`));
  const note = text(await zip.find(file => file.name === 'Personal/Journal/Photo.md').read());
  assert.equal(note, `# Photo\n\n![](../../images/${a.id}.jpg)\n`);
});

test('shared lists come along as the board shows them, with their pictures, except one that hasn’t loaded', async () => {
  const image = newImage(800, 600);
  const state = exampleWorkspace();
  state.categories[1].lists.push(
    { id: 'groceries', name: 'Groceries', sharedId: 'shared-1', tasks: [
      { id: 'milk', title: 'Milk', details: '', done: false, reminder: { date: '2026-12-08' }, images: [image] },
    ] },
    { id: 'trip', name: 'Trip', sharedId: 'shared-2', unavailable: 'loading', tasks: [] },
  );
  const out = await createMarkdownExport(state, async () => new Uint8Array([0xff, 0xd8, 1]));
  assert.deepEqual([out.images, out.missing, out.unavailable], [1, 0, 1]);
  const zip = readZip(out.bytes);
  assert.ok(!zip.some(file => file.name === 'Personal/Trip.md'));
  assert.ok(zip.some(file => file.name === `images/${image.id}.jpg`));
  assert.equal(text(await zip.find(file => file.name === 'Personal/Groceries.md').read()),
    `# Groceries\n\n- [ ] Milk  \n  Reminder: 2026-12-08  \n  ![](../images/${image.id}.jpg)\n`);
});

test('deleted items are left out', () => {
  const state = transition(exampleWorkspace(), { type: 'task.delete', categoryId: 'work', listId: 'today', taskId: 'draft' });
  assert.doesNotMatch(fileText(markdownFiles(state), 'Work/Today.md'), /Draft/);
});

test('a reminder reads as its date, time and repeat', () => {
  assert.equal(reminderText({ date: '2026-12-08' }), '2026-12-08');
  assert.equal(reminderText({ date: '2026-12-08', time: '07:00', repeat: { every: 1, unit: 'week' } }), '2026-12-08 07:00 (Weekly)');
  assert.equal(reminderText({ date: '2026-12-08', repeat: { every: 2, unit: 'day', until: '2027-01-01' } }), '2026-12-08 (Every 2 days, until 2027-01-01)');
});

test('fileName does not split a UTF-16 surrogate pair at the 80-code-unit limit', () => {
  const withEmojiAtBoundary = `${'a'.repeat(79)}😀tail`;
  const result = fileName(withEmojiAtBoundary, 'Note');
  assert.equal(result, 'a'.repeat(79));
  assert.equal(result.isWellFormed(), true);
});
