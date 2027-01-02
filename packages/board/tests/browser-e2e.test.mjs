import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { starterImage, STORAGE_KEY } from '../src/core.js';

const run = promisify(execFile);
const webDir = fileURLToPath(new URL('../../../apps/web', import.meta.url));
const boardSrcDir = fileURLToPath(new URL('../src', import.meta.url));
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

/** @param {import('node:child_process').ChildProcess} proc @param {string} profileDir */
async function waitForWsUrl(proc, profileDir) {
  return new Promise((resolve, reject) => {
    let stderr = '';
    let settled = false;
    /** @param {Error | null} err @param {string} [value] */
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poller);
      if (err) reject(err);
      else resolve(/** @type {string} */ (value));
    };
    const timer = setTimeout(() => finish(new Error(`Chromium DevTools did not start:\n${stderr}`)), 45_000);
    const activePortPath = join(profileDir, 'DevToolsActivePort');
    const poller = setInterval(async () => {
      try {
        const [portLine, pathLine] = (await readFile(activePortPath, 'utf8')).trim().split(/\r?\n/);
        if (portLine && pathLine) finish(null, `ws://127.0.0.1:${portLine}${pathLine}`);
      } catch { /* not written yet */ }
    }, 150);
    proc.stderr?.on('data', chunk => {
      stderr += chunk.toString('utf8');
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) finish(null, match[1]);
    });
    proc.once('exit', code => finish(new Error(`Chromium exited early (${code}):\n${stderr}`)));
  });
}

const chromium = findChromium();

describe('headless Chromium web E2E suite', { skip: !chromium && 'Chromium not available in this environment' }, () => {
  /** @type {string} */
  let outDir;
  /** @type {string} */
  let profileDir;
  /** @type {http.Server | undefined} */
  let server;
  /** @type {import('node:child_process').ChildProcess | undefined} */
  let chrome;
  /** @type {WebSocket | undefined} */
  let ws;
  /** @type {string} */
  let baseUrl;
  let nextId = 1;
  /** @type {Map<number, { resolve: (value: any) => void, reject: (err: Error) => void }>} */
  const pending = new Map();
  /** @type {string[]} */
  const errors = [];

  /** @param {string} method @param {Record<string, any>} [params] */
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    /** @type {WebSocket} */ (ws).send(JSON.stringify({ id, method, params }));
  });

  /** @param {string} expression */
  const evaluate = async expression => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error(`${res.exceptionDetails.text} ${res.exceptionDetails.exception?.description || ''}`.trim());
    }
    return res.result?.value;
  };

  /** @param {string} expression @param {string} label */
  const waitFor = async (expression, label) => {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (await evaluate(expression)) return;
      await new Promise(r => setTimeout(r, 80));
    }
    const html = await evaluate('document.body?.innerHTML?.slice(0, 400) || ""').catch(() => '');
    throw new Error(`Timed out waiting for: ${label}\nErrors: ${errors.join(' | ')}\nHTML: ${html}`);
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

  /** @param {number} x @param {number} y @param {'left' | 'right'} [button] */
  const clickAt = async (x, y, button = 'left') => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1, buttons: button === 'left' ? 1 : 2 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1, buttons: 0 });
  };
  /** @param {number} x @param {number} y */
  const rightClickAt = (x, y) => clickAt(x, y, 'right');
  /** @param {number} x @param {number} y */
  const moveMouse = (x, y) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  /** @param {{ x: number, y: number }} from @param {{ x: number, y: number }} to */
  const dragMouse = async (from, to) => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1, buttons: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + 12, y: from.y, buttons: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: to.x, y: to.y, buttons: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1, buttons: 0 });
  };
  /** @param {string} key @param {string} [code] @param {number} [modifiers] @param {number} [vk] */
  const pressKey = async (key, code = key, modifiers = 0, vk = 0) => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, modifiers, windowsVirtualKeyCode: vk });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers, windowsVirtualKeyCode: vk });
  };
  const pressEscape = () => pressKey('Escape', 'Escape', 0, 27);

  /** @param {{ width?: number, height?: number, dpr?: number, mobile?: boolean }} [viewport] */
  const resetBoard = async ({ width = 1280, height = 900, dpr = 1, mobile = false } = {}) => {
    errors.length = 0;
    await send('Emulation.clearDeviceMetricsOverride');
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile });
    await send('Page.navigate', { url: `${baseUrl}/` });
    await waitFor('Boolean(document.querySelector(".list") && document.querySelector(".task"))', 'board ready for reset');
    await evaluate('localStorage.clear(); sessionStorage.clear();');
    await send('Page.reload', { ignoreCache: true });
    await waitFor('Boolean(document.querySelector(".list") && document.querySelector(".task"))', 'fresh board render');
    await settleAnimations();
  };

  before(async () => {
    outDir = await mkdtemp(join(tmpdir(), 'noticas-e2e-dist-'));
    profileDir = await mkdtemp(join(tmpdir(), 'noticas-e2e-profile-'));

    await run(process.execPath, [buildScript], {
      cwd: webDir,
      env: { ...process.env, NOTICAS_OUT_DIR: outDir },
    });

    // Bundle a welcome-onboarding harness sharing the exact built CSS for real-browser testing of welcome.js.
    await esbuild.build({
      stdin: {
        contents: `
          import { initializeTheme } from './theme.js';
          import { initialState } from './core.js';
          import { createWelcomeFlow } from './welcome.js';
          initializeTheme();
          const ownerId = 'e2e-welcome-user';
          const state = initialState(ownerId);
          window.__welcomeEvents = [];
          const flow = createWelcomeFlow({
            owner: () => ownerId,
            canShow: () => true,
            state: () => state,
            openGoogleTasks: callbacks => {
              window.__welcomeEvents.push('openGoogleTasks');
              window.__importCallbacks = callbacks;
            },
            openGoogleKeep: callbacks => {
              window.__welcomeEvents.push('openGoogleKeep');
              window.__importCallbacks = callbacks;
            },
            onClose: () => {
              window.__welcomeEvents.push('onClose');
              document.querySelector('#board')?.focus({ preventScroll: true });
            },
          });
          window.__welcomeFlow = flow;
          flow.maybeOpen();
        `,
        resolveDir: boardSrcDir,
        loader: 'js',
      },
      bundle: true,
      format: 'esm',
      outfile: join(outDir, 'welcome-harness.js'),
    });
    const indexHtml = await readFile(join(outDir, 'index.html'), 'utf8');
    const cssMatch = indexHtml.match(/href="([^"]+\.css)"/);
    await writeFile(join(outDir, 'welcome-harness.html'), `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="stylesheet" href="${cssMatch ? cssMatch[1] : './styles.css'}">
</head>
<body>
  <div id="board" tabindex="0"></div>
  <script type="module" src="./welcome-harness.js"></script>
</body>
</html>`);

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
    await new Promise(resolve => server?.listen(0, '127.0.0.1', () => resolve(undefined)));
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
    baseUrl = `http://127.0.0.1:${port}`;

    const chromeEnv = { ...process.env };
    delete chromeEnv.DBUS_SESSION_BUS_ADDRESS;
    delete chromeEnv.DBUS_SYSTEM_BUS_ADDRESS;

    chrome = spawn(/** @type {string} */ (chromium), [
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
    const pageTarget = targets.find((/** @type {{ type?: string }} */ item) => item.type === 'page') ?? targets[0];
    assert.ok(pageTarget?.webSocketDebuggerUrl, 'Chromium page target found');

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws?.addEventListener('open', resolve, { once: true });
      ws?.addEventListener('error', reject, { once: true });
    });
    ws.addEventListener('message', event => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = /** @type {{ resolve: (v: any) => void, reject: (e: Error) => void }} */ (pending.get(msg.id));
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails;
        errors.push(`exception: ${d.text} ${d.exception?.description || ''}`);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        errors.push(`console.error: ${msg.params.args.map((/** @type {{ value?: any, description?: string }} */ a) => a.value ?? a.description ?? '').join(' ')}`);
      }
    });

    await send('Page.enable');
    await send('Runtime.enable');
  });

  after(async () => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.close();
    if (chrome && chrome.exitCode === null) {
      const exited = new Promise(resolve => chrome?.once('exit', resolve));
      chrome.kill('SIGTERM');
      await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3_000))]);
      if (chrome.exitCode === null) chrome.kill('SIGKILL');
    }
    if (server) await new Promise(resolve => server?.close(() => resolve(undefined)));
    if (outDir) await rm(outDir, { recursive: true, force: true });
    if (profileDir) await rm(profileDir, { recursive: true, force: true, maxRetries: 3 });
  });

  test('offline web bundle loads, persists tasks, handles inline image drag/remove, and moves lists with Undo', async () => {
    await resetBoard();

    // 1. Wait for board and CSS styles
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

    // 5a. List kebab icons hide at rest, show on mouse hover, and stay visible on drop
    await moveMouse(1260, 880);
    await waitFor(
      `document.documentElement.classList.contains('mouse-hover')`
      + ` && getComputedStyle(document.querySelector('.list > .list-head > [data-action="list.menu"]')).opacity === '0'`,
      'list kebab icon hidden when not hovered',
    );
    const listRect = await evaluate(`(() => { const r = document.querySelector('.list').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await moveMouse(listRect.x, listRect.y);
    await waitFor(
      `getComputedStyle(document.querySelector('.list > .list-head > [data-action="list.menu"]')).opacity === '1'`,
      'list kebab icon visible on list hover',
    );
    const listTitleCenter = await evaluate(`(() => { const r = document.querySelector('.list > .list-head [data-drag]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await evaluate(`window.__listDropMinOpacity = 1;`);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: listTitleCenter.x, y: listTitleCenter.y, button: 'left', clickCount: 1, buttons: 1 });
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
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: listTitleCenter.x + 16, y: listTitleCenter.y, button: 'left', clickCount: 1, buttons: 0 });
    await waitFor(`!document.body.classList.contains('has-list-drag-ghost')`, 'list drag ghost removed');
    await evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => { window.__watchListDropActive = false; r(); })))');
    assert.equal(await evaluate(`window.__listDropMinOpacity`), 1, 'list kebab icon stays at opacity 1 on drop');

    // 5b. Drag an image to another card while inline-editing a note, then remove/undo and drag while inline-editing a task
    /** @param {string} fromSelector @param {string} toSelector */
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
    // Seed an image on the starter note plus a second note and plain task in the adjacent list so inline image drag/remove is tested explicitly.
    const testImage = starterImage();
    await evaluate(`(() => {
      const state = JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE_KEY)}));
      const list = state.categories[0].lists[0];
      const secondList = state.categories[0].lists[1];
      const note = list.tasks.find(item => item.kind === 'note');
      note.images = [${JSON.stringify(testImage)}];
      secondList.tasks.push(
        { id: 'e2e-target-task', title: 'Target task for image', details: '', done: false },
        { id: 'e2e-second-note', kind: 'note', title: 'Second note', details: 'Drop target', done: false },
      );
      localStorage.setItem(${JSON.stringify(STORAGE_KEY)}, JSON.stringify(state));
    })()`);
    await send('Page.reload', { ignoreCache: true });
    await waitFor(`Boolean(document.querySelector('.note .task-image[data-image-id="${testImage.id}"]'))`, 'seeded note image rendered');
    await settleAnimations();

    const ids = await evaluate(`(() => {
      const cards = [...document.querySelectorAll('[data-task]')];
      const note = cards.find(el => el.classList.contains('note') && el.querySelector('.task-image[data-image-id]'));
      const otherNote = cards.find(el => el.classList.contains('note') && el !== note);
      const task = cards.find(el => !el.classList.contains('note') && (el.textContent || '').includes('Target task for image'));
      return {
        noteId: note?.dataset.task ?? null,
        otherNoteId: otherNote?.dataset.task ?? null,
        taskId: task?.dataset.task ?? null,
        imageId: note?.querySelector('.task-image[data-image-id]')?.dataset.imageId ?? null,
      };
    })()`);
    assert.ok(ids.noteId && ids.otherNoteId && ids.taskId && ids.imageId, 'notes with test image and target task found');

    await evaluate(`document.querySelector('[data-task="${ids.noteId}"] [data-action="note.open"]').click()`);
    await waitFor(`Boolean(document.querySelector('[data-task="${ids.noteId}"].note-editing .task-image[data-image-id="${ids.imageId}"]'))`, 'note inline editing with image');
    await settleAnimations();
    const noteToTask = await pairCenters(`[data-task="${ids.noteId}"] .task-image[data-image-id="${ids.imageId}"]`, `[data-task="${ids.taskId}"]`);
    assert.ok(noteToTask, 'note image and task coordinates found');
    await dragMouse(noteToTask.from, noteToTask.to);
    await waitFor(`Boolean(document.querySelector('[data-task="${ids.taskId}"] .task-image[data-image-id="${ids.imageId}"]'))`, 'image moved from edited note to task');
    assert.deepEqual(await evaluate(`(() => {
      const note = document.querySelector('[data-task="${ids.noteId}"]');
      return {
        stillEditing: Boolean(note?.classList.contains('note-editing')),
        focusedInNote: Boolean(note?.contains(document.activeElement) && document.activeElement?.tagName === 'TEXTAREA'),
        noteHasImage: Boolean(note?.querySelector('.task-image[data-image-id="${ids.imageId}"]')),
      };
    })()`), { stillEditing: true, focusedInNote: true, noteHasImage: false });
    await pressEscape();
    await waitFor(`!document.querySelector('[data-task="${ids.noteId}"].note-editing')`, 'note inline edit closed');

    assert.equal(await evaluate(`Boolean(document.querySelector('[data-task="${ids.taskId}"] .task-image-remove'))`), false);

    await evaluate(`document.querySelector('[data-task="${ids.taskId}"] [data-field="title"]').click()`);
    await waitFor(`Boolean(document.querySelector('[data-task="${ids.taskId}"].task-editing .task-image-remove[data-remove-image="${ids.imageId}"]'))`, 'task inline editing with image remove button');
    await settleAnimations();
    assert.deepEqual(await evaluate(`(() => {
      const tile = document.querySelector('[data-task="${ids.taskId}"] .task-image[data-image-id="${ids.imageId}"]')?.getBoundingClientRect();
      const btn = document.querySelector('[data-task="${ids.taskId}"] .task-image-remove[data-remove-image="${ids.imageId}"]')?.getBoundingClientRect();
      if (!tile || !btn) return null;
      return {
        visible: btn.width > 0 && btn.height > 0,
        atTop: Math.abs(btn.top - tile.top) <= 12,
        atRight: Math.abs(tile.right - btn.right) <= 12,
      };
    })()`), { visible: true, atTop: true, atRight: true });

    await evaluate(`document.querySelector('[data-task="${ids.taskId}"] .task-image-remove[data-remove-image="${ids.imageId}"]').click()`);
    await waitFor(`!document.querySelector('[data-task="${ids.taskId}"] .task-image[data-image-id="${ids.imageId}"]')`, 'task image removed inline');
    assert.deepEqual(await evaluate(`(() => {
      const task = document.querySelector('[data-task="${ids.taskId}"]');
      return {
        stillEditing: Boolean(task?.classList.contains('task-editing')),
        focusedInTask: Boolean(task?.contains(document.activeElement) && document.activeElement?.tagName === 'TEXTAREA'),
        viewerOpen: Boolean(document.querySelector('.image-viewer[open]')),
      };
    })()`), { stillEditing: true, focusedInTask: true, viewerOpen: false });

    await waitFor(`Boolean(document.querySelector('[data-action="image.undo-remove"]'))`, 'undo remove image banner');
    await evaluate(`document.querySelector('[data-action="image.undo-remove"]').click()`);
    await waitFor(`Boolean(document.querySelector('[data-task="${ids.taskId}"].task-editing .task-image-remove[data-remove-image="${ids.imageId}"]'))`, 'task image restored with remove button');
    await settleAnimations();

    const taskToNote = await pairCenters(`[data-task="${ids.taskId}"] .task-image[data-image-id="${ids.imageId}"]`, `[data-task="${ids.otherNoteId}"]`);
    assert.ok(taskToNote, 'task image and note coordinates found');
    await dragMouse(taskToNote.from, taskToNote.to);
    await waitFor(`Boolean(document.querySelector('[data-task="${ids.otherNoteId}"] .task-image[data-image-id="${ids.imageId}"]'))`, 'image moved from edited task to note');
    assert.deepEqual(await evaluate(`(() => {
      const task = document.querySelector('[data-task="${ids.taskId}"]');
      return {
        stillEditing: Boolean(task?.classList.contains('task-editing')),
        focusedInTask: Boolean(task?.contains(document.activeElement) && document.activeElement?.tagName === 'TEXTAREA'),
        taskHasImage: Boolean(task?.querySelector('.task-image[data-image-id="${ids.imageId}"]')),
      };
    })()`), { stillEditing: true, focusedInTask: true, taskHasImage: false });
    await pressEscape();
    await waitFor(`!document.querySelector('[data-task="${ids.taskId}"].task-editing')`, 'task inline edit closed');

    // 5c. Mobile category context menu & list move + Undo
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await waitFor('window.innerWidth === 390 && window.innerHeight === 844 && Boolean(document.querySelector("#category-heading"))', 'mobile category header');
    await settleAnimations();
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
    assert.equal(await evaluate(`document.querySelector('#category-heading')?.textContent?.trim()`), mobileMoveSetup.catHeading);

    // 5d. Desktop drag list onto another category tab + Undo toast + Ctrl+Z
    await send('Emulation.clearDeviceMetricsOverride');
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await waitFor('window.innerWidth === 1280 && Boolean(document.querySelector(".category-tabs .category-tab[aria-selected=\\"false\\"]"))', 'desktop category tabs ready');
    await settleAnimations();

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

    await dragMouse(dragCoords.from, dragCoords.to);
    await waitFor('Boolean(document.querySelector("[data-action=\\"list.undo-move\\"]"))', 'second desktop list move Undo toast shown');
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await waitFor(
      `JSON.stringify([...document.querySelectorAll('#board > .list')].map(el => el.dataset.list)) === ${JSON.stringify(JSON.stringify(desktopBeforeLists))}`,
      'desktop Ctrl+Z restored moved list to index 0',
    );
    assert.equal(await evaluate(`Boolean(document.querySelector('#notification [data-action="list.undo-move"]'))`), false, 'Ctrl+Z cleared obsolete Undo toast');
    assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`);
  });

  test('two-step welcome onboarding switches themes live, adapts to viewports, and handles Google import callbacks', async () => {
    errors.length = 0;
    await send('Emulation.clearDeviceMetricsOverride');
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: `${baseUrl}/welcome-harness.html` });
    await evaluate('localStorage.clear();');
    await send('Page.reload', { ignoreCache: true });
    await waitFor('Boolean(document.querySelector("#welcome-dialog[open]"))', 'welcome dialog open');
    await settleAnimations();

    const step1 = await evaluate(`(() => {
      const dlg = document.querySelector('#welcome-dialog');
      return {
        focusedId: document.activeElement?.id,
        demoVisible: getComputedStyle(dlg.querySelector('.landing-demo')).display !== 'none',
        lightThemes: [...dlg.querySelectorAll('input[name="welcome-light-theme"]')].map(i => i.value),
        darkThemes: [...dlg.querySelectorAll('input[name="welcome-dark-theme"]')].map(i => i.value),
        scrollWidth: dlg.scrollWidth,
        clientWidth: dlg.clientWidth,
      };
    })()`);
    assert.equal(step1.focusedId, 'welcome-title', 'welcome Step 1 focuses heading');
    assert.equal(step1.demoVisible, true, 'sample board shown on tall desktop viewport');
    assert.ok(step1.scrollWidth <= step1.clientWidth, 'welcome Step 1 has no horizontal overflow');
    assert.deepEqual(step1.lightThemes, ['noticas-light', 'miri-rosa', 'violet-light', 'poppy-light']);
    assert.deepEqual(step1.darkThemes, ['noticas-dark', 'violet-dark', 'poppy-dark']);

    // Short desktop hides sample board; tablet and mobile show it without overflow and keep actions in view.
    for (const vp of [
      { width: 1280, height: 650, mobile: false, expectDemo: false },
      { width: 820, height: 1180, mobile: false, expectDemo: true },
      { width: 390, height: 844, mobile: true, expectDemo: true },
    ]) {
      await send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: vp.mobile });
      await waitFor(`window.innerWidth === ${vp.width} && window.innerHeight === ${vp.height}`, `welcome ${vp.width}x${vp.height}`);
      const layout = await evaluate(`(() => {
        const dlg = document.querySelector('#welcome-dialog');
        const actions = dlg.querySelector('.welcome-actions').getBoundingClientRect();
        return {
          demoVisible: getComputedStyle(dlg.querySelector('.landing-demo')).display !== 'none',
          scrollWidth: dlg.scrollWidth,
          clientWidth: dlg.clientWidth,
          actionsInView: actions.bottom <= window.innerHeight + 1 && actions.top >= 0,
        };
      })()`);
      assert.equal(layout.demoVisible, vp.expectDemo, `sample board visibility at ${vp.width}x${vp.height}`);
      assert.ok(layout.scrollWidth <= layout.clientWidth, `no horizontal overflow at ${vp.width}x${vp.height}`);
      assert.equal(layout.actionsInView, true, `sticky actions in view at ${vp.width}x${vp.height}`);
    }

    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await waitFor('window.innerWidth === 1280 && window.innerHeight === 900', 'welcome back to desktop');

    // Mode + live theme picker updates root palette and keeps >= 4.5:1 button & copy contrast.
    for (const [mode, theme] of [['light', 'miri-rosa'], ['dark', 'noticas-dark'], ['dark', 'violet-dark']]) {
      await evaluate(`document.querySelector('input[name="welcome-mode"][value="${mode}"]').click()`);
      await waitFor(`document.documentElement.dataset.theme === '${mode}'`, `welcome mode ${mode}`);
      await evaluate(`document.querySelector('input[name="welcome-${mode}-theme"][value="${theme}"]').click()`);
      await waitFor(`document.documentElement.dataset.palette === '${theme}'`, `welcome theme ${theme}`);
      await settleAnimations();
      const contrast = await evaluate(`(() => {
        const parseRGB = str => {
          const m = str.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
          if (m) return [+m[1], +m[2], +m[3]];
          const s = str.match(/color\\(srgb\\s+([\\d.]+)\\s+([\\d.]+)\\s+([\\d.]+)/);
          return s ? [Math.round(+s[1] * 255), Math.round(+s[2] * 255), Math.round(+s[3] * 255)] : null;
        };
        const lum = ([r, g, b]) => {
          const c = [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
          return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
        };
        const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
        const btn = document.querySelector('.welcome-actions .primary-button');
        const dlg = document.querySelector('#welcome-dialog');
        const lead = document.querySelector('.welcome-lead');
        return {
          primaryBtn: ratio(parseRGB(getComputedStyle(btn).color), parseRGB(getComputedStyle(btn).backgroundColor)),
          leadOnSurface: ratio(parseRGB(getComputedStyle(lead).color), parseRGB(getComputedStyle(dlg).backgroundColor)),
        };
      })()`);
      assert.ok(contrast.primaryBtn >= 4.5, `welcome primary button contrast in ${theme}: ${contrast.primaryBtn}`);
      assert.ok(contrast.leadOnSurface >= 4.5, `welcome lead contrast in ${theme}: ${contrast.leadOnSurface}`);
    }

    // Step 2: Google import triggers + focus restoration + Back + Escape dismissal + welcome-seen persistence.
    await evaluate(`document.querySelector('[data-welcome="next"]').click()`);
    await settleAnimations();
    assert.equal(await evaluate(`document.activeElement?.id`), 'welcome-title', 'welcome Step 2 focuses heading');
    await evaluate(`document.querySelector('[data-welcome="googleTasks"]').click()`);
    assert.deepEqual(await evaluate(`window.__welcomeEvents`), ['openGoogleTasks']);
    await evaluate(`window.__importCallbacks.onClosed()`);
    assert.equal(await evaluate(`document.activeElement?.dataset?.welcome`), 'googleTasks', 'import cancel restores focus to source button');

    await evaluate(`document.querySelector('[data-welcome="back"]').click()`);
    await settleAnimations();
    assert.equal(await evaluate(`Boolean(document.querySelector('input[name="welcome-mode"]'))`), true, 'Back returns to Step 1');

    await pressEscape();
    await waitFor('!document.querySelector("#welcome-dialog[open]")', 'welcome closed on Escape');
    assert.equal(await evaluate(`Boolean(localStorage.getItem('noticas.account.e2e-welcome-user.welcome-seen'))`), true, 'welcome-seen persisted');
    assert.equal(await evaluate(`document.activeElement?.id`), 'board', 'closing welcome focuses board');
    await evaluate(`window.__welcomeFlow.maybeOpen()`);
    assert.equal(await evaluate(`Boolean(document.querySelector("#welcome-dialog[open]"))`), false, 'welcome does not reopen once seen');
    assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`);
  });

  test('desktop horizontal category tabs, optional sidebar toggle, collapse, and keyboard arrow navigation', async () => {
    await resetBoard();

    // Default horizontal top bar.
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('#category-tabs')).flexDirection`), 'row');
    assert.equal(await evaluate(`document.querySelector('#category-tabs').getAttribute('aria-orientation')`), 'horizontal');

    // Right-clicking a category tab opens the category options menu.
    const tabCenter = await evaluate(`(() => { const r = document.querySelector('.category-tabs .category-tab[aria-selected="true"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await rightClickAt(tabCenter.x, tabCenter.y);
    await waitFor('Boolean(document.querySelector(".popover-menu.category-options-menu"))', 'desktop category tab context menu');
    await pressEscape();
    await waitFor('!document.querySelector(".popover-menu")', 'desktop context menu closed');

    // Keyboard ArrowRight / ArrowLeft / Home / End on horizontal tabs.
    await evaluate(`(() => {
      document.documentElement.classList.remove('pointer-focus');
      document.querySelector('#category-tabs .category-tab[aria-selected="true"]').focus();
    })()`);
    const firstCat = await evaluate(`document.querySelector('#category-tabs .category-tab[aria-selected="true"]').dataset.id`);
    await pressKey('ArrowRight', 'ArrowRight', 0, 39);
    await waitFor(`document.querySelector('#category-tabs .category-tab[aria-selected="true"]').dataset.id !== '${firstCat}'`, 'ArrowRight switched category');
    const secondCat = await evaluate(`document.querySelector('#category-tabs .category-tab[aria-selected="true"]').dataset.id`);
    assert.equal(await evaluate(`document.activeElement?.dataset?.id`), secondCat, 'ArrowRight keeps focus on selected tab');
    await pressKey('Home', 'Home', 0, 36);
    await waitFor(`document.querySelector('#category-tabs .category-tab[aria-selected="true"]').dataset.id === '${firstCat}'`, 'Home returned to first category');

    // Right-click empty top bar -> Compact tabs, verify inactive tabs shrink to icons with tooltips while active keeps its name.
    const topbarEmpty = await evaluate(`(() => { const r = document.querySelector('.topbar').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const normalWidths = await evaluate(`(() => {
      const active = document.querySelector('#category-tabs .category-tab[aria-selected="true"]');
      const inactive = document.querySelector('#category-tabs .category-tab[aria-selected="false"]');
      return { active: active.getBoundingClientRect().width, inactive: inactive.getBoundingClientRect().width };
    })()`);
    await rightClickAt(topbarEmpty.x, topbarEmpty.y);
    await waitFor('Boolean(document.querySelector(".popover-menu [data-action=\\"category-tabs.compact-toggle\\"]"))', 'topbar compact toggle');
    assert.equal(await evaluate('Boolean(document.querySelector(".popover-menu [data-action=\\"sidebar.toggle\\"]"))'), false, 'topbar menu hides sidebar toggle');
    await evaluate(`document.querySelector('.popover-menu [data-action="category-tabs.compact-toggle"]').click()`);
    await waitFor(`document.documentElement.dataset.categoryTabsCompact === 'compact'`, 'enabled compact horizontal tabs');
    await settleAnimations();
    const compactState = await evaluate(`(() => {
      const active = document.querySelector('#category-tabs .category-tab[aria-selected="true"]');
      const inactive = document.querySelector('#category-tabs .category-tab[aria-selected="false"]');
      return {
        activeWidth: active.getBoundingClientRect().width,
        inactiveWidth: inactive.getBoundingClientRect().width,
        activeTooltip: active.dataset.tooltip ?? null,
        inactiveTooltip: inactive.dataset.tooltip ?? null,
        inactiveLabel: inactive.querySelector('.category-name').dataset.label,
      };
    })()`);
    assert.ok(compactState.inactiveWidth <= 44, `inactive compact tab should be icon-only (got ${compactState.inactiveWidth})`);
    assert.ok(compactState.inactiveWidth < normalWidths.inactive, 'inactive compact tab narrows from standard width');
    assert.ok(compactState.activeWidth > compactState.inactiveWidth, 'active compact tab keeps its name');
    assert.equal(compactState.activeTooltip, null, 'active compact tab needs no redundant tooltip');
    assert.equal(compactState.inactiveTooltip, compactState.inactiveLabel, 'inactive compact tab gets tooltip');

    // Switching active category in compact mode runs CSS grid-template-columns transitions in normal flex flow
    // with zero overlap between adjacent tabs, and rapid back-and-forth switching settles cleanly.
    const switchAnim = await evaluate(`(() => {
      const next = document.querySelector('#category-tabs .category-tab[aria-selected="false"]');
      const prev = document.querySelector('#category-tabs .category-tab[aria-selected="true"]');
      next.click();
      const nextProps = next.querySelector('.category-tab-content').getAnimations().map(a => a.transitionProperty);
      const prevProps = prev.querySelector('.category-tab-content').getAnimations().map(a => a.transitionProperty);
      const rects = [...document.querySelectorAll('#category-tabs .category-tab')].map(tab => tab.getBoundingClientRect());
      let overlaps = false;
      for (let i = 1; i < rects.length; i++) {
        if (rects[i].left < rects[i - 1].right - 0.5) overlaps = true;
      }
      return {
        nextGrid: nextProps.includes('grid-template-columns'),
        prevGrid: prevProps.includes('grid-template-columns'),
        overlaps,
      };
    })()`);
    assert.equal(switchAnim.nextGrid, true, 'newly active compact tab runs CSS grid-template-columns transition');
    assert.equal(switchAnim.prevGrid, true, 'previously active compact tab runs CSS grid-template-columns transition');
    assert.equal(switchAnim.overlaps, false, 'adjacent compact tabs never overlap mid-transition');

    // Rapid switch back mid-transition and forward again must settle cleanly with zero overlap.
    await evaluate(`document.querySelector('#category-tabs .category-tab[aria-selected="false"]').click()`);
    await evaluate(`document.querySelector('#category-tabs .category-tab[aria-selected="false"]').click()`);
    await settleAnimations();
    const switchedCompact = await evaluate(`(() => {
      const active = document.querySelector('#category-tabs .category-tab[aria-selected="true"]');
      const inactive = document.querySelector('#category-tabs .category-tab[aria-selected="false"]');
      const rects = [...document.querySelectorAll('#category-tabs .category-tab')].map(tab => tab.getBoundingClientRect());
      let overlaps = false;
      for (let i = 1; i < rects.length; i++) {
        if (rects[i].left < rects[i - 1].right - 0.5) overlaps = true;
      }
      return {
        activeTooltip: active.dataset.tooltip ?? null,
        inactiveTooltip: inactive.dataset.tooltip ?? null,
        inactiveWidth: inactive.getBoundingClientRect().width,
        inactiveText: inactive.textContent.trim(),
        overlaps,
      };
    })()`);
    assert.equal(switchedCompact.overlaps, false, 'no tab overlap after settling');
    assert.equal(switchedCompact.activeTooltip, null);
    assert.ok(switchedCompact.inactiveTooltip, 'previously active tab gets tooltip once inactive');
    assert.ok(switchedCompact.inactiveText.length > 0, 'inactive tab keeps accessible text in DOM');
    assert.ok(switchedCompact.inactiveWidth <= 44, 'previously active tab shrinks once inactive');

    // Reload preserves compact horizontal tabs, and turning off restores full tabs cleanly.
    await send('Page.reload', { ignoreCache: true });
    await waitFor(`document.documentElement.dataset.categoryTabsCompact === 'compact' && Boolean(document.querySelector('#category-tabs'))`, 'compact tabs persisted across reload');
    await rightClickAt(topbarEmpty.x, topbarEmpty.y);
    await waitFor('Boolean(document.querySelector(".popover-menu [data-action=\\"category-tabs.compact-toggle\\"]"))', 'topbar compact toggle off');
    await evaluate(`document.querySelector('.popover-menu [data-action="category-tabs.compact-toggle"]').click()`);
    await waitFor(`!document.documentElement.dataset.categoryTabsCompact`, 'disabled compact horizontal tabs');
    await settleAnimations();

    // Right-click empty top bar -> Move tabs to side, verify vertical layout & persistence across reload.
    await rightClickAt(topbarEmpty.x, topbarEmpty.y);
    await waitFor('Boolean(document.querySelector(".popover-menu [data-action=\\"category-tabs.toggle\\"]"))', 'topbar context menu');
    await evaluate(`document.querySelector('.popover-menu [data-action="category-tabs.toggle"]').click()`);
    await waitFor(`document.documentElement.dataset.categoryTabs === 'side'`, 'switched to sidebar via context menu');
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('#category-tabs')).flexDirection`), 'column');
    assert.equal(await evaluate(`document.querySelector('#category-tabs').getAttribute('aria-orientation')`), 'vertical');
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('#desktop-sidebar-settings')).display`), 'flex');

    await send('Page.reload', { ignoreCache: true });
    await waitFor(`document.documentElement.dataset.categoryTabs === 'side' && Boolean(document.querySelector('#category-tabs'))`, 'sidebar mode persisted across reload');

    // Vertical ArrowDown switches category in sidebar mode.
    await evaluate(`(() => {
      document.documentElement.classList.remove('pointer-focus');
      document.querySelector('#category-tabs .category-tab[aria-selected="true"]').focus();
    })()`);
    const sideBefore = await evaluate(`document.querySelector('#category-tabs .category-tab[aria-selected="true"]').dataset.id`);
    await pressKey('ArrowDown', 'ArrowDown', 0, 40);
    await waitFor(`document.querySelector('#category-tabs .category-tab[aria-selected="true"]').dataset.id !== '${sideBefore}'`, 'ArrowDown switched sidebar category');

    // Collapse sidebar via context menu and expand via double-click.
    const sidebarEmpty = await evaluate(`(() => { const r = document.querySelector('.sidebar').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await rightClickAt(sidebarEmpty.x, sidebarEmpty.y);
    await waitFor('Boolean(document.querySelector(".popover-menu [data-action=\\"sidebar.toggle\\"]"))', 'sidebar context menu');
    await evaluate(`document.querySelector('.popover-menu [data-action="sidebar.toggle"]').click()`);
    await waitFor(`document.documentElement.dataset.sidebar === 'collapsed'`, 'sidebar collapsed');
    await settleAnimations();
    assert.ok((await evaluate(`document.querySelector('.sidebar').getBoundingClientRect().width`)) <= 65, 'collapsed sidebar narrows to ~60px');

    await evaluate(`document.querySelector('.sidebar').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    await waitFor(`!document.documentElement.dataset.sidebar`, 'sidebar expanded on dblclick');
    await settleAnimations();
    assert.ok((await evaluate(`document.querySelector('.sidebar').getBoundingClientRect().width`)) >= 140, 'expanded sidebar widens');

    // Switch back to top tabs via Settings picker.
    await evaluate(`document.querySelector('#desktop-sidebar-settings').click()`);
    await waitFor('Boolean(document.querySelector("#category-tabs-picker"))', 'settings category tabs picker');
    await evaluate(`document.querySelector('#category-tabs-picker input[value="top"]').click()`);
    await waitFor(`!document.documentElement.dataset.categoryTabs`, 'switched back to top tabs');
    await pressEscape();
    await waitFor('!document.querySelector("#editor[open]")', 'settings closed');
    assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`);
  });

  test('list titles sit on page, Add has its own card, top scroll fade activates on scroll, and inline list rename works', async () => {
    await resetBoard();

    // List head transparent on page, Add button is its own card surface.
    const headerSurface = await evaluate(`(() => {
      const head = document.querySelector('.list > .list-head');
      const addBtn = head.querySelector('.task-add-button');
      return {
        headBg: getComputedStyle(head).backgroundColor,
        addBg: getComputedStyle(addBtn).backgroundColor,
      };
    })()`);
    assert.equal(headerSurface.headBg, 'rgba(0, 0, 0, 0)', 'list head sits transparently on page');
    assert.notEqual(headerSurface.addBg, 'rgba(0, 0, 0, 0)', 'Add button has solid card background');

    // Add enough tasks to overflow first list and verify top scroll fade activates only when scrolled.
    await evaluate(`document.querySelector('.list [data-action="task.add"]').click()`);
    for (let i = 0; i < 16; i++) {
      await waitFor('Boolean(document.querySelector(".task-draft"))', `draft ${i}`);
      await evaluate(`(() => {
        const inp = document.querySelector('.task-draft [name="title"]');
        inp.focus();
        inp.value = 'Overflow task ${i}';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      })()`);
      await waitFor(`document.body.innerText.includes('Overflow task ${i}')`, `overflow task ${i}`);
    }
    await pressEscape();
    await waitFor('!document.querySelector(".task-draft")', 'draft closed');
    await settleAnimations();

    const scrollFade = await evaluate(`(() => {
      const list = document.querySelector('.list');
      const body = list.querySelector('.list-body');
      const card = list.querySelector('.list-card');
      body.scrollTop = 0;
      body.dispatchEvent(new Event('scroll', { bubbles: true }));
      const atTop = {
        overflows: body.scrollHeight > body.clientHeight,
        shadow: list.style.getPropertyValue('--list-head-shadow'),
        fadeOpacity: parseFloat(getComputedStyle(card, '::before').opacity),
      };
      body.scrollTop = 48;
      body.dispatchEvent(new Event('scroll', { bubbles: true }));
      const scrolled = {
        shadow: list.style.getPropertyValue('--list-head-shadow'),
        fadeOpacity: parseFloat(getComputedStyle(card, '::before').opacity),
      };
      return { atTop, scrolled };
    })()`);
    assert.equal(scrollFade.atTop.overflows, true, 'list overflows vertically');
    assert.equal(scrollFade.atTop.fadeOpacity, 0, 'top scroll fade hidden at scrollTop 0');
    assert.equal(scrollFade.scrolled.shadow, '1', 'list head scroll shadow set when scrolled');
    assert.ok(scrollFade.scrolled.fadeOpacity > 0.5, 'top scroll fade visible when scrolled');

    // Inline list rename via F2 + Enter + Ctrl+Z undo, and double-click + Escape cancel.
    const origName = await evaluate(`document.querySelector('.list > .list-head h2').textContent.trim()`);
    await evaluate(`document.querySelector('.list > .list-head .list-title-drag').focus()`);
    await pressKey('F2', 'F2', 0, 113);
    await waitFor('Boolean(document.querySelector(".list-title-input"))', 'F2 opens list rename input');
    await evaluate(`(() => {
      const inp = document.querySelector('.list-title-input');
      inp.value = 'Renamed by F2';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await pressKey('Enter', 'Enter', 0, 13);
    await waitFor('!document.querySelector(".list-title-input")', 'list rename committed');
    assert.equal(await evaluate(`document.querySelector('.list > .list-head h2').textContent.trim()`), 'Renamed by F2');
    await pressKey('z', 'KeyZ', 2, 90);
    await waitFor(`document.querySelector('.list > .list-head h2').textContent.trim() === ${JSON.stringify(origName)}`, 'Ctrl+Z undid list rename');

    await evaluate(`document.querySelector('.list > .list-head .list-title-drag').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    await waitFor('Boolean(document.querySelector(".list-title-input"))', 'dblclick opens list rename input');
    await evaluate(`(() => {
      const inp = document.querySelector('.list-title-input');
      inp.value = 'Renamed by dblclick';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await pressEscape();
    await waitFor('!document.querySelector(".list-title-input")', 'Escape saves and closes list rename');
    assert.equal(await evaluate(`document.querySelector('.list > .list-head h2').textContent.trim()`), 'Renamed by dblclick');
    await pressKey('z', 'KeyZ', 2, 90);
    await waitFor(`document.querySelector('.list > .list-head h2').textContent.trim() === ${JSON.stringify(origName)}`, 'Ctrl+Z undid dblclick list rename');
    assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`);
  });

  test('title-only note conversion and empty note draft focus on desktop and mobile', async () => {
    await resetBoard();

    // Desktop: Add -> toggle checkbox off while empty -> focuses details -> type only title -> saves as body-only note.
    await evaluate(`document.querySelector('.list [data-action="task.add"]').click()`);
    await waitFor('Boolean(document.querySelector(".task-draft"))', 'draft open');
    assert.equal(await evaluate(`document.activeElement?.getAttribute('name')`), 'title', 'new task draft focuses title');
    await settleAnimations();
    const cbCenter = await evaluate(`(() => { const r = document.querySelector('.task-draft .checkbox-tool').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await clickAt(cbCenter.x, cbCenter.y);
    assert.equal(await evaluate(`document.activeElement?.getAttribute('name')`), 'details', 'empty draft toggled to note focuses description');

    await evaluate(`(() => {
      const title = document.querySelector('.task-draft [name="title"]');
      title.focus();
      title.value = 'Demoted desktop note';
      title.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await clickAt(1250, 850);
    await waitFor('!document.querySelector(".task-draft")', 'note draft saved');
    const demotedNote = await evaluate(`(() => {
      const el = [...document.querySelectorAll('.note')].find(n => n.textContent.includes('Demoted desktop note'));
      return {
        found: Boolean(el),
        hasHeading: Boolean(el?.querySelector('.note-heading')),
        body: el?.querySelector('.note-text-lines')?.textContent?.trim() ?? null,
      };
    })()`);
    assert.deepEqual(demotedNote, { found: true, hasHeading: false, body: 'Demoted desktop note' });

    // Reopening Add in the same list remembers note kind and focuses description immediately.
    await evaluate(`document.querySelector('.list [data-action="task.add"]').click()`);
    await waitFor('Boolean(document.querySelector(".task-draft.is-note"))', 'remembered note draft');
    assert.equal(await evaluate(`document.activeElement?.getAttribute('name')`), 'details', 'remembered empty note draft focuses description');
    await pressEscape();
    await waitFor('!document.querySelector(".task-draft")', 'empty note draft closed');

    // Convert an existing title-only task (no subtasks) to a note via task menu, then Ctrl+Z restores task with title.
    const secondListAdd = await evaluate(`(() => {
      const lists = document.querySelectorAll('.list');
      lists[1].querySelector('[data-action="task.add"]').click();
      return lists[1].dataset.list;
    })()`);
    await waitFor('Boolean(document.querySelector(".task-draft"))', 'second list draft');
    await evaluate(`(() => {
      const inp = document.querySelector('.task-draft [name="title"]');
      inp.focus();
      inp.value = 'Task to convert';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    })()`);
    await waitFor('document.body.innerText.includes("Task to convert")', 'task added');
    await pressEscape();
    await waitFor('!document.querySelector(".task-draft")', 'draft closed');
    const taskId = await evaluate(`[...document.querySelectorAll('[data-list="${secondListAdd}"] .task:not(.note)')].find(el => el.textContent.includes('Task to convert'))?.dataset.task`);
    assert.ok(taskId, 'title-only task found');

    await evaluate(`document.querySelector('[data-task="${taskId}"] [data-action="task.menu"]').click()`);
    await waitFor('Boolean(document.querySelector(".popover-menu [data-action=\\"task.menu-kind\\"]"))', 'task menu open');
    await evaluate(`document.querySelector('.popover-menu [data-action="task.menu-kind"]').click()`);
    await waitFor(`Boolean(document.querySelector('[data-task="${taskId}"].note'))`, 'task converted to note');
    assert.deepEqual(await evaluate(`(() => {
      const el = document.querySelector('[data-task="${taskId}"]');
      return {
        hasHeading: Boolean(el.querySelector('.note-heading')),
        body: el.querySelector('.note-text-lines')?.textContent?.trim(),
      };
    })()`), { hasHeading: false, body: 'Task to convert' });

    await pressKey('z', 'KeyZ', 2, 90);
    await waitFor(`Boolean(document.querySelector('[data-task="${taskId}"]:not(.note)'))`, 'Ctrl+Z restored converted note to task');
    assert.equal(await evaluate(`document.querySelector('[data-task="${taskId}"] .task-title-text')?.textContent?.trim()`), 'Task to convert');

    // Mobile: FAB -> toggle to note while empty -> focuses description -> title-only note demotes title to body.
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await waitFor('window.innerWidth === 390 && Boolean(document.querySelector(".add-task-fab"))', 'mobile view');
    await settleAnimations();
    await evaluate(`document.querySelector('.add-task-fab').click()`);
    await waitFor('Boolean(document.querySelector("#task-screen[open]"))', 'mobile task screen open');
    const mobFocus = await evaluate(`(() => {
      const screen = document.querySelector('#task-screen');
      const title = screen.querySelector('[name="title"]');
      const details = screen.querySelector('[name="details"]');
      const readStyles = () => ({
        titleSize: parseFloat(getComputedStyle(title).fontSize),
        detailsSize: parseFloat(getComputedStyle(details).fontSize),
        titlePlaceholderStyle: getComputedStyle(title, '::placeholder').fontStyle,
        detailsPlaceholderStyle: getComputedStyle(details, '::placeholder').fontStyle,
      });
      if (screen.classList.contains('task-sheet-note')) screen.querySelector('.checkbox-tool').click();
      const taskStyles = readStyles();
      screen.querySelector('.checkbox-tool').click();
      const noteStyles = readStyles();
      return { focus: document.activeElement?.getAttribute('name'), taskStyles, noteStyles };
    })()`);
    assert.equal(mobFocus.focus, 'details', 'mobile empty note draft focuses description');
    assert.equal(mobFocus.taskStyles.titlePlaceholderStyle, 'normal', 'mobile task title placeholder is upright');
    assert.equal(mobFocus.taskStyles.detailsPlaceholderStyle, 'italic', 'mobile task description placeholder is italic');
    assert.ok(mobFocus.taskStyles.detailsSize < mobFocus.taskStyles.titleSize, 'mobile task description is smaller than title');
    assert.equal(mobFocus.noteStyles.titlePlaceholderStyle, 'italic', 'mobile note title placeholder is italic');
    assert.equal(mobFocus.noteStyles.detailsPlaceholderStyle, 'normal', 'mobile note body placeholder is upright');
    assert.equal(mobFocus.noteStyles.detailsSize, mobFocus.noteStyles.titleSize, 'mobile note body matches title font size');
    await evaluate(`(() => {
      const title = document.querySelector('#task-screen [name="title"]');
      title.value = 'Demoted mobile note';
      title.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#task-screen [data-action="task.save"]').click();
    })()`);
    await waitFor('!document.querySelector("#task-screen[open]")', 'mobile note saved');
    const mobSaved = await evaluate(`(() => {
      const el = [...document.querySelectorAll('.note')].find(n => n.textContent.includes('Demoted mobile note'));
      return { found: Boolean(el), hasHeading: Boolean(el?.querySelector('.note-heading')), body: el?.querySelector('.note-text-lines')?.textContent?.trim() };
    })()`);
    assert.deepEqual(mobSaved, { found: true, hasHeading: false, body: 'Demoted mobile note' });
    assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`);
  });

  test('themes (Noticas Light/Dark, Violet, Rosa Miri), dark accent contrast, corners, and font persist across reload', async () => {
    await resetBoard();

    await evaluate(`document.querySelector('.category-navigation > [data-action="settings"]').click()`);
    await waitFor('Boolean(document.querySelector("#editor[open]"))', 'Settings open');
    await evaluate(`document.querySelector('[data-action="settings.appearance"]').click()`);
    await waitFor('Boolean(document.querySelector("#theme-picker"))', 'Appearance open');

    for (const [mode, theme] of [
      ['light', 'noticas-light'],
      ['light', 'violet-light'],
      ['light', 'miri-rosa'],
      ['dark', 'noticas-dark'],
      ['dark', 'violet-dark'],
    ]) {
      await evaluate(`document.querySelector('#theme-picker input[value="${mode}"]').click()`);
      await waitFor(`document.documentElement.dataset.theme === '${mode}'`, `mode ${mode}`);
      await evaluate(`document.querySelector('.theme-cards[data-mode="${mode}"] input[value="${theme}"]').click()`);
      await waitFor(`document.documentElement.dataset.palette === '${theme}'`, `theme ${theme}`);
      await settleAnimations();

      const contrast = await evaluate(`(() => {
        const parseRGB = str => { const m = str.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/); return m ? [+m[1], +m[2], +m[3]] : null; };
        const lum = ([r, g, b]) => {
          const c = [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
          return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
        };
        const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
        const paperBg = parseRGB(getComputedStyle(document.documentElement).backgroundColor);
        const listTitle = parseRGB(getComputedStyle(document.querySelector('.list-head h2')).color);
        const addBtn = document.querySelector('.list-head > .task-add-button');
        const addBg = parseRGB(getComputedStyle(addBtn).backgroundColor);
        const addFg = parseRGB(getComputedStyle(addBtn).color);
        const taskFg = parseRGB(getComputedStyle(document.querySelector('.task-title')).color);
        const topbarBg = parseRGB(getComputedStyle(document.querySelector('.topbar')).backgroundColor);
        const activeTabFg = parseRGB(getComputedStyle(document.querySelector('.category-tab[aria-selected="true"]')).color);
        return {
          listTitleOnPaper: ratio(listTitle, paperBg),
          addTextOnSurface: ratio(addFg, addBg),
          taskTextOnSurface: ratio(taskFg, addBg),
          activeTabOnTopbar: ratio(activeTabFg, topbarBg),
        };
      })()`);
      assert.ok(contrast.listTitleOnPaper >= 4.5, `${theme} listTitleOnPaper >= 4.5 (got ${contrast.listTitleOnPaper})`);
      assert.ok(contrast.addTextOnSurface >= 4.5, `${theme} addTextOnSurface >= 4.5 (got ${contrast.addTextOnSurface})`);
      assert.ok(contrast.taskTextOnSurface >= 4.5, `${theme} taskTextOnSurface >= 4.5 (got ${contrast.taskTextOnSurface})`);
      assert.ok(contrast.activeTabOnTopbar >= 4.5, `${theme} activeTabOnTopbar >= 4.5 (got ${contrast.activeTabOnTopbar})`);
    }

    // Corners + Font overrides persist across reload.
    await evaluate(`document.querySelector('#corners-picker input[value="sharp"]').click()`);
    await evaluate(`document.querySelector('#font-picker input[value="mono"]').click()`);
    await waitFor(`document.documentElement.dataset.corners === 'sharp' && document.documentElement.dataset.font === 'mono'`, 'corners and font applied');
    await send('Page.reload', { ignoreCache: true });
    await waitFor('Boolean(document.querySelector(".list"))', 'reloaded with theme');
    assert.deepEqual(await evaluate(`({
      theme: document.documentElement.dataset.theme,
      palette: document.documentElement.dataset.palette,
      corners: document.documentElement.dataset.corners,
      font: document.documentElement.dataset.font,
    })`), { theme: 'dark', palette: 'violet-dark', corners: 'sharp', font: 'mono' });
    assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`);
  });

  test('keyboard nav, focus trapping/restoration, Escape/backdrop dismissal, Search, Undo/Redo, Drag/Drop, and viewports', async () => {
    await resetBoard();

    // 1. Popover menu keyboard nav (ArrowDown/End/Home) + Escape focus restoration.
    await evaluate(`document.querySelector('.list > .list-head > [data-action="list.menu"]').click()`);
    await waitFor('Boolean(document.querySelector(".popover-menu"))', 'list menu open');
    const firstItem = await evaluate(`document.activeElement?.dataset?.action`);
    await pressKey('ArrowDown', 'ArrowDown', 0, 40);
    const secondItem = await evaluate(`document.activeElement?.dataset?.action`);
    assert.notEqual(secondItem, firstItem, 'ArrowDown moves menu focus');
    await pressKey('End', 'End', 0, 35);
    const lastItem = await evaluate(`document.activeElement?.dataset?.action`);
    assert.notEqual(lastItem, firstItem, 'End moves menu focus to last item');
    await pressKey('Home', 'Home', 0, 36);
    assert.equal(await evaluate(`document.activeElement?.dataset?.action`), firstItem, 'Home returns menu focus to first item');
    await pressEscape();
    await settleAnimations();
    assert.equal(await evaluate(`document.activeElement?.dataset?.action`), 'list.menu', 'Escape restores focus to list menu trigger');

    // 2. Settings Escape back-navigation, focus restoration, and backdrop dismissal.
    await evaluate(`document.querySelector('.category-navigation > [data-action="settings"]').click()`);
    await waitFor('Boolean(document.querySelector("#editor[open]"))', 'Settings open');
    await evaluate(`document.querySelector('[data-action="settings.appearance"]').click()`);
    await waitFor('Boolean(document.querySelector("#theme-picker"))', 'Appearance open');
    await pressEscape();
    await waitFor('Boolean(document.querySelector("[data-action=\\"settings.appearance\\"]"))', 'Escape navigated back to Settings');
    assert.equal(await evaluate(`document.activeElement?.dataset?.action`), 'settings.appearance', 'back focuses Appearance row');
    await pressEscape();
    await waitFor('!document.querySelector("#editor[open]")', 'Escape closed Settings');
    assert.equal(await evaluate(`document.activeElement?.dataset?.action`), 'settings', 'Escape restores focus to Settings trigger');

    await evaluate(`document.querySelector('.category-navigation > [data-action="settings"]').click()`);
    await waitFor('Boolean(document.querySelector("#editor[open]"))', 'Settings open for backdrop');
    await settleAnimations();
    await clickAt(50, 450);
    await waitFor('!document.querySelector("#editor[open]")', 'backdrop click closed Settings');

    // 3. Undo / Redo (Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y) on task completion.
    const targetTaskId = await evaluate(`document.querySelector('.list .task-list .task:not(.note)')?.dataset.task`);
    assert.ok(targetTaskId, 'active task found');
    await evaluate(`document.querySelector('[data-task="${targetTaskId}"] .task-check').click()`);
    await waitFor(`!document.querySelector('.task-list [data-task="${targetTaskId}"]')`, 'task completed');
    await pressKey('z', 'KeyZ', 2, 90); // Ctrl+Z
    await waitFor(`Boolean(document.querySelector('.task-list [data-task="${targetTaskId}"]'))`, 'Ctrl+Z uncompleted task');
    await pressKey('z', 'KeyZ', 10, 90); // Ctrl+Shift+Z (2=Ctrl + 8=Shift)
    await waitFor(`!document.querySelector('.task-list [data-task="${targetTaskId}"]')`, 'Ctrl+Shift+Z recompleted task');
    await pressKey('z', 'KeyZ', 2, 90); // Ctrl+Z
    await waitFor(`Boolean(document.querySelector('.task-list [data-task="${targetTaskId}"]'))`, 'second Ctrl+Z uncompleted task');
    await pressKey('y', 'KeyY', 2, 89); // Ctrl+Y
    await waitFor(`!document.querySelector('.task-list [data-task="${targetTaskId}"]')`, 'Ctrl+Y recompleted task');

    // 4. Desktop Search: Ctrl+K, Shift+Tab focus trap, Ctrl+Z blocked on results, ArrowDown + Enter jump, recent search, Escape restore.
    await pressKey('k', 'KeyK', 2, 75);
    await waitFor('Boolean(document.querySelector("#task-search:not([inert])"))', 'Ctrl+K opened desktop search');
    assert.equal(await evaluate(`document.activeElement?.closest('#task-search')?.id`), 'task-search', 'Ctrl+K focuses search input');
    await evaluate(`(() => {
      const input = document.querySelector('#task-search input');
      input.value = 'reminders';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor('document.querySelectorAll("#task-search .search-result").length > 0', 'search results rendered');
    await pressKey('Tab', 'Tab', 8, 9); // Shift+Tab wraps inside #task-search
    assert.equal(await evaluate(`Boolean(document.activeElement?.closest('#task-search'))`), true, 'Shift+Tab traps focus inside desktop search');
    await evaluate(`document.querySelector('#task-search .search-result').focus()`);
    await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    assert.equal(await evaluate(`Boolean(document.querySelector('.task-list [data-task="${targetTaskId}"]'))`), false, 'Ctrl+Z on search result did not undo completed task');

    await evaluate(`document.querySelector('#task-search input').focus()`);
    await pressKey('ArrowDown', 'ArrowDown', 0, 40);
    assert.equal(await evaluate(`document.activeElement?.classList?.contains('search-result')`), true, 'ArrowDown focuses first search result');
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await send('Input.dispatchKeyEvent', { type: 'char', text: '\r' });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await waitFor('!document.querySelector("#task-search:not([inert])")', 'Enter opened result and closed search');
    await settleAnimations();

    // Reopen search -> recent search "reminders" appears, scope toggle switches pressed state, Escape restores focus to search button.
    await pressKey('k', 'KeyK', 2, 75);
    await waitFor('Boolean(document.querySelector("#task-search:not([inert])"))', 'search reopened');
    assert.equal(await evaluate(`document.querySelector('#task-search .search-results').textContent.includes('reminders')`), true, 'recent search recorded');
    await evaluate(`document.querySelector('#task-search [data-scope="current"]')?.click()`);
    assert.equal(await evaluate(`document.querySelector('#task-search [data-scope="current"]')?.getAttribute('aria-pressed')`), 'true', 'search scope toggled to current category');
    await pressEscape();
    await settleAnimations();
    assert.equal(await evaluate(`document.activeElement?.dataset?.action`), 'search', 'Escape from search restores focus to search trigger');

    // Category Manager: open from Settings, Escape returns to Settings; backdrop click closes.
    await evaluate(`document.querySelector('.category-navigation > [data-action="settings"]').click()`);
    await waitFor('Boolean(document.querySelector("#editor[open]"))', 'Settings open for Category Manager');
    await evaluate(`document.querySelector('[data-action="category.manage"]').click()`);
    await waitFor('Boolean(document.querySelector("#category-manager[open]"))', 'Category Manager open');
    await settleAnimations();
    await pressEscape();
    await waitFor('Boolean(document.querySelector("#editor[open]")) && !document.querySelector("#category-manager[open]")', 'Escape from Category Manager returned to Settings');
    await evaluate(`document.querySelector('[data-action="category.manage"]').click()`);
    await waitFor('Boolean(document.querySelector("#category-manager[open]"))', 'Category Manager reopened');
    await settleAnimations();
    await clickAt(50, 450);
    await waitFor('!document.querySelector("#category-manager[open]")', 'backdrop click closed Category Manager');

    // 5. Drag a task onto another list (return to first category which has multiple task lists).
    await evaluate(`document.querySelector('#category-tabs .category-tab')?.click()`);
    await waitFor('document.querySelectorAll("#board > .list").length >= 2', 'first category has multiple lists');
    // Add an active task to drag (the starter task was completed in step 3).
    await evaluate(`document.querySelector('#board > .list [data-action="task.add"]').click()`);
    await waitFor('Boolean(document.querySelector(".task-draft input, .task-draft textarea"))', 'drag-test draft input');
    await evaluate(`(() => {
      const input = document.querySelector('.task-draft input, .task-draft textarea');
      input.focus();
      input.value = 'Task to drag';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    })()`);
    await waitFor('Boolean(document.querySelector("#board > .list .task-list .task:not(.note)"))', 'drag-test task rendered');
    await settleAnimations();
    const moveTaskCoords = await evaluate(`(() => {
      const lists = [...document.querySelectorAll('#board > .list')];
      const src = lists.find(l => l.querySelector('.task-list .task:not(.note)'));
      const dest = lists.find(l => l !== src);
      const task = src?.querySelector('.task-list .task:not(.note)');
      const destBody = dest?.querySelector('.list-body');
      if (!task || !destBody) return null;
      const tr = task.getBoundingClientRect();
      const dr = destBody.getBoundingClientRect();
      return {
        taskId: task.dataset.task,
        destListId: dest.dataset.list,
        from: { x: tr.left + tr.width / 2, y: tr.top + tr.height / 2 },
        to: { x: dr.left + dr.width / 2, y: dr.top + 40 },
      };
    })()`);
    assert.ok(moveTaskCoords, 'source task and destination list found');
    await dragMouse(moveTaskCoords.from, moveTaskCoords.to);
    await waitFor(`Boolean(document.querySelector('[data-list="${moveTaskCoords.destListId}"] [data-task="${moveTaskCoords.taskId}"]'))`, 'task dragged to second list');

    // 6. Tablet (820x1180) and Mobile (390x844) viewport layouts + Mobile search modal Escape restoration.
    await send('Emulation.setDeviceMetricsOverride', { width: 820, height: 1180, deviceScaleFactor: 2, mobile: false });
    await waitFor('window.innerWidth === 820', 'tablet viewport');
    await settleAnimations();
    const tablet = await evaluate(`({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      fabVisible: getComputedStyle(document.querySelector('.add-task-fab')).display !== 'none',
      topTabsVisible: getComputedStyle(document.querySelector('.desktop-category-navigation')).display !== 'none',
    })`);
    assert.ok(tablet.scrollWidth <= tablet.innerWidth, 'tablet has no horizontal overflow');
    assert.equal(tablet.fabVisible, false, 'tablet hides mobile FAB');
    assert.equal(tablet.topTabsVisible, true, 'tablet shows desktop category tabs');

    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await waitFor('window.innerWidth === 390', 'mobile viewport');
    await settleAnimations();
    const mobile = await evaluate(`({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      fabVisible: getComputedStyle(document.querySelector('.add-task-fab')).display !== 'none',
      listTabsVisible: getComputedStyle(document.querySelector('.list-tabs')).display !== 'none',
      topTabsVisible: getComputedStyle(document.querySelector('.desktop-category-navigation')).display !== 'none',
    })`);
    assert.ok(mobile.scrollWidth <= mobile.innerWidth, 'mobile has no horizontal overflow');
    assert.equal(mobile.fabVisible, true, 'mobile shows FAB');
    assert.equal(mobile.listTabsVisible, true, 'mobile shows list tabs');
    assert.equal(mobile.topTabsVisible, false, 'mobile hides desktop category tabs');

    await evaluate(`document.querySelector('.category-actions [data-action="search"]').click()`);
    await waitFor('Boolean(document.querySelector("#task-search-screen[open]"))', 'mobile search screen open');
    await settleAnimations();
    await pressEscape();
    await waitFor('!document.querySelector("#task-search-screen[open]")', 'mobile search screen closed');
    await settleAnimations();
    assert.equal(await evaluate(`document.activeElement?.dataset?.action`), 'search', 'mobile search Escape restores focus to search button');

    assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`);
  });
});
