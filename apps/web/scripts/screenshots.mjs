// Recaptures the board screenshots shown on the web landing page, in light and dark mode.
// Runs the offline app with sample tasks in headless Chromium. Set CHROME to use another browser binary.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const output = fileURLToPath(new URL('../../../packages/board/src/', import.meta.url));
// The landing page crops the board to its first two lists so the text stays legible.
const viewport = { width: 1180, height: 420 };
const crop = { x: 0, y: 0, width: 680, height: 420, scale: 1 };

let n = 0;
const id = () => `sample-${++n}`;
const task = (title, done = false) => ({ id: id(), title, details: '', done, ...(done ? { completedOrder: 1 } : {}) });
const list = (name, tasks) => ({ id: id(), name, tasks });
const home = {
  id: id(), name: 'Home', lists: [
    list('This week', [task('Book dentist appointment'), task('Call Grandma'), task('Water the plants'), task('Pay electricity bill', true)]),
    list('Errands', [task('Renew passport'), task('Return library books'), task('Buy birthday card for Ana')]),
    list('Later', [task('Fix the bike light'), task('Plan Lisbon trip'), task('Sort old photos')]),
  ],
};
const sample = {
  version: 1, haptics: true, trash: [], selectedId: home.id, categories: [
    home,
    { id: id(), name: 'Work', lists: [list('To-Do', [task('Draft quarterly report')])] },
    { id: id(), name: 'Trip', lists: [list('Packing', [task('Passport')])] },
  ],
};

const freePort = async () => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  return port;
};

// Resolves with the first line of a child's output that matches.
const waitForLine = (stream, pattern) => new Promise((resolve, reject) => {
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    buffer += chunk;
    const match = buffer.match(pattern);
    if (match) resolve(match);
  });
  stream.on('end', () => reject(new Error(`Process exited before printing ${pattern}`)));
});

const port = await freePort();
const app = spawn(process.execPath, [fileURLToPath(new URL('./serve.mjs', import.meta.url))], {
  cwd: fileURLToPath(new URL('..', import.meta.url)), env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'],
});
const profile = await mkdtemp(join(tmpdir(), 'noticas-screenshots-'));
const chrome = spawn(process.env.CHROME || 'chromium', [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--hide-scrollbars', 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });

try {
  await waitForLine(app.stdout, /ready at/);
  const [, debugPort] = await waitForLine(chrome.stderr, /DevTools listening on ws:\/\/[^:]+:(\d+)\//);
  const targets = await fetch(`http://127.0.0.1:${debugPort}/json`).then(response => response.json());
  const socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  let nextId = 0;
  const pending = new Map();
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const messageId = ++nextId;
    pending.set(messageId, message => message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result));
    socket.send(JSON.stringify({ id: messageId, method, params }));
  });
  const evaluate = async expression => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.value;
  const waitFor = async expression => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await evaluate(expression).catch(() => false)) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`Timed out waiting for ${expression}`);
  };

  await send('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 2, mobile: false });
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await waitFor('document.readyState === "complete"');
  await evaluate(`localStorage.setItem('still.local.v1', ${JSON.stringify(JSON.stringify(sample))})`);

  for (const theme of ['light', 'dark']) {
    await send('Emulation.setEmulatedMedia', { features: [
      { name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' },
    ] });
    await send('Page.reload');
    await waitFor('document.querySelectorAll(".task").length >= 9');
    // Headless Chromium has no mouse, so it shows every task menu. A desktop mouse only shows them on hover.
    await evaluate(`document.head.insertAdjacentHTML('beforeend', '<style>.task-title>.icon-button{opacity:0!important}</style>');
      document.fonts.ready.then(() => new Promise(requestAnimationFrame)).then(() => true)`);
    const { data } = await send('Page.captureScreenshot', { format: 'webp', quality: 85, clip: crop });
    const file = join(output, `landing-board-${theme}.webp`);
    await writeFile(file, Buffer.from(data, 'base64'));
    console.log(`Saved ${file}`);
  }
  socket.close();
} finally {
  chrome.kill();
  app.kill();
  await once(chrome, 'exit');
  await rm(profile, { recursive: true, force: true });
}
