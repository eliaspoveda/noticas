import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const backupScript = join(repoRoot, 'supabase/backup/backup.sh');
const restoreScript = join(repoRoot, 'supabase/backup/restore.sh');

test('backup.sh and restore.sh pass bash -n syntax validation', async () => {
  await run('bash', ['-n', backupScript]);
  await run('bash', ['-n', restoreScript]);
});

test('backup.sh and restore.sh round-trip database, realtime publication, and storage objects', async () => {
  const work = await mkdtemp(join(tmpdir(), 'noticas-backup-test-'));
  const binDir = join(work, 'bin');
  const outDir = join(work, 'out');
  const stateDir = join(work, 'state');
  await mkdir(binDir, { recursive: true });
  await mkdir(outDir, { recursive: true });
  await mkdir(stateDir, { recursive: true });

  const uploaded = new Map();
  const server = http.createServer((req, res) => {
    const auth = req.headers.authorization;
    const apikey = req.headers.apikey;
    if (auth !== 'Bearer test-secret' || apikey !== 'test-secret') {
      res.writeHead(401).end('unauthorized');
      return;
    }
    if (req.method === 'GET' && req.url === '/storage/v1/object/noticas-images/acc/pic1.enc') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(Buffer.from('ciphertext-pic-1'));
      return;
    }
    if (req.method === 'GET' && req.url === '/storage/v1/object/noticas-images/acc/deleted.enc') {
      res.writeHead(404).end('not found');
      return;
    }
    if (req.method === 'POST' && req.url?.startsWith('/storage/v1/object/noticas-images/')) {
      const key = req.url.slice('/storage/v1/object/noticas-images/'.length);
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        uploaded.set(decodeURIComponent(key), Buffer.concat(chunks));
        // Record upload order relative to SQL replay in timeline log.
        writeFile(join(stateDir, 'timeline.log'), `upload:${decodeURIComponent(key)}\n`, { flag: 'a' })
          .then(() => res.writeHead(200).end('ok'))
          .catch(() => res.writeHead(500).end('log error'));
      });
      return;
    }
    res.writeHead(404).end('unknown route');
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const writeStub = async (name, body) => {
      const p = join(binDir, name);
      await writeFile(p, body, 'utf8');
      await chmod(p, 0o755);
    };

    await writeStub('supabase', `#!/usr/bin/env bash
set -euo pipefail
out=""
mode=""
while [ $# -gt 0 ]; do
  case "$1" in
    -f) out="$2"; shift 2 ;;
    --role-only) mode="roles"; shift ;;
    --data-only) mode="data"; shift ;;
    *) shift ;;
  esac
done
if [ "$mode" = "roles" ]; then
  printf '%s\\n' '-- roles' > "$out"
elif [ "$mode" = "data" ]; then
  cat > "$out" <<'SQL'
COPY "storage"."buckets" (id) FROM stdin;
\\.
COPY "public"."noticas_workspaces" (id) FROM stdin;
1
\\.
SQL
else
  printf '%s\\n' '-- schema' > "$out"
fi
`);

    await writeStub('psql', `#!/usr/bin/env bash
set -euo pipefail
args="$*"
if [[ "$args" == *"cron.job"* ]]; then
  echo "select cron.schedule('reminders', '* * * * *', 'select 1');"
elif [[ "$args" == *"supabase_realtime"* ]]; then
  printf '%s\n' "$args" >> "$STATE_DIR/schema_query.log"
  echo "alter publication supabase_realtime add table public.noticas_shared_lists (id, owner_id, epoch, revision, rotation_due, category_id, deleted_at);"
elif [[ "$args" == *"storage.objects"* ]]; then
  printf '%b' "\${MOCK_OBJECTS:-acc/pic1.enc\\nacc/deleted.enc\\n}"
elif [[ "$args" == *"to_regclass"* ]]; then
  echo "\${MOCK_EXISTING:-f}"
elif [[ "$args" == *"-f "* ]]; then
  prev=""
  for tok in "$@"; do
    if [ "$prev" = "-f" ]; then
      base=$(basename "$tok")
      echo "$tok" >> "$STATE_DIR/replayed_files.log"
      echo "sql:$base" >> "$STATE_DIR/timeline.log"
      if [[ "$tok" == *"data-rows.sql" ]]; then
        cp "$tok" "$STATE_DIR/data-rows.sql"
      elif [[ "$tok" == *"supabase-schemas-safe.sql" ]]; then
        cp "$tok" "$STATE_DIR/supabase-schemas-safe.sql"
      fi
    fi
    prev="$tok"
  done
fi
`);

    await writeStub('age', `#!/usr/bin/env bash
set -euo pipefail
if [ "\${MOCK_AGE_FAIL:-0}" = "1" ]; then
  printf 'partial' > "$4"
  exit 1
fi
if [ "$1" = "-r" ]; then
  cat > "$4"
elif [ "$1" = "-d" ]; then
  cat "$4"
else
  exit 1
fi
`);

    // Provide a lightweight jq stub only if system jq is not installed.
    await writeStub('jq', `#!/usr/bin/env node
const idx = process.argv.indexOf('--arg');
const val = idx >= 0 ? process.argv[idx + 2] : '';
process.stdout.write(val.split('/').map(encodeURIComponent).join('/') + '\\n');
`);

    const env = {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH}`,
      STATE_DIR: stateDir,
      SUPABASE_DB_URL: 'postgres://mock/noticas',
      SUPABASE_URL: baseUrl,
      SUPABASE_SECRET_KEY: 'test-secret',
      BACKUP_AGE_RECIPIENT: 'age1testrecipient',
    };

    // 1. Run backup.sh
    const backupRes = await run('bash', [backupScript, outDir], { env });
    const backupFile = backupRes.stdout.trim();
    assert.ok(backupFile.endsWith('.tar.gz.age'), `expected archive path, got ${backupFile}`);
    assert.match(backupRes.stderr, /skipped deleted storage object acc\/deleted\.enc/);
    const schemaQueryLog = await readFile(join(stateDir, 'schema_query.log'), 'utf8');
    assert.match(schemaQueryLog, /supabase_realtime/);
    assert.match(schemaQueryLog, /pr\.prattrs/);
    assert.match(schemaQueryLog, /pt\.attnames/);

    // 2. restore.sh must refuse when target already has tables
    await assert.rejects(
      run('bash', [restoreScript, backupFile, join(work, 'id.txt')], {
        env: { ...env, MOCK_EXISTING: 't' },
      }),
      /already has the Noticas tables/,
    );

    // 3. restore.sh succeeds on an empty project, skips missing 404 object, strips empty COPY, uploads existing object
    //    before installing storage triggers/policies and cron jobs, and normalizes trailing slash on SUPABASE_URL.
    const restoreRes = await run('bash', [restoreScript, backupFile, join(work, 'id.txt')], {
      env: { ...env, MOCK_EXISTING: 'f', SUPABASE_URL: `${baseUrl}/` },
    });
    assert.match(restoreRes.stderr, /skipped missing picture acc\/deleted\.enc/);
    assert.match(restoreRes.stderr, /Restored pictures: 1\./);

    const timeline = (await readFile(join(stateDir, 'timeline.log'), 'utf8')).trim().split('\n');
    const dataIdx = timeline.indexOf('sql:data-rows.sql');
    const uploadIdx = timeline.indexOf('upload:acc/pic1.enc');
    const schemasIdx = timeline.indexOf('sql:supabase-schemas-safe.sql');
    const cronIdx = timeline.indexOf('sql:cron.sql');
    assert.ok(dataIdx >= 0 && uploadIdx > dataIdx, `expected storage upload after data-rows.sql, got ${timeline.join(', ')}`);
    assert.ok(schemasIdx > uploadIdx, `expected supabase-schemas-safe.sql after storage upload, got ${timeline.join(', ')}`);
    assert.ok(cronIdx > uploadIdx, `expected cron.sql after storage upload, got ${timeline.join(', ')}`);

    const dataRows = await readFile(join(stateDir, 'data-rows.sql'), 'utf8');
    assert.doesNotMatch(dataRows, /COPY "storage"\."buckets"/);
    assert.match(dataRows, /COPY "public"\."noticas_workspaces"/);

    const safeSchemas = await readFile(join(stateDir, 'supabase-schemas-safe.sql'), 'utf8');
    assert.match(safeSchemas, /do \$\$ begin alter publication supabase_realtime add table public\.noticas_shared_lists \(id, owner_id, epoch, revision, rotation_due, category_id, deleted_at\); exception when duplicate_object then null; end \$\$;/);

    assert.equal(uploaded.size, 1);
    assert.equal(uploaded.get('acc/pic1.enc')?.toString('utf8'), 'ciphertext-pic-1');

    // 4. backup.sh rejects unsafe storage object paths (path traversal / leading slash)
    await assert.rejects(
      run('bash', [backupScript, outDir], {
        env: { ...env, MOCK_OBJECTS: 'acc/../../escape.enc\\n' },
      }),
      /Refusing unsafe storage object path/,
    );
    await assert.rejects(
      run('bash', [backupScript, outDir], {
        env: { ...env, MOCK_OBJECTS: '/etc/passwd\\n' },
      }),
      /Refusing unsafe storage object path/,
    );

    // 5. backup.sh leaves no partial .tar.gz.age file in outDir if encryption fails
    const failOutDir = join(work, 'fail-out');
    await mkdir(failOutDir, { recursive: true });
    await assert.rejects(
      run('bash', [backupScript, failOutDir], {
        env: { ...env, MOCK_AGE_FAIL: '1' },
      }),
    );
    assert.deepEqual(await readdir(failOutDir), []);

    // 6. restore.sh rejects unsafe storage object paths in index.txt
    const badArchiveDir = join(work, 'bad-archive');
    await mkdir(join(badArchiveDir, 'noticas-20260101-000000/storage'), { recursive: true });
    await writeFile(join(badArchiveDir, 'noticas-20260101-000000/roles.sql'), '-- roles\n');
    await writeFile(join(badArchiveDir, 'noticas-20260101-000000/schema.sql'), '-- schema\n');
    await writeFile(join(badArchiveDir, 'noticas-20260101-000000/data.sql'), 'COPY "public"."noticas_workspaces" (id) FROM stdin;\n1\n\\.\n');
    await writeFile(join(badArchiveDir, 'noticas-20260101-000000/supabase-schemas.sql'), '-- schemas\n');
    await writeFile(join(badArchiveDir, 'noticas-20260101-000000/cron.sql'), '-- cron\n');
    await writeFile(join(badArchiveDir, 'noticas-20260101-000000/storage/index.txt'), '../schema.sql\n');
    const badTar = join(work, 'bad.tar.gz.age');
    await run('tar', ['-C', badArchiveDir, '-czf', badTar, 'noticas-20260101-000000']);
    await assert.rejects(
      run('bash', [restoreScript, badTar, join(work, 'id.txt')], {
        env: { ...env, MOCK_EXISTING: 'f' },
      }),
      /Refusing unsafe storage object path/,
    );
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(work, { recursive: true, force: true });
  }
});
