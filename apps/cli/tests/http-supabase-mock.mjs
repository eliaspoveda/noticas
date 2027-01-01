// Local HTTP mock Supabase server for integration-testing the compiled native `noticas` binary
// alongside the JS `@noticas/core` client (`sharedListsServer` + `device`).
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAccountCredentials } from '../../../packages/board/src/account-keys.js';
import { base64url } from '../../../packages/core/src/core.js';

export const NOTICAS_BIN = fileURLToPath(new URL('../../../target/release/noticas', import.meta.url));
export const TEST_PUBLISHABLE_KEY = 'sb_publishable_test_local_mock';

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const text = data === undefined ? '' : JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(text);
}

/** Runs the compiled native `noticas` binary with piped stdin. */
export function execCli(argv, { folder, url, input = '', env: extraEnv = {}, cwd = undefined }) {
  return new Promise((resolve, reject) => {
    const child = spawn(NOTICAS_BIN, argv, {
      ...(cwd ? { cwd } : {}),
      env: {
        ...process.env,
        NOTICAS_HOME: folder,
        NOTICAS_SECRETS: 'file',
        NOTICAS_SUPABASE_URL: url,
        NOTICAS_PUBLISHABLE_KEY: TEST_PUBLISHABLE_KEY,
        ...extraEnv,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '', err = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    child.on('error', reject);
    child.on('close', code => {
      let json = null;
      try { json = out && code === 0 && !argv.includes('mcp') && argv[0] !== 'help' ? JSON.parse(out) : null; } catch { /* non-JSON */ }
      resolve({ code: code ?? 1, out, err, json });
    });
    if (input) child.stdin.write(input);
    child.stdin.end();
  });
}

function shellQuote(arg) {
  return `'${String(arg).replace(/'/g, `'\\''`)}'`;
}

/** Runs `noticas` attached to a real Linux pseudo-terminal via `util-linux` `script`, feeding `answer`. */
export function execCliTty(argv, { folder, url, answer = '' }) {
  return new Promise((resolve, reject) => {
    const cmd = [NOTICAS_BIN, ...argv].map(shellQuote).join(' ');
    const child = spawn('/usr/bin/script', ['-q', '-e', '-c', cmd, '/dev/null'], {
      env: {
        ...process.env,
        NOTICAS_HOME: folder,
        NOTICAS_SECRETS: 'file',
        NOTICAS_SUPABASE_URL: url,
        NOTICAS_PUBLISHABLE_KEY: TEST_PUBLISHABLE_KEY,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let raw = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { raw += chunk; });
    child.stderr.on('data', chunk => { raw += chunk; });
    child.on('error', reject);
    child.on('close', code => {
      // `script` merges the PTY stdout+stderr stream. Extract any trailing JSON object if exit code == 0.
      const clean = raw.replace(/\r/g, '');
      let json = null;
      const brace = clean.indexOf('{');
      if (code === 0 && brace >= 0) {
        try { json = JSON.parse(clean.slice(brace)); } catch { /* ignore */ }
      }
      resolve({ code: code ?? 1, out: clean, err: clean, json });
    });
    setTimeout(() => {
      try {
        child.stdin.write(`${answer}\n`);
        child.stdin.end();
      } catch { /* ignore */ }
    }, 40);
  });
}

/**
 * Single-account HTTP mock Supabase server for `cli.test.mjs` and `commands.test.mjs`.
 * Exposes `cloud.url`, `cloud.row`, `cloud.offline`, `cloud.schedules`, `cloud.beforeUpdate`, `cloud.files`.
 */
export async function startSimpleServer(t, email = 'someone@noticas.test', password = 'a long enough password') {
  const credentials = await createAccountCredentials(email, password);
  const user = { id: '223db623-5da8-4fa6-ad77-7e98cbc98e07', email, user_metadata: credentials.data };
  const cloud = {
    email, password, credentials, user,
    row: null, offline: false, schedules: [], beforeUpdate: null, beforeUpload: null, files: new Map(), url: '',
    validTokens: null, onRefresh: null, refreshCalls: [],
  };

  const srv = createServer(async (req, res) => {
    try {
      if (cloud.offline) {
        req.socket.destroy();
        return;
      }
      const parsed = new URL(req.url, 'http://127.0.0.1');
      const path = parsed.pathname;
      const bodyBuf = await readBody(req);
      const bodyStr = bodyBuf.toString('utf8');

      // Auth
      if (req.method === 'POST' && path === '/auth/v1/token') {
        const payload = JSON.parse(bodyStr || '{}');
        if (parsed.searchParams.get('grant_type') === 'refresh_token') {
          cloud.refreshCalls.push(payload.refresh_token);
          if (cloud.onRefresh) {
            const custom = await cloud.onRefresh(payload.refresh_token);
            return sendJson(res, custom.status, custom.body);
          }
          return sendJson(res, 200, { access_token: 'token-refreshed', refresh_token: 'refresh-2', expires_at: Math.floor(Date.now() / 1000) + 3600, user });
        }
        if (payload.email !== email || payload.password !== credentials.password) {
          return sendJson(res, 400, { error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
        }
        return sendJson(res, 200, { access_token: 'token', refresh_token: 'refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, user });
      }
      if (req.method === 'POST' && path === '/auth/v1/logout') {
        return sendJson(res, 200, {});
      }

      if (cloud.validTokens) {
        const auth = req.headers.authorization || '';
        const tok = auth.startsWith('Bearer ') ? auth.slice(7) : '';
        if (!cloud.validTokens.has(tok)) {
          return sendJson(res, 401, { code: 'PGRST301', message: 'JWT expired' });
        }
      }

      // Workspace REST table
      if (path === '/rest/v1/noticas_workspaces') {
        if (req.method === 'GET') {
          const uidFilter = parsed.searchParams.get('user_id')?.replace(/^eq\./, '');
          const rows = cloud.row && (!uidFilter || cloud.row.user_id === uidFilter) ? [cloud.row] : [];
          return sendJson(res, 200, rows);
        }
        if (req.method === 'POST') {
          const values = JSON.parse(bodyStr);
          if (cloud.row) return sendJson(res, 409, { code: '23505', message: 'duplicate key' });
          cloud.row = { ...values };
          return sendJson(res, 201, [cloud.row]);
        }
        if (req.method === 'PATCH') {
          if (cloud.beforeUpdate) {
            const hook = cloud.beforeUpdate;
            cloud.beforeUpdate = null;
            try { await hook(); } catch { req.socket.destroy(); return; }
            if (cloud.offline) { req.socket.destroy(); return; }
          }
          const uidFilter = parsed.searchParams.get('user_id')?.replace(/^eq\./, '');
          const revFilter = parsed.searchParams.get('revision')?.replace(/^eq\./, '');
          if (!cloud.row || (uidFilter && cloud.row.user_id !== uidFilter) || (revFilter && cloud.row.revision !== revFilter)) {
            return sendJson(res, 200, []);
          }
          const values = JSON.parse(bodyStr);
          Object.assign(cloud.row, values);
          return sendJson(res, 200, [{ revision: cloud.row.revision }]);
        }
      }

      // RPC
      if (req.method === 'POST' && path.startsWith('/rest/v1/rpc/')) {
        const name = path.slice('/rest/v1/rpc/'.length);
        const params = JSON.parse(bodyStr || '{}');
        if (name === 'noticas_sync_heads') {
          return sendJson(res, 404, { code: 'PGRST202', message: 'Could not find the function public.noticas_sync_heads' });
        }
        cloud.schedules.push({ name, ...params });
        return sendJson(res, 200, true);
      }

      // Storage
      if (req.method === 'POST' && path === '/storage/v1/object/list/noticas-images') {
        const { prefix = '' } = JSON.parse(bodyStr || '{}');
        const names = [...cloud.files.keys()]
          .filter(k => k.startsWith(`${prefix}/`))
          .map(k => ({ name: k.slice(prefix.length + 1), created_at: new Date().toISOString() }));
        return sendJson(res, 200, names);
      }
      if (path.startsWith('/storage/v1/object/noticas-images/')) {
        const key = path.slice('/storage/v1/object/noticas-images/'.length);
        if (req.method === 'POST') {
          if (cloud.beforeUpload) {
            const blocked = await cloud.beforeUpload(key, bodyBuf);
            if (blocked) return sendJson(res, blocked.status, blocked.body ?? { message: 'Forbidden' });
          }
          cloud.files.set(key, new Uint8Array(bodyBuf));
          return sendJson(res, 200, { Key: key });
        }
        if (req.method === 'GET') {
          const file = cloud.files.get(key);
          if (!file) return sendJson(res, 404, { statusCode: '404', message: 'Object not found' });
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          res.end(Buffer.from(file));
          return;
        }
      }

      sendJson(res, 404, { message: `Unhandled ${req.method} ${path}` });
    } catch (error) {
      sendJson(res, 500, { message: String(error) });
    }
  });

  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  cloud.url = `http://127.0.0.1:${port}`;
  t.after(() => new Promise(resolve => srv.close(() => resolve())));
  return cloud;
}

/**
 * Wraps a `sharedListsServer()` instance from `packages/board/tests/shared-lists-server.mjs`
 * behind a local HTTP server so the compiled Rust `noticas` binary and JS `@noticas/core` devices
 * share the exact same live encrypted backend!
 */
export async function attachSharedListsHttp(t, sharedServer) {
  const accountsByToken = new Map();
  let nextToken = 1;

  const registerAccount = account => {
    const token = `tok-${nextToken++}-${account.id}`;
    accountsByToken.set(token, account);
    return token;
  };

  const srv = createServer(async (req, res) => {
    try {
      const auth = req.headers.authorization || '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      const account = accountsByToken.get(token);
      if (!account) return sendJson(res, 401, { message: 'Unauthorized' });

      const parsed = new URL(req.url, 'http://127.0.0.1');
      const path = parsed.pathname;
      const bodyBuf = await readBody(req);
      const bodyStr = bodyBuf.toString('utf8');

      // REST tables
      if (path.startsWith('/rest/v1/') && !path.startsWith('/rest/v1/rpc/')) {
        const table = path.slice('/rest/v1/'.length);
        const filters = [];
        const inFilters = [];
        for (const [k, v] of parsed.searchParams.entries()) {
          if (k === 'select') continue;
          if (v.startsWith('eq.')) filters.push([k, v.slice(3)]);
          else if (v.startsWith('in.(') && v.endsWith(')')) {
            inFilters.push([k, v.slice(4, -1).split(',').filter(Boolean)]);
          }
        }
        const applyFilters = q => {
          for (const [col, val] of filters) q = q.eq(col, val);
          for (const [col, vals] of inFilters) q = q.in(col, vals);
          return q;
        };
        if (req.method === 'GET') {
          const q = applyFilters(account.client.from(table).select(parsed.searchParams.get('select') || '*'));
          const { data, error } = await q;
          if (error) {
            if (error.message === 'Failed to fetch') { req.socket.destroy(); return; }
            return sendJson(res, error.status || 400, error);
          }
          return sendJson(res, 200, data ?? []);
        }
        if (req.method === 'POST') {
          const values = JSON.parse(bodyStr);
          const { data, error } = await account.client.from(table).insert(values).select().maybeSingle();
          if (error) {
            if (error.message === 'Failed to fetch') { req.socket.destroy(); return; }
            return sendJson(res, error.code === '23505' ? 409 : (error.status || 400), error);
          }
          return sendJson(res, 201, data ? [data] : []);
        }
        if (req.method === 'PATCH') {
          const values = JSON.parse(bodyStr);
          const q = applyFilters(account.client.from(table).update(values));
          const { data, error } = await q.select().maybeSingle();
          if (error) {
            if (error.message === 'Failed to fetch') { req.socket.destroy(); return; }
            return sendJson(res, error.status || 400, error);
          }
          return sendJson(res, 200, data ? [data] : []);
        }
      }

      // RPC
      if (req.method === 'POST' && path.startsWith('/rest/v1/rpc/')) {
        const name = path.slice('/rest/v1/rpc/'.length);
        const params = JSON.parse(bodyStr || '{}');
        const { data, error } = await account.client.rpc(name, params);
        if (error) {
          if (error.message === 'Failed to fetch') { req.socket.destroy(); return; }
          return sendJson(res, error.status || (error.code === '42501' ? 403 : 400), error);
        }
        return sendJson(res, 200, data ?? null);
      }

      // Storage
      if (req.method === 'POST' && path === '/storage/v1/object/list/noticas-images') {
        const { prefix = '' } = JSON.parse(bodyStr || '{}');
        const { data, error } = await account.client.storage.from('noticas-images').list(prefix);
        if (error) {
          if (error.message === 'Failed to fetch') { req.socket.destroy(); return; }
          return sendJson(res, error.status || 400, error);
        }
        return sendJson(res, 200, data ?? []);
      }
      if (path.startsWith('/storage/v1/object/noticas-images/')) {
        const key = path.slice('/storage/v1/object/noticas-images/'.length);
        if (req.method === 'POST') {
          const { error } = await account.client.storage.from('noticas-images').upload(key, new Blob([bodyBuf]));
          if (error) {
            if (error.message === 'Failed to fetch') { req.socket.destroy(); return; }
            return sendJson(res, Number(error.statusCode) || error.status || 403, error);
          }
          return sendJson(res, 200, { Key: key });
        }
        if (req.method === 'GET') {
          const { data, error } = await account.client.storage.from('noticas-images').download(key);
          if (error) {
            if (error.message === 'Failed to fetch') { req.socket.destroy(); return; }
            return sendJson(res, Number(error.statusCode) || 404, error);
          }
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          res.end(Buffer.from(await data.arrayBuffer()));
          return;
        }
      }

      sendJson(res, 404, { message: `Unhandled ${req.method} ${path}` });
    } catch (error) {
      sendJson(res, 500, { message: String(error) });
    }
  });

  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  const url = `http://127.0.0.1:${port}`;
  t.after(() => new Promise(resolve => srv.close(() => resolve())));

  /** Creates a pre-signed-in CLI computer folder backed by the native `noticas` binary. */
  async function computer(account) {
    const folder = mkdtempSync(join(tmpdir(), 'noticas-cli-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const token = registerAccount(account);
    const user = { id: account.id, email: account.email, user_metadata: account.metadata };
    writeFileSync(join(folder, 'account.json'), JSON.stringify({
      id: account.id, email: account.email, secrets: 'file', supabaseUrl: url,
    }), { mode: 0o600 });
    const rawKey = base64url(new Uint8Array(await crypto.subtle.exportKey('raw', account.workspaceKey)));
    writeFileSync(join(folder, 'secrets.json'), JSON.stringify({
      'workspace-key': rawKey,
      session: JSON.stringify({ access_token: token, user }),
    }), { mode: 0o600 });
    mkdirSync(join(folder, 'workspace'), { recursive: true, mode: 0o700 });

    const run = (...argv) => execCli(argv, { folder, url });
    const answering = (answer, ...argv) => execCliTty(argv, { folder, url, answer });
    async function mcp(...calls) {
      const lines = calls.map(([name, args], index) =>
        JSON.stringify({ jsonrpc: '2.0', id: index + 1, method: 'tools/call', params: { name, arguments: args } }));
      const { out } = await execCli(['mcp'], { folder, url, input: `${lines.join('\n')}\n` });
      return out.trim().split('\n').filter(Boolean).map(line => JSON.parse(line).result);
    }
    return { folder, run, answering, mcp };
  }

  // Keep reference to sharedServer for callers
  return { url, server: sharedServer, computer };
}
