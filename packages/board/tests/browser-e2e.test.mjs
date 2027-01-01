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

test('offline web bundle loads, adds/persists/completes a task, and opens Settings in headless Chromium', async t => {
  const chromium = findChromium();
  if (!chromium) {
    t.skip('Chromium not available in this environment');
    return;
  }

  const outDir = await mkdtemp(join(tmpdir(), 'noticas-e2e-dist-'));
  const profileDir = await mkdtemp(join(tmpdir(), 'noticas-e2e-profile-'));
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
      `--user-data-dir=${profileDir}`,
      '--remote-debugging-port=0',
      '--window-size=1280,900',
      'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'], env: chromeEnv });

    const browserWsUrl = await waitForWsUrl(chrome, profileDir);
    const { port: debugPort } = new URL(browserWsUrl);
    const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
    const pageTarget = targets.find(item => item.type === 'page') ?? targets[0];
    assert.ok(pageTarget?.webSocketDebuggerUrl, 'Chromium page target found');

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
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails;
        errors.push(`exception: ${d.text} ${d.exception?.description || ''}`);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        errors.push(`console.error: ${msg.params.args.map(a => a.value ?? a.description ?? '').join(' ')}`);
      }
    });

    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async expression => {
      const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (res.exceptionDetails) throw new Error(res.exceptionDetails.text);
      return res.result?.value;
    };
    const waitFor = async (expression, label) => {
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        if (await evaluate(expression)) return;
        await new Promise(r => setTimeout(r, 100));
      }
      const html = await evaluate('document.body?.innerHTML?.slice(0, 400) || ""').catch(() => '');
      throw new Error(`Timed out waiting for: ${label}\nErrors: ${errors.join(' | ')}\nHTML: ${html}`);
    };

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Page.navigate', { url });

    // 1. Wait for board and CSS styles
    await waitFor('Boolean(document.querySelector(".list") && document.querySelector(".task"))', 'board render');
    const styleCheck = await evaluate(`(() => {
      const list = document.querySelector('.list');
      const rect = list.getBoundingClientRect();
      return { width: rect.width, height: rect.height, font: getComputedStyle(document.body).fontFamily };
    })()`);
    assert.ok(styleCheck.width > 100 && styleCheck.height > 100, 'list renders with bundled CSS layout');

    // 2. Add a task via the first list's Add task button
    await evaluate(`document.querySelector('.list [data-action="task.add"]').click()`);
    await waitFor('Boolean(document.querySelector(".task-draft input, .task-draft textarea"))', 'draft input');
    await evaluate(`(() => {
      const input = document.querySelector('.task-draft input, .task-draft textarea');
      input.focus();
      input.value = 'E2E smoke task';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    })()`);
    await waitFor('document.body.innerText.includes("E2E smoke task")', 'new task rendered');

    // 3. Reload and confirm persistence
    await send('Page.reload', { ignoreCache: true });
    await waitFor('document.body.innerText.includes("E2E smoke task")', 'task persisted across reload');

    // 4. Toggle the task completed
    await evaluate(`(() => {
      const card = [...document.querySelectorAll('.task')].find(el => el.innerText.includes('E2E smoke task'));
      const toggle = card?.querySelector('.task-check input, .task-check');
      if (!toggle) throw new Error('task toggle not found');
      toggle.click();
    })()`);
    await waitFor(`(() => {
      const inActive = [...document.querySelectorAll('.task-list .task')].some(el => (el.textContent || '').includes('E2E smoke task'));
      const toggle = document.querySelector('.completed-toggle');
      return !inActive && Boolean(toggle);
    })()`, 'task marked completed');

    // 5. Category title context menu (desktop and mobile) and inline edit hiding kebab icon
    const rightClickAt = async (x, y) => {
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'right', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'right', clickCount: 1 });
    };
    const pressEscape = async () => {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    };

    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await waitFor('window.innerWidth === 1280 && window.innerHeight === 900 && Boolean(document.querySelector("#category-tabs"))', 'desktop category tabs');
    await evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    // Desktop defaults to horizontal top category tabs.
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('#category-tabs')).flexDirection`), 'row');
    assert.equal(await evaluate(`document.querySelector('#category-tabs').getAttribute('aria-orientation')`), 'horizontal');

    // Right-clicking a category tab opens the category options menu on desktop.
    const tabCenter = await evaluate(`(() => { const r = document.querySelector('.category-tabs .category-tab[aria-selected="true"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await rightClickAt(tabCenter.x, tabCenter.y);
    await waitFor('Boolean(document.querySelector(".popover-menu.category-options-menu"))', 'desktop category tab context menu');
    await pressEscape();
    await waitFor('!document.querySelector(".popover-menu")', 'desktop context menu closed');

    // Switch to vertical sidebar in Settings: top bar hides and Search/Settings live in the sidebar.
    await evaluate(`document.querySelector('.category-navigation > [data-action="settings"]').click()`);
    await waitFor('Boolean(document.querySelector("#category-tabs-picker"))', 'settings category tabs picker');
    await evaluate(`document.querySelector('#category-tabs-picker input[value="side"]').click()`);
    await waitFor(`document.documentElement.dataset.categoryTabs === 'side'`, 'switched to sidebar tabs');
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('#category-tabs')).flexDirection`), 'column');
    assert.equal(await evaluate(`document.querySelector('#category-tabs').getAttribute('aria-orientation')`), 'vertical');
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('#desktop-sidebar-settings')).display`), 'flex');
    await evaluate(`document.querySelector('#category-tabs-picker input[value="top"]').click()`);
    await waitFor(`!document.documentElement.dataset.categoryTabs`, 'switched back to top tabs');
    await pressEscape();
    await waitFor('!document.querySelector("#editor")?.open', 'settings closed');

    // 5a. List kebab icons hide at rest and show on mouse hover
    const moveMouse = (x, y) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await moveMouse(1260, 880);
    await waitFor(
      `document.documentElement.classList.contains('mouse-hover')`
      + ` && getComputedStyle(document.querySelector('.list > .list-head > [data-action="list.menu"]')).opacity === '0'`,
      'list kebab icon hidden when not hovered'
    );
    const listRect = await evaluate(`(() => { const r = document.querySelector('.list').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await moveMouse(listRect.x, listRect.y);
    await waitFor(
      `getComputedStyle(document.querySelector('.list > .list-head > [data-action="list.menu"]')).opacity === '1'`,
      'list kebab icon visible on list hover'
    );
    const listTitleCenter = await evaluate(`(() => { const r = document.querySelector('.list > .list-head [data-drag]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await evaluate(`window.__listDropMinOpacity = 1;`);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: listTitleCenter.x, y: listTitleCenter.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: listTitleCenter.x + 16, y: listTitleCenter.y, buttons: 1 });
    await waitFor(`document.body.classList.contains('has-list-drag-ghost')`, 'list drag ghost active');
    await evaluate(`(() => {
      window.__watchListDrop = () => {
        const btn = document.querySelector('.list > .list-head > [data-action="list.menu"]');
        if (!document.body.classList.contains('has-list-drag-ghost') && btn) {
          window.__listDropMinOpacity = Math.min(window.__listDropMinOpacity, parseFloat(getComputedStyle(btn).opacity));
        }
        if (window.__watchListDropActive) requestAnimationFrame(window.__watchListDrop);
      };
      window.__watchListDropActive = true;
      requestAnimationFrame(window.__watchListDrop);
    })()`);
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: listTitleCenter.x + 16, y: listTitleCenter.y, button: 'left', clickCount: 1 });
    await waitFor(`!document.body.classList.contains('has-list-drag-ghost')`, 'list drag ghost removed');
    await evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => { window.__watchListDropActive = false; r(); })))');
    assert.equal(await evaluate(`window.__listDropMinOpacity`), 1, 'list kebab icon stays at opacity 1 on drop');

    // 5b. Drag an image to another card while inline-editing a note, then back while inline-editing a task
    const dragMouse = async (from, to) => {
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + 12, y: from.y, buttons: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: to.x, y: to.y, buttons: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1 });
    };
    const settleAnimations = () => evaluate(`(async () => {
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const finite = document.getAnimations({ subtree: true }).filter(anim => {
        const timing = anim.effect?.getComputedTiming?.();
        return anim.playState === 'running' && timing && Number.isFinite(timing.endTime);
      });
      await Promise.allSettled(finite.map(anim => anim.finished));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    })()`);
    const pairCenters = (fromSelector, toSelector) => evaluate(`(() => {
      const from = document.querySelector(${JSON.stringify(fromSelector)});
      const to = document.querySelector(${JSON.stringify(toSelector)});
      if (!from || !to) return null;
      const visibleCenter = el => {
        const r = el.getBoundingClientRect();
        const body = el.closest('.list-body')?.getBoundingClientRect();
        const top = body ? Math.max(r.top, body.top + 4) : r.top;
        const bottom = body ? Math.min(r.bottom, body.bottom - 4) : r.bottom;
        return { x: r.left + r.width / 2, y: (top + bottom) / 2 };
      };
      return { from: visibleCenter(from), to: visibleCenter(to) };
    })()`);
    const ids = await evaluate(`(() => {
      const cards = [...document.querySelectorAll('[data-task]')];
      const note = cards.find(el => el.classList.contains('note') && el.querySelector('.task-image[data-image-id]'));
      const otherNote = cards.find(el => el.classList.contains('note') && el !== note);
      const task = cards.find(el => !el.classList.contains('note') && (el.textContent || '').includes('Order flowers'));
      return {
        noteId: note?.dataset.task ?? null,
        otherNoteId: otherNote?.dataset.task ?? null,
        taskId: task?.dataset.task ?? null,
        imageId: note?.querySelector('.task-image[data-image-id]')?.dataset.imageId ?? null,
      };
    })()`);
    assert.ok(ids.noteId && ids.otherNoteId && ids.taskId && ids.imageId, 'starter notes and target task found');

    // Open the note inline and drag its image onto the task while keeping the note edit open.
    await evaluate(`document.querySelector('[data-task="${ids.noteId}"] [data-action="note.open"]').click()`);
    await waitFor(`Boolean(document.querySelector('[data-task="${ids.noteId}"].note-editing .task-image[data-image-id="${ids.imageId}"]'))`, 'note inline editing with image');
    await settleAnimations();
    const noteToTask = await pairCenters(`[data-task="${ids.noteId}"] .task-image[data-image-id="${ids.imageId}"]`, `[data-task="${ids.taskId}"]`);
    assert.ok(noteToTask, 'note image and task coordinates found');
    await dragMouse(noteToTask.from, noteToTask.to);
    await waitFor(`Boolean(document.querySelector('[data-task="${ids.taskId}"] .task-image[data-image-id="${ids.imageId}"]'))`, 'image moved from edited note to task');
    const afterNoteDrag = await evaluate(`(() => {
      const note = document.querySelector('[data-task="${ids.noteId}"]');
      return {
        stillEditing: Boolean(note?.classList.contains('note-editing')),
        focusedInNote: Boolean(note?.contains(document.activeElement) && document.activeElement?.tagName === 'TEXTAREA'),
        noteHasImage: Boolean(note?.querySelector('.task-image[data-image-id="${ids.imageId}"]')),
      };
    })()`);
    assert.deepEqual(afterNoteDrag, { stillEditing: true, focusedInNote: true, noteHasImage: false });
    await pressEscape();
    await waitFor(`!document.querySelector('[data-task="${ids.noteId}"].note-editing')`, 'note inline edit closed');

    // Closed task cards do not show remove buttons on attached images.
    const closedHasRemove = await evaluate(`Boolean(document.querySelector('[data-task="${ids.taskId}"] .task-image-remove'))`);
    assert.equal(closedHasRemove, false);

    // Open the task inline: attached images show a remove button on their top right without opening the viewer.
    await evaluate(`document.querySelector('[data-task="${ids.taskId}"] [data-field="title"]').click()`);
    await waitFor(`Boolean(document.querySelector('[data-task="${ids.taskId}"].task-editing .task-image-remove[data-remove-image="${ids.imageId}"]'))`, 'task inline editing with image remove button');
    await settleAnimations();
    const removeRect = await evaluate(`(() => {
      const tile = document.querySelector('[data-task="${ids.taskId}"] .task-image[data-image-id="${ids.imageId}"]')?.getBoundingClientRect();
      const btn = document.querySelector('[data-task="${ids.taskId}"] .task-image-remove[data-remove-image="${ids.imageId}"]')?.getBoundingClientRect();
      if (!tile || !btn) return null;
      return {
        visible: btn.width > 0 && btn.height > 0,
        atTop: Math.abs(btn.top - tile.top) <= 12,
        atRight: Math.abs(tile.right - btn.right) <= 12,
      };
    })()`);
    assert.deepEqual(removeRect, { visible: true, atTop: true, atRight: true });

    // Clicking the remove button deletes the image directly without opening the viewer, and keeps the edit open.
    await evaluate(`document.querySelector('[data-task="${ids.taskId}"] .task-image-remove[data-remove-image="${ids.imageId}"]').click()`);
    await waitFor(`!document.querySelector('[data-task="${ids.taskId}"] .task-image[data-image-id="${ids.imageId}"]')`, 'task image removed inline');
    const afterInlineRemove = await evaluate(`(() => {
      const task = document.querySelector('[data-task="${ids.taskId}"]');
      return {
        stillEditing: Boolean(task?.classList.contains('task-editing')),
        focusedInTask: Boolean(task?.contains(document.activeElement) && document.activeElement?.tagName === 'TEXTAREA'),
        viewerOpen: Boolean(document.querySelector('.image-viewer[open]')),
      };
    })()`);
    assert.deepEqual(afterInlineRemove, { stillEditing: true, focusedInTask: true, viewerOpen: false });

    // Undo restores the image with its remove button while the task edit is still open.
    await waitFor(`Boolean(document.querySelector('[data-action="image.undo-remove"]'))`, 'undo remove image banner');
    await evaluate(`document.querySelector('[data-action="image.undo-remove"]').click()`);
    await waitFor(`Boolean(document.querySelector('[data-task="${ids.taskId}"].task-editing .task-image-remove[data-remove-image="${ids.imageId}"]'))`, 'task image restored with remove button');
    await settleAnimations();

    // Drag the image onto a note in another list while keeping the task edit open.
    const taskToNote = await pairCenters(`[data-task="${ids.taskId}"] .task-image[data-image-id="${ids.imageId}"]`, `[data-task="${ids.otherNoteId}"]`);
    assert.ok(taskToNote, 'task image and note coordinates found');
    await dragMouse(taskToNote.from, taskToNote.to);
    await waitFor(`Boolean(document.querySelector('[data-task="${ids.otherNoteId}"] .task-image[data-image-id="${ids.imageId}"]'))`, 'image moved from edited task to note');
    const afterTaskDrag = await evaluate(`(() => {
      const task = document.querySelector('[data-task="${ids.taskId}"]');
      return {
        stillEditing: Boolean(task?.classList.contains('task-editing')),
        focusedInTask: Boolean(task?.contains(document.activeElement) && document.activeElement?.tagName === 'TEXTAREA'),
        taskHasImage: Boolean(task?.querySelector('.task-image[data-image-id="${ids.imageId}"]')),
      };
    })()`);
    assert.deepEqual(afterTaskDrag, { stillEditing: true, focusedInTask: true, taskHasImage: false });
    await pressEscape();
    await waitFor(`!document.querySelector('[data-task="${ids.taskId}"].task-editing')`, 'task inline edit closed');

    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await waitFor('window.innerWidth === 390 && window.innerHeight === 844 && Boolean(document.querySelector("#category-heading"))', 'mobile category header');
    await evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    await evaluate(`document.querySelector('#category-menu').click()`);
    await waitFor('Boolean(document.querySelector(".popover-menu.category-options-menu"))', 'mobile category menu');
    const mobileKebabItems = await evaluate(`[...document.querySelectorAll('.popover-menu [role^="menuitem"]')].map(el => el.dataset.action)`);
    await pressEscape();
    await waitFor('!document.querySelector(".popover-menu")', 'mobile category menu closed');

    const mobileCenter = await evaluate(`(() => { const r = document.querySelector('#category-heading').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await rightClickAt(mobileCenter.x, mobileCenter.y);
    await waitFor('Boolean(document.querySelector(".popover-menu.category-options-menu"))', 'mobile category title context menu');
    const mobileContextItems = await evaluate(`[...document.querySelectorAll('.popover-menu [role^="menuitem"]')].map(el => el.dataset.action)`);
    assert.deepEqual(mobileContextItems, mobileKebabItems, 'mobile right-click matches category menu');
    await pressEscape();
    await waitFor('!document.querySelector(".popover-menu")', 'mobile context menu closed');

    // 5b. Mobile: moving the first list to a new category stays in the current category, and Undo puts it back at position 0.
    const mobileMoveSetup = await evaluate(`(() => {
      const catHeading = document.querySelector('#category-heading')?.textContent?.trim() || '';
      const listIds = [...document.querySelectorAll('#category-panel .list-tabs .list-tab')].map(el => el.dataset.id);
      const firstTab = document.querySelector('#category-panel .list-tabs .list-tab');
      if (firstTab && !firstTab.hasAttribute('aria-current')) firstTab.click();
      return { catHeading, listIds, movedListId: listIds[0] };
    })()`);
    assert.ok(mobileMoveSetup.listIds.length >= 2, 'initial category has multiple lists on mobile');
    await waitFor(`document.querySelector('#category-panel .list-tabs .list-tab[aria-current]')?.dataset.id === '${mobileMoveSetup.movedListId}'`, 'first list active on mobile');
    await settleAnimations();
    await evaluate(`document.querySelector('#category-panel .list-tabs .list-tab[aria-current]').click()`);
    await waitFor('Boolean(document.querySelector(".popover-menu [data-action=\\"list.move-picker\\"]"))', 'mobile list options menu');
    await evaluate(`document.querySelector('.popover-menu [data-action="list.move-picker"]').click()`);
    await waitFor('Boolean(document.querySelector(".popover-menu.category-picker-menu [data-action=\\"list.move-to-category\\"]"))', 'mobile move-to-category picker');
    const mobileDestName = await evaluate(`(() => {
      const btn = document.querySelector('.popover-menu.category-picker-menu [data-action="list.move-to-category"]');
      const name = btn?.textContent?.trim() || '';
      btn?.click();
      return name;
    })()`);
    assert.ok(mobileDestName && mobileDestName !== mobileMoveSetup.catHeading, 'picked different destination category on mobile');
    await waitFor(
      `document.querySelector('#category-heading')?.textContent?.trim() === ${JSON.stringify(mobileMoveSetup.catHeading)}`
      + ` && !document.querySelector('#category-panel .list-tabs .list-tab[data-id="${mobileMoveSetup.movedListId}"]')`
      + ` && Boolean(document.querySelector('[data-action="list.undo-move"]'))`,
      'mobile stayed in current category after moving list and showed Undo toast',
    );
    await evaluate(`document.querySelector('[data-action="list.undo-move"]').click()`);
    await waitFor(
      `JSON.stringify([...document.querySelectorAll('#category-panel .list-tabs .list-tab')].map(el => el.dataset.id)) === ${JSON.stringify(JSON.stringify(mobileMoveSetup.listIds))}`,
      'mobile Undo restored list to original index 0',
    );
    assert.equal(
      await evaluate(`document.querySelector('#category-heading')?.textContent?.trim()`),
      mobileMoveSetup.catHeading,
      'mobile stayed in original category after Undo',
    );

    await send('Emulation.clearDeviceMetricsOverride');
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await waitFor('window.innerWidth === 1280 && Boolean(document.querySelector(".category-tabs .category-tab[aria-selected=\\"false\\"]"))', 'desktop category tabs ready');
    await settleAnimations();

    // 5c. Desktop: dragging the first list onto another category tab and undoing (toast + Ctrl+Z) restores index 0.
    const desktopBeforeLists = await evaluate(`[...document.querySelectorAll('#board > .list')].map(el => el.dataset.list)`);
    assert.ok(desktopBeforeLists.length >= 2, 'desktop category has multiple lists');
    const dragCoords = await evaluate(`(() => {
      const handle = document.querySelector('#board > .list [data-drag]');
      const destTab = document.querySelector('.category-tabs .category-tab[aria-selected="false"]');
      if (!handle || !destTab) return null;
      const hr = handle.getBoundingClientRect();
      const tr = destTab.getBoundingClientRect();
      return {
        from: { x: hr.left + hr.width / 2, y: hr.top + hr.height / 2 },
        to: { x: tr.left + tr.width / 2, y: tr.top + tr.height / 2 },
      };
    })()`);
    assert.ok(dragCoords, 'desktop drag handle and destination category tab found');
    await dragMouse(dragCoords.from, dragCoords.to);
    await waitFor('Boolean(document.querySelector("[data-action=\\"list.undo-move\\"]"))', 'desktop list move Undo toast shown');
    await evaluate(`document.querySelector('[data-action="list.undo-move"]').click()`);
    await waitFor(
      `JSON.stringify([...document.querySelectorAll('#board > .list')].map(el => el.dataset.list)) === ${JSON.stringify(JSON.stringify(desktopBeforeLists))}`
      + ` && !document.querySelector('.list-returning, .list-flight-ghost')`,
      'desktop Undo toast restored moved list to index 0',
    );
    await settleAnimations();

    // Repeat and undo with Ctrl+Z on desktop
    await dragMouse(dragCoords.from, dragCoords.to);
    await waitFor('Boolean(document.querySelector("[data-action=\\"list.undo-move\\"]"))', 'second desktop list move Undo toast shown');
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await waitFor(
      `JSON.stringify([...document.querySelectorAll('#board > .list')].map(el => el.dataset.list)) === ${JSON.stringify(JSON.stringify(desktopBeforeLists))}`,
      'desktop Ctrl+Z restored moved list to index 0',
    );
    assert.equal(await evaluate(`Boolean(document.querySelector('#notification [data-action="list.undo-move"]'))`), false, 'Ctrl+Z cleared obsolete Undo toast');

    // 6. Desktop search: Ctrl+Z / Ctrl+Shift+Z while focused on a search result does not undo/redo board changes behind the palette.
    await evaluate(`document.querySelector('.category-actions [data-action="search"]').click()`);
    await waitFor('Boolean(document.querySelector("#task-search:not([inert])"))', 'desktop search open');
    await evaluate(`(() => {
      const input = document.querySelector('#task-search input');
      input.value = 'flowers';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor('document.querySelectorAll("#task-search .search-result").length > 0', 'search results rendered');
    await evaluate(`document.querySelector('#task-search .search-result').focus()`);
    await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`);
    await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    assert.equal(
      await evaluate(`JSON.stringify([...document.querySelectorAll('#board > .list')].map(el => el.dataset.list))`),
      JSON.stringify(desktopBeforeLists),
      'Ctrl+Z / Ctrl+Shift+Z inside desktop search results does not undo/redo board state',
    );
    await pressEscape();
    await waitFor('!document.querySelector("#task-search:not([inert])")', 'desktop search closed');

    // 7. Open and close Settings dialog
    await evaluate(`document.querySelector('[data-action="settings"]').click()`);
    await waitFor('Boolean(document.querySelector("dialog[open]"))', 'Settings dialog open');
    await pressEscape();
    await waitFor('!document.querySelector("dialog[open]")', 'Settings dialog closed');

    assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`);
  } finally {
    if (ws && ws.readyState === WebSocket.OPEN) ws.close();
    if (chrome && chrome.exitCode === null) {
      const exited = new Promise(resolve => chrome.once('exit', resolve));
      chrome.kill('SIGTERM');
      await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3_000))]);
      if (chrome.exitCode === null) chrome.kill('SIGKILL');
    }
    if (server) await new Promise(resolve => server.close(resolve));
    await rm(outDir, { recursive: true, force: true });
    await rm(profileDir, { recursive: true, force: true, maxRetries: 3 });
  }
});
