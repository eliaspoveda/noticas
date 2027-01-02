import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const webDir = fileURLToPath(new URL('../../../apps/web', import.meta.url));
const buildScript = join(webDir, 'scripts/build.mjs');

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
};

function findChromium() {
  const candidates = [
    process.env.CHROMIUM_BIN,
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ].filter(Boolean);
  return candidates.find(p => existsSync(p)) ?? null;
}

async function waitForWsUrl(proc, profileDir) {
  return new Promise((resolve, reject) => {
    let stderr = '';
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poller);
      if (err) reject(err);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error(`Chromium DevTools did not start:\n${stderr}`)), 45_000);
    const activePortPath = join(profileDir, 'DevToolsActivePort');
    const poller = setInterval(async () => {
      try {
        const [portLine, pathLine] = (await readFile(activePortPath, 'utf8')).trim().split(/\r?\n/);
        if (portLine && pathLine) finish(null, `ws://127.0.0.1:${portLine}${pathLine}`);
      } catch { /* not written yet */ }
    }, 150);
    proc.stderr.on('data', chunk => {
      stderr += chunk.toString('utf8');
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) finish(null, match[1]);
    });
    proc.once('exit', code => finish(new Error(`Chromium exited early (${code}):\n${stderr}`)));
  });
}

test('desktop inline editing invariants for saved tasks, saved notes, and new drafts', async t => {
  const chromium = findChromium();
  if (!chromium) {
    t.skip('Chromium not available in this environment');
    return;
  }

  const outDir = await mkdtemp(join(tmpdir(), 'noticas-inline-dist-'));
  const profileDir = await mkdtemp(join(tmpdir(), 'noticas-inline-profile-'));
  let server;
  let chrome;
  let ws;

  try {
    await run(process.execPath, [buildScript], {
      cwd: webDir,
      env: { ...process.env, NOTICAS_OUT_DIR: outDir },
    });

    server = http.createServer(async (req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
      const fullPath = join(outDir, rel);
      try {
        const data = await readFile(fullPath);
        res.writeHead(200, { 'Content-Type': mimeTypes[extname(fullPath)] || 'application/octet-stream' });
        res.end(data);
      } catch {
        res.writeHead(404).end('not found');
      }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
    const url = `http://127.0.0.1:${port}/`;

    const chromeEnv = { ...process.env };
    delete chromeEnv.DBUS_SESSION_BUS_ADDRESS;
    delete chromeEnv.DBUS_SYSTEM_BUS_ADDRESS;

    chrome = spawn(chromium, [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-sync',
      '--disable-background-networking',
      '--disable-component-update',
      '--mute-audio',
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
      '--window-size=1280,900',
      'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'], env: chromeEnv });

    const browserWsUrl = await waitForWsUrl(chrome, profileDir);
    const debugPort = new URL(browserWsUrl).port;
    const targetsRes = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
    const targets = await targetsRes.json();
    const pageTarget = targets.find(entry => entry.type === 'page');
    assert.ok(pageTarget?.webSocketDebuggerUrl, 'headless page target available');

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    let nextId = 1;
    const pending = new Map();
    const errors = [];
    ws.addEventListener('message', event => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
      }
    });

    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async expression => {
      const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (res.exceptionDetails) {
        throw new Error(`Page eval error: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
      }
      return res.result.value;
    };
    const waitFor = async (expr, label, timeoutMs = 10_000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await evaluate(expr)) return;
        await new Promise(r => setTimeout(r, 50));
      }
      throw new Error(`Timed out waiting for: ${label}`);
    };
    const settle = () => new Promise(r => setTimeout(r, 320));
    const pressEscape = async () => {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    };

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Page.navigate', { url });
    await waitFor('Boolean(document.querySelector(".list .task-add-button"))', 'board rendered');

    // Seed one saved task (with title + details) and one saved note (with title + details) in the first list.
    await evaluate(`document.querySelector('.list .task-add-button').click()`);
    await waitFor('Boolean(document.querySelector(".task-draft:not([inert]) [name=title]"))', 'new task draft open');
    await settle();

    // 1. New draft invariants: Description indented under Title when checkbox ON, slides to edge when OFF,
    //    toolbar icons stay left-aligned with 0px shift.
    const draftCheck = await evaluate(`(async () => {
      const draft = document.querySelector('.task-draft');
      const card = draft.querySelector('.task');
      const title = draft.querySelector('[name="title"]');
      const details = draft.querySelector('[name="details"]');
      const checkbox = draft.querySelector('.checkbox-tool');
      const img = draft.querySelector('.image-field-add');
      const rem = draft.querySelector('.task-inline-reminder');
      const rect = el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
      const onTitle = rect(title);
      const onDetails = rect(details);
      const onTools = { checkbox: rect(checkbox), img: rect(img), rem: rect(rem) };
      const onHints = {
        titlePlaceholder: title.placeholder,
        detailsPlaceholder: details.placeholder,
        titleHint: title.nextElementSibling?.textContent,
        detailsHint: details.nextElementSibling?.textContent,
        titleHintStyle: getComputedStyle(title.nextElementSibling).fontStyle,
        detailsHintStyle: getComputedStyle(details.nextElementSibling).fontStyle,
      };
      const cardLeft = card.getBoundingClientRect().left;
      checkbox.click();
      await new Promise(r => setTimeout(r, 320));
      const offTitle = rect(title);
      const offDetails = rect(details);
      const offTools = { checkbox: rect(checkbox), img: rect(img), rem: rect(rem) };
      const offHints = {
        titlePlaceholder: title.placeholder,
        detailsPlaceholder: details.placeholder,
        titleHint: title.nextElementSibling?.textContent,
        detailsHint: details.nextElementSibling?.textContent,
        titleHintStyle: getComputedStyle(title.nextElementSibling).fontStyle,
        detailsHintStyle: getComputedStyle(details.nextElementSibling).fontStyle,
      };
      checkbox.click();
      await new Promise(r => setTimeout(r, 320));
      return { cardLeft, onTitle, onDetails, offTitle, offDetails, onTools, offTools, onHints, offHints };
    })()`);

    assert.deepEqual(draftCheck.onHints, {
      titlePlaceholder: 'Task',
      detailsPlaceholder: 'Add description',
      titleHint: 'Task',
      detailsHint: 'Add description',
      titleHintStyle: 'normal',
      detailsHintStyle: 'italic',
    }, 'draft task mode shows upright Task + italic Add description hints');
    assert.deepEqual(draftCheck.offHints, {
      titlePlaceholder: 'Title',
      detailsPlaceholder: 'Note',
      titleHint: 'Title',
      detailsHint: 'Note',
      titleHintStyle: 'italic',
      detailsHintStyle: 'normal',
    }, 'draft note mode shows italic Title + upright Note hints');

    assert.ok(Math.abs(draftCheck.onTitle.left - draftCheck.onDetails.left) < 0.5, 'draft description indented under title');
    assert.ok(draftCheck.onTitle.left > draftCheck.offTitle.left + 15, 'draft title slides left when checkbox turned off');
    assert.ok(Math.abs(draftCheck.offTitle.left - draftCheck.offDetails.left) < 0.5, 'draft note title and description align at edge');
    for (const key of ['checkbox', 'img', 'rem']) {
      assert.ok(Math.abs(draftCheck.onTools[key].left - draftCheck.offTools[key].left) < 0.5, `draft ${key} icon has 0px horizontal shift`);
      assert.ok(Math.abs(draftCheck.onTools[key].top - draftCheck.offTools[key].top) < 0.5, `draft ${key} icon has 0px vertical shift`);
    }

    // Save this draft as a task with Title + Description.
    await evaluate(`(() => {
      const draft = document.querySelector('.task-draft');
      const title = draft.querySelector('[name="title"]');
      const details = draft.querySelector('[name="details"]');
      title.value = 'Invariant Task';
      title.dispatchEvent(new Event('input', { bubbles: true }));
      details.value = 'Task description line';
      details.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await pressEscape();
    await waitFor('!document.querySelector(".task-draft")', 'task draft saved');
    await settle();

    // 2. Saved task invariants: 0px shift on open, unified DOM, no left-edge clipping, checkbox toggle stays in edit
    //    mode with 0px toolbar shift, and commits kind change on close.
    const savedTaskId = await evaluate(`
      [...document.querySelectorAll('[data-task]')].find(el => el.textContent.includes('Invariant Task'))?.dataset.task ?? null
    `);
    assert.ok(savedTaskId, 'saved task exists');

    const taskOpenCheck = await evaluate(`(async () => {
      const card = document.querySelector('[data-task="${savedTaskId}"]');
      const rect = el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width }; };
      const titleBefore = rect(card.querySelector('.task-title .task-title-text'));
      const detailsBefore = rect(card.querySelector('.task-text > p.task-field .note-text-lines'));
      card.querySelector('[data-field="title"]').click();
      await new Promise(r => setTimeout(r, 320));
      const titleAfter = rect(card.querySelector('[name="title"]'));
      const detailsAfter = rect(card.querySelector('[name="details"]'));
      const prompt = card.querySelector(':scope > .task-reminder-prompt');
      const promptInner = prompt?.firstElementChild;
      const tools = prompt?.querySelector('.task-edit-tools');
      const checkbox = tools?.querySelector('.checkbox-tool');
      const img = tools?.querySelector('.image-field-add');
      const rem = tools?.querySelector('.task-inline-reminder');
      const subtasks = card.nextElementSibling?.matches('.task-inline-subtasks') ? card.nextElementSibling : null;
      const highlight = card.querySelector(':scope > .task-highlight');
      const hlRect = highlight ? highlight.getBoundingClientRect() : null;
      const subRect = subtasks ? subtasks.getBoundingClientRect() : null;
      const subAfterStyle = subtasks ? getComputedStyle(subtasks, '::after') : null;
      return {
        titleBefore, detailsBefore, titleAfter, detailsAfter,
        hasUnifiedPrompt: Boolean(prompt && tools),
        hasSubtasks: Boolean(subtasks && !subtasks.inert),
        hasPanelClass: card.classList.contains('task-edit-panel'),
        promptInnerLeft: promptInner?.getBoundingClientRect().left,
        checkboxRect: checkbox ? rect(checkbox) : null,
        imgRect: img ? rect(img) : null,
        remRect: rem ? rect(rem) : null,
        subtasksTop: subRect?.top,
        highlightLeft: hlRect?.left,
        highlightRight: hlRect?.right,
        subtasksFrameLeft: subRect && subAfterStyle ? subRect.left + parseFloat(subAfterStyle.left) : null,
        subtasksFrameRight: subRect && subAfterStyle ? subRect.right - parseFloat(subAfterStyle.right) : null,
      };
    })()`);

    assert.equal(taskOpenCheck.hasUnifiedPrompt, true, 'saved task uses unified .task-reminder-prompt > .task-edit-tools');
    assert.equal(taskOpenCheck.hasSubtasks, true, 'saved task opens .task-inline-subtasks');
    assert.equal(taskOpenCheck.hasPanelClass, true, 'saved task has .task-edit-panel');
    assert.ok(Math.abs(taskOpenCheck.highlightLeft - taskOpenCheck.subtasksFrameLeft) < 0.01, 'edit frame left edge aligns with .task-inline-subtasks::after');
    assert.ok(Math.abs(taskOpenCheck.highlightRight - taskOpenCheck.subtasksFrameRight) < 0.01, 'edit frame right edge aligns with .task-inline-subtasks::after');
    assert.ok(Math.abs(taskOpenCheck.titleAfter.left - taskOpenCheck.titleBefore.left) < 0.5, 'saved task title 0px horizontal shift on open');
    assert.ok(Math.abs(taskOpenCheck.titleAfter.top - taskOpenCheck.titleBefore.top) < 0.5, 'saved task title 0px vertical shift on open');
    assert.ok(Math.abs(taskOpenCheck.detailsAfter.left - taskOpenCheck.detailsBefore.left) < 0.5, 'saved task details 0px horizontal shift on open');
    assert.ok(Math.abs(taskOpenCheck.detailsAfter.top - taskOpenCheck.detailsBefore.top) < 0.5, 'saved task details 0px vertical shift on open');
    assert.ok(taskOpenCheck.promptInnerLeft <= taskOpenCheck.checkboxRect.left + 0.5, 'no left-edge hover clipping on task toolbar');
    assert.ok(taskOpenCheck.checkboxRect.top > taskOpenCheck.detailsAfter.bottom - 1, 'toolbar sits below description');
    assert.ok(taskOpenCheck.checkboxRect.bottom <= taskOpenCheck.subtasksTop + 1, 'toolbar sits above Add subtask');

    // Toggle checkbox OFF while editing saved task: stays in edit mode, slides to edge, 0px toolbar shift, subtasks collapse.
    const taskToggleCheck = await evaluate(`(async () => {
      const card = document.querySelector('[data-task="${savedTaskId}"]');
      const rect = el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top }; };
      const checkbox = card.querySelector('.checkbox-tool');
      const img = card.querySelector('.image-field-add');
      const rem = card.querySelector('.task-inline-reminder');
      const before = {
        title: rect(card.querySelector('[name="title"]')),
        details: rect(card.querySelector('[name="details"]')),
        titlePlaceholder: card.querySelector('[name="title"]').placeholder,
        detailsPlaceholder: card.querySelector('[name="details"]').placeholder,
        titlePlaceholderStyle: getComputedStyle(card.querySelector('[name="title"]'), '::placeholder').fontStyle,
        detailsPlaceholderStyle: getComputedStyle(card.querySelector('[name="details"]'), '::placeholder').fontStyle,
        checkbox: rect(checkbox), img: rect(img), rem: rect(rem),
      };
      checkbox.click();
      await new Promise(r => setTimeout(r, 320));
      const after = {
        stillEditing: card.classList.contains('task-editing'),
        isNote: card.classList.contains('is-note'),
        subtasksInert: Boolean(card.nextElementSibling?.matches('.task-inline-subtasks[inert]')),
        keepsPanelClass: card.classList.contains('task-edit-panel'),
        title: rect(card.querySelector('[name="title"]')),
        details: rect(card.querySelector('[name="details"]')),
        titlePlaceholder: card.querySelector('[name="title"]').placeholder,
        detailsPlaceholder: card.querySelector('[name="details"]').placeholder,
        titlePlaceholderStyle: getComputedStyle(card.querySelector('[name="title"]'), '::placeholder').fontStyle,
        detailsPlaceholderStyle: getComputedStyle(card.querySelector('[name="details"]'), '::placeholder').fontStyle,
        checkbox: rect(checkbox), img: rect(img), rem: rect(rem),
      };
      return { before, after };
    })()`);

    assert.equal(taskToggleCheck.before.titlePlaceholder, 'Task', 'saved task edit starts with Task title placeholder');
    assert.equal(taskToggleCheck.before.detailsPlaceholder, 'Add description', 'saved task edit starts with Add description placeholder');
    assert.equal(taskToggleCheck.before.titlePlaceholderStyle, 'normal', 'saved task title placeholder is upright');
    assert.equal(taskToggleCheck.before.detailsPlaceholderStyle, 'italic', 'saved task description placeholder is italic');
    assert.equal(taskToggleCheck.after.titlePlaceholder, 'Title', 'toggling saved task to note switches title placeholder to Title');
    assert.equal(taskToggleCheck.after.detailsPlaceholder, 'Note', 'toggling saved task to note switches details placeholder to Note');
    assert.equal(taskToggleCheck.after.titlePlaceholderStyle, 'italic', 'toggling saved task to note makes title placeholder italic');
    assert.equal(taskToggleCheck.after.detailsPlaceholderStyle, 'normal', 'toggling saved task to note makes details placeholder upright');

    assert.equal(taskToggleCheck.after.stillEditing, true, 'toggling checkbox on saved task stays in edit mode');
    assert.equal(taskToggleCheck.after.isNote, true, 'toggling checkbox off sets .is-note');
    assert.equal(taskToggleCheck.after.subtasksInert, true, 'toggling checkbox off collapses .task-inline-subtasks');
    assert.equal(taskToggleCheck.after.keepsPanelClass, true, 'keeps .task-edit-panel so border does not snap');
    assert.ok(taskToggleCheck.before.details.left > taskToggleCheck.after.details.left + 15, 'description slides left to card edge');
    assert.ok(Math.abs(taskToggleCheck.after.title.left - taskToggleCheck.after.details.left) < 0.5, 'title and description align at edge');
    for (const key of ['checkbox', 'img', 'rem']) {
      assert.ok(Math.abs(taskToggleCheck.before[key].left - taskToggleCheck.after[key].left) < 0.5, `saved task ${key} icon 0px horizontal shift on toggle`);
      assert.ok(Math.abs(taskToggleCheck.before[key].top - taskToggleCheck.after[key].top) < 0.5, `saved task ${key} icon 0px vertical shift on toggle`);
    }

    // Close edit -> commits task -> note conversion without replaying the conversion morph animation!
    await pressEscape();
    await waitFor(`Boolean(document.querySelector('[data-task="${savedTaskId}"].note:not(.task-editing)'))`, 'task committed as note');
    const taskToNoteMotion = await evaluate(`(() => {
      const card = document.querySelector('[data-task="${savedTaskId}"]');
      const textAnims = card?.querySelector(':scope > .task-text')?.getAnimations().length ?? 0;
      const ghostCheck = Boolean(card?.querySelector(':scope > .task-check'));
      return { textAnims, ghostCheck };
    })()`);
    assert.equal(taskToNoteMotion.textAnims, 0, 'task->note commit does not replay .task-text conversion animation');
    assert.equal(taskToNoteMotion.ghostCheck, false, 'task->note commit does not spawn ghost checkbox fade-out');
    await settle();

    // 3. Saved note invariants: 0px shift on open, NO checkbox flash, unified DOM, no left-edge hover clipping.
    const noteOpenCheck = await evaluate(`(async () => {
      const card = document.querySelector('[data-task="${savedTaskId}"]');
      const rect = el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, bottom: r.bottom, width: r.width }; };
      const titleBefore = rect(card.querySelector('.task-title .task-title-text'));
      const detailsBefore = rect(card.querySelector('.task-text > p.note-text .note-text-lines'));
      card.querySelector('[data-action="note.open"]').click();
      // Immediately check checkbox visibility on the very first frame (no checkbox flash).
      const checkEl = card.querySelector(':scope > .task-check');
      const immediateCheck = checkEl ? {
        opacity: getComputedStyle(checkEl).opacity,
        visibility: getComputedStyle(checkEl).visibility,
        columns: getComputedStyle(card).gridTemplateColumns,
      } : null;
      await new Promise(r => setTimeout(r, 320));
      const titleAfter = rect(card.querySelector('[name="title"]'));
      const detailsAfter = rect(card.querySelector('[name="details"]'));
      const prompt = card.querySelector(':scope > .task-reminder-prompt');
      const promptInner = prompt?.firstElementChild;
      const tools = prompt?.querySelector('.task-edit-tools');
      const checkbox = tools?.querySelector('.checkbox-tool');
      return {
        titleBefore, detailsBefore, titleAfter, detailsAfter, immediateCheck,
        hasUnifiedPrompt: Boolean(prompt && tools),
        promptInnerLeft: promptInner?.getBoundingClientRect().left,
        checkboxRect: checkbox ? rect(checkbox) : null,
      };
    })()`);

    assert.equal(noteOpenCheck.hasUnifiedPrompt, true, 'saved note uses unified .task-reminder-prompt > .task-edit-tools');
    assert.equal(noteOpenCheck.immediateCheck?.opacity, '0', 'note checkbox starts at opacity 0 (no flash)');
    assert.equal(noteOpenCheck.immediateCheck?.visibility, 'hidden', 'note checkbox starts hidden (no flash)');
    assert.ok(noteOpenCheck.immediateCheck?.columns.startsWith('0px '), 'note checkbox column starts at 0px width');
    assert.ok(Math.abs(noteOpenCheck.titleAfter.left - noteOpenCheck.titleBefore.left) < 0.5, 'saved note title 0px horizontal shift on open');
    assert.ok(Math.abs(noteOpenCheck.titleAfter.top - noteOpenCheck.titleBefore.top) < 0.5, 'saved note title 0px vertical shift on open');
    assert.ok(Math.abs(noteOpenCheck.detailsAfter.left - noteOpenCheck.detailsBefore.left) < 0.5, 'saved note details 0px horizontal shift on open');
    assert.ok(Math.abs(noteOpenCheck.detailsAfter.top - noteOpenCheck.detailsBefore.top) < 0.5, 'saved note details 0px vertical shift on open');
    assert.ok(noteOpenCheck.promptInnerLeft <= noteOpenCheck.checkboxRect.left + 0.5, 'no left-edge hover clipping on note toolbar');

    // 4. Toggle checkbox ON while editing saved note: stays in edit mode, expands Add subtask, 0px toolbar shift,
    //    and commits kind change + new subtask on close.
    const noteToggleCheck = await evaluate(`(async () => {
      const card = document.querySelector('[data-task="${savedTaskId}"]');
      const rect = el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top }; };
      const checkbox = card.querySelector('.checkbox-tool');
      const img = card.querySelector('.image-field-add');
      const rem = card.querySelector('.task-inline-reminder');
      const before = {
        title: rect(card.querySelector('[name="title"]')),
        details: rect(card.querySelector('[name="details"]')),
        titlePlaceholder: card.querySelector('[name="title"]').placeholder,
        detailsPlaceholder: card.querySelector('[name="details"]').placeholder,
        titlePlaceholderStyle: getComputedStyle(card.querySelector('[name="title"]'), '::placeholder').fontStyle,
        detailsPlaceholderStyle: getComputedStyle(card.querySelector('[name="details"]'), '::placeholder').fontStyle,
        checkbox: rect(checkbox), img: rect(img), rem: rect(rem),
      };
      checkbox.click();
      await new Promise(r => setTimeout(r, 320));
      const subtasks = card.nextElementSibling?.matches('.task-inline-subtasks') ? card.nextElementSibling : null;
      const subInput = subtasks?.querySelector('textarea');
      if (subInput) {
        subInput.value = 'Converted subtask';
        subInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
      const after = {
        stillEditing: card.classList.contains('task-editing'),
        isNote: card.classList.contains('is-note'),
        subtasksOpen: Boolean(subtasks && !subtasks.inert),
        hasPanelClass: card.classList.contains('task-edit-panel'),
        title: rect(card.querySelector('[name="title"]')),
        details: rect(card.querySelector('[name="details"]')),
        titlePlaceholder: card.querySelector('[name="title"]').placeholder,
        detailsPlaceholder: card.querySelector('[name="details"]').placeholder,
        titlePlaceholderStyle: getComputedStyle(card.querySelector('[name="title"]'), '::placeholder').fontStyle,
        detailsPlaceholderStyle: getComputedStyle(card.querySelector('[name="details"]'), '::placeholder').fontStyle,
        checkbox: rect(checkbox), img: rect(img), rem: rect(rem),
      };
      return { before, after };
    })()`);

    assert.equal(noteToggleCheck.before.titlePlaceholder, 'Title', 'saved note edit starts with Title placeholder');
    assert.equal(noteToggleCheck.before.detailsPlaceholder, 'Note', 'saved note edit starts with Note placeholder');
    assert.equal(noteToggleCheck.before.titlePlaceholderStyle, 'italic', 'saved note title placeholder is italic');
    assert.equal(noteToggleCheck.before.detailsPlaceholderStyle, 'normal', 'saved note details placeholder is upright');
    assert.equal(noteToggleCheck.after.titlePlaceholder, 'Task', 'toggling saved note to task switches title placeholder to Task');
    assert.equal(noteToggleCheck.after.detailsPlaceholder, 'Add description', 'toggling saved note to task switches details placeholder to Add description');
    assert.equal(noteToggleCheck.after.titlePlaceholderStyle, 'normal', 'toggling saved note to task makes title placeholder upright');
    assert.equal(noteToggleCheck.after.detailsPlaceholderStyle, 'italic', 'toggling saved note to task makes details placeholder italic');

    assert.equal(noteToggleCheck.after.stillEditing, true, 'toggling checkbox on saved note stays in edit mode');
    assert.equal(noteToggleCheck.after.isNote, false, 'toggling checkbox on removes .is-note');
    assert.equal(noteToggleCheck.after.subtasksOpen, true, 'toggling checkbox on expands .task-inline-subtasks');
    assert.equal(noteToggleCheck.after.hasPanelClass, true, 'adds .task-edit-panel for smooth subtask border');
    assert.ok(noteToggleCheck.after.details.left > noteToggleCheck.before.details.left + 15, 'description indents under checkbox');
    assert.ok(Math.abs(noteToggleCheck.after.title.left - noteToggleCheck.after.details.left) < 0.5, 'title and description stay aligned when indented');
    for (const key of ['checkbox', 'img', 'rem']) {
      assert.ok(Math.abs(noteToggleCheck.before[key].left - noteToggleCheck.after[key].left) < 0.5, `saved note ${key} icon 0px horizontal shift on toggle`);
      assert.ok(Math.abs(noteToggleCheck.before[key].top - noteToggleCheck.after[key].top) < 0.5, `saved note ${key} icon 0px vertical shift on toggle`);
    }

    // Close edit -> commits note -> task conversion AND saves the new subtask without replaying the morph animation!
    await pressEscape();
    await waitFor(`Boolean(document.querySelector('[data-task="${savedTaskId}"]:not(.note):not(.task-editing)'))`, 'note committed back to task');
    const noteToTaskMotion = await evaluate(`(() => {
      const card = document.querySelector('[data-task="${savedTaskId}"]');
      const textAnims = card?.querySelector(':scope > .task-text')?.getAnimations().length ?? 0;
      const checkAnims = card?.querySelector(':scope > .task-check')?.getAnimations().length ?? 0;
      return { textAnims, checkAnims };
    })()`);
    assert.equal(noteToTaskMotion.textAnims, 0, 'note->task commit does not replay .task-text conversion animation');
    assert.equal(noteToTaskMotion.checkAnims, 0, 'note->task commit does not replay .task-check fade-in animation');
    await waitFor(`Boolean([...document.querySelectorAll('[data-parent-task="${savedTaskId}"]')].some(el => el.textContent.includes('Converted subtask')))`, 'new subtask committed on close');

    // 4b. Completing a subtask and reopening inline edit on its parent renders:
    //     active subtasks → Add subtask → completed subtasks.
    await evaluate(`(() => {
      const sub = [...document.querySelectorAll('[data-parent-task="${savedTaskId}"]')].find(el => el.textContent.includes('Converted subtask'));
      sub.querySelector('[data-action="task.toggle"]').click();
    })()`);
    await waitFor(`!document.querySelector('[data-parent-task="${savedTaskId}"]:not(.completed)')`, 'subtask completed');
    await evaluate(`(() => {
      const card = document.querySelector('[data-task="${savedTaskId}"]');
      card.querySelector('[data-action="task.inline"][data-field="title"]').click();
    })()`);
    await waitFor(`Boolean(document.querySelector('[data-task="${savedTaskId}"]')?.nextElementSibling?.querySelector('.task-done-subtasks:not([hidden]) .task-done-subtask'))`, 'completed subtask shown in inline editor');
    const subtaskOrderCheck = await evaluate(`(() => {
      const card = document.querySelector('[data-task="${savedTaskId}"]');
      const editor = card.nextElementSibling;
      const inputs = editor.querySelector('.task-subtask-inputs');
      const done = editor.querySelector('.task-done-subtasks');
      const inputsRect = inputs.getBoundingClientRect();
      const doneRect = done.getBoundingClientRect();
      return {
        order: [...editor.querySelector('.task-subtask-editor').children].map(el => el.className),
        inputsBottom: inputsRect.bottom,
        doneTop: doneRect.top,
        doneText: done.textContent.trim(),
      };
    })()`);
    assert.deepEqual(subtaskOrderCheck.order, ['task-text task-subtask-inputs', 'task-done-subtasks'], 'Add subtask precedes completed subtasks in DOM');
    assert.ok(subtaskOrderCheck.inputsBottom <= subtaskOrderCheck.doneTop + 1, 'Add subtask sits visually above completed subtasks');
    assert.equal(subtaskOrderCheck.doneText, 'Converted subtask');
    await pressEscape();
    await waitFor(`!document.querySelector('[data-task="${savedTaskId}"].task-editing')`, 'inline edit closed after subtask order check');

    // 5. Title-only note without description or images moves its title into description on save so reopening leaves
    //    Title empty; adding a title later promotes the card to bold heading + description.
    const addBtnClicked = await evaluate(`(() => {
      const btn = document.querySelector('.list-head > .task-add-button');
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    assert.equal(addBtnClicked, true, 'add button clicked for title-only note');
    await waitFor(`Boolean(document.querySelector('.task-draft [name="title"]'))`, 'draft opened for title-only note');
    const titleOnlyNoteId = await evaluate(`(async () => {
      const draft = document.querySelector('.task-draft');
      const checkbox = draft.querySelector('.checkbox-tool');
      if (checkbox.getAttribute('aria-pressed') === 'true') checkbox.click();
      const title = draft.querySelector('[name="title"]');
      title.value = 'Quick title-only note';
      title.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    assert.equal(titleOnlyNoteId, true);
    await pressEscape();
    await waitFor(`Boolean([...document.querySelectorAll('.task.note:not(.note-editing)')].find(el => el.textContent.includes('Quick title-only note')))`, 'title-only note saved');
    const titleOnlyStyle = await evaluate(`(() => {
      const card = [...document.querySelectorAll('.task.note:not(.note-editing)')].find(el => el.textContent.includes('Quick title-only note'));
      const body = card.querySelector('.task-title > p.task-field.note-text');
      const cs = getComputedStyle(body);
      const cardCs = getComputedStyle(card);
      return {
        id: card.dataset.task,
        hasH3: Boolean(card.querySelector('.task-title > h3.task-field')),
        fontWeight: cs.fontWeight,
        fontSize: cs.fontSize,
        lineHeight: cs.lineHeight,
        detailLineHeight: cardCs.getPropertyValue('--task-detail-line-height').trim(),
      };
    })()`);
    assert.equal(titleOnlyStyle.hasH3, false, 'title-only note saved into description has no h3 heading');
    assert.equal(titleOnlyStyle.fontWeight, '400', 'demoted note uses regular font weight');
    assert.equal(titleOnlyStyle.lineHeight, titleOnlyStyle.detailLineHeight, 'demoted note uses description line-height');

    // Reopen the note: Title is empty and the text is in Description; add a Title and save -> bold heading + description.
    await evaluate(`document.querySelector('[data-task="${titleOnlyStyle.id}"] [data-action="note.open"]').click()`);
    await waitFor(`Boolean(document.querySelector('[data-task="${titleOnlyStyle.id}"].note-editing [name="title"]'))`, 'demoted note opened for edit');
    const reopenedFields = await evaluate(`(() => {
      const title = document.querySelector('[data-task="${titleOnlyStyle.id}"] [name="title"]');
      const details = document.querySelector('[data-task="${titleOnlyStyle.id}"] [name="details"]');
      const before = { title: title.value, details: details.value };
      title.value = 'Actual heading';
      title.dispatchEvent(new Event('input', { bubbles: true }));
      return before;
    })()`);
    assert.equal(reopenedFields.title, '', 'reopened note has empty Title field');
    assert.equal(reopenedFields.details, 'Quick title-only note', 'reopened note has original text in Description');
    await pressEscape();
    await waitFor(`Boolean(document.querySelector('[data-task="${titleOnlyStyle.id}"].note:not(.note-editing) .task-title > h3.task-field'))`, 'note saved with heading');
    const withDetailsStyle = await evaluate(`(() => {
      const card = document.querySelector('[data-task="${titleOnlyStyle.id}"]');
      const h3 = card.querySelector('.task-title > h3.task-field');
      const cs = getComputedStyle(h3);
      const cardCs = getComputedStyle(card);
      return {
        fontWeight: cs.fontWeight,
        fontSize: cs.fontSize,
        lineHeight: cs.lineHeight,
        titleLineHeight: cardCs.getPropertyValue('--task-title-line-height').trim(),
      };
    })()`);
    assert.equal(withDetailsStyle.fontWeight, '700', 'note with heading and description uses bold title weight');
    assert.equal(withDetailsStyle.lineHeight, withDetailsStyle.titleLineHeight, 'note with heading uses title line-height');
    assert.equal(titleOnlyStyle.fontSize, withDetailsStyle.fontSize, 'untitled note and titled note share task-title font-size');

    // Another tab deletes the task being edited while the reminder picker is open, and then the page is hidden, which
    // saves the open edit. The edit says the item is gone rather than failing on the missing task.
    await evaluate(`document.querySelector('.list .task-add-button').click()`);
    await waitFor('Boolean(document.querySelector(".task-draft:not([inert]) [name=title]"))', 'draft open for the deleted task');
    await evaluate(`(() => {
      const checkbox = document.querySelector('.task-draft .checkbox-tool');
      if (checkbox.getAttribute('aria-pressed') !== 'true') checkbox.click();
      const title = document.querySelector('.task-draft [name="title"]');
      title.value = 'Deleted elsewhere';
      title.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await pressEscape();
    await waitFor('!document.querySelector(".task-draft")', 'draft for the deleted task saved');
    await settle();
    const deletedElsewhere = await evaluate(`(async () => {
      const card = [...document.querySelectorAll('[data-task]')].find(el => el.textContent.includes('Deleted elsewhere'));
      const id = card.dataset.task;
      card.querySelector('[data-field="title"]').click();
      await new Promise(r => setTimeout(r, 320));
      const reminder = card.querySelector('.task-inline-reminder');
      reminder.focus();
      reminder.click();
      const pickerOpen = Boolean(document.querySelector('.reminder-picker[open]'));
      const title = card.querySelector('[name="title"]');
      title.value = 'Changed here';
      title.dispatchEvent(new Event('input', { bubbles: true }));
      const saved = JSON.parse(localStorage.getItem('still.local.v1'));
      for (const category of saved.categories) {
        for (const list of category.lists) list.tasks = list.tasks.filter(task => task.id !== id);
      }
      localStorage.setItem('still.local.v1', JSON.stringify(saved));
      window.dispatchEvent(new Event('pagehide'));
      return { pickerOpen, error: card.querySelector('.inline-edit-error')?.textContent ?? null };
    })()`);
    assert.equal(deletedElsewhere.pickerOpen, true, 'reminder picker opened from the edit');
    assert.match(deletedElsewhere.error ?? '', /deleted in another tab/, 'the edit says the task was deleted in another tab');

    // Leaving that edit asks whether to discard it, as for any refused change, rather than staying open for good.
    await evaluate(`document.querySelector('.reminder-picker [data-reminder="cancel"]').click()`);
    await waitFor('!document.querySelector(".reminder-picker")', 'reminder picker closed');
    await evaluate(`document.querySelector('.task-editing [name="title"]').focus()`);
    await pressEscape();
    await waitFor('Boolean(document.querySelector(".draft-discard-confirmation[open]"))', 'asked to discard the edit of the deleted task');
    await evaluate(`document.querySelector('.draft-discard-confirmation .danger-text').click()`);
    await waitFor('!document.querySelector(".task-editing")', 'edit of the deleted task closed');
    await waitFor(`![...document.querySelectorAll('[data-task]')].some(el => /Deleted elsewhere|Changed here/.test(el.textContent))`, 'deleted task gone from the board');

    // A draft saved as the page was hidden, and then deleted by another tab, closes when it is left.
    await evaluate(`document.querySelector('.list .task-add-button').click()`);
    await waitFor('Boolean(document.querySelector(".task-draft:not([inert]) [name=title]"))', 'draft open to be deleted elsewhere');
    await settle();
    const deletedDraft = await evaluate(`(async () => {
      const draft = document.querySelector('.task-draft');
      const type = value => {
        const title = draft.querySelector('[name="title"]');
        title.value = value;
        title.dispatchEvent(new Event('input', { bubbles: true }));
      };
      type('Draft deleted elsewhere');
      const reminder = draft.querySelector('.task-inline-reminder');
      reminder.focus();
      reminder.click();
      window.dispatchEvent(new Event('pagehide'));
      const saved = JSON.parse(localStorage.getItem('still.local.v1'));
      let removed = 0;
      for (const category of saved.categories) {
        for (const list of category.lists) {
          list.tasks = list.tasks.filter(task => task.title !== 'Draft deleted elsewhere' || !++removed);
        }
      }
      localStorage.setItem('still.local.v1', JSON.stringify(saved));
      document.querySelector('.reminder-picker [data-reminder="cancel"]').click();
      type('Draft typed in again');
      draft.querySelector('[name="title"]').focus();
      return removed;
    })()`);
    assert.equal(deletedDraft, 1, 'the open draft was saved as the page was hidden');
    await pressEscape();
    await waitFor('!document.querySelector(".task-draft")', 'draft deleted elsewhere closed');

    // Clicking outside a dialog with something typed in it asks before discarding, as Escape does.
    await evaluate(`document.querySelector('#desktop-category-add').click()`);
    await waitFor(`document.querySelector('#category-title')?.isConnected`, 'new category dialog');
    const outside = JSON.parse(await evaluate(`(() => {
      const input = document.querySelector('#category-title');
      input.value = 'Half-typed';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const { right, top } = input.closest('dialog').getBoundingClientRect();
      return JSON.stringify({ x: Math.round((right + innerWidth) / 2), y: Math.round(top / 2) });
    })()`));
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, ...outside, button: 'left', clickCount: 1 });
    }
    await waitFor(`document.querySelector('.discard-confirmation')?.open || !document.querySelector('#category-title')?.closest('dialog').open`, 'click outside handled');
    assert.equal(await evaluate(`document.querySelector('.discard-confirmation')?.open === true && document.querySelector('#category-title').value`), 'Half-typed');

    assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`);
  } finally {
    if (ws && ws.readyState === WebSocket.OPEN) ws.close();
    if (chrome && chrome.exitCode === null) {
      const exited = new Promise(resolve => chrome.once('exit', resolve));
      chrome.kill('SIGTERM');
      await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3_000))]);
      if (chrome.exitCode === null) chrome.kill('SIGKILL');
    }
    if (server) {
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(resolve));
    }
    await rm(outDir, { recursive: true, force: true });
    await rm(profileDir, { recursive: true, force: true, maxRetries: 3 });
  }
});
