import { openDb, get, put, now, tx, key, DATA } from '../../src/store.mjs';
import { existsSync, readFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { execFile } from 'node:child_process';

const db = openDb();
const version = JSON.parse(readFileSync(new URL('../../plugin.json', import.meta.url), 'utf8')).version;
const instance = key(12);
const bin = process.env.ANTIGRAVITY_AGENTAPI_EXE;
const ready = !!(bin && existsSync(bin));
const ownDir = fileURLToPath(new URL('.', import.meta.url));
let shuttingDown = false;
const log = (s) => {
  try {
    appendFileSync(join(DATA, 'courier.log'), new Date().toISOString() + ' ' + s + '\n', { mode: 0o600 });
  } catch {}
};
function claim() {
  return tx(db, () => {
    const old = get(db, 'courier');
    if (old && old.instance !== instance && old.ts > now() - 9000 && old.ts <= now() + 5000) {
      try {
        process.kill(old.pid, 0);
        return false;
      } catch {}
    }
    put(db, 'courier', { ts: now(), instance, pid: process.pid, ready, version });
    return true;
  });
}
function agent(args, timeout = 22000) {
  return new Promise((resolve) => {
    if (!ready) return resolve({ ok: false, code: 'no_agentapi' });
    execFile(
      bin,
      ['agentapi', ...args],
      { encoding: 'utf8', shell: false, windowsHide: true, timeout, maxBuffer: 1024 * 1024, cwd: ownDir },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          timeout: !!err?.killed,
          code: err?.code || 0,
          out: stdout || '',
          err: stderr || '',
        });
      },
    );
  });
}
process.once('SIGINT', () => {
  shuttingDown = true;
});
process.once('SIGTERM', () => {
  shuttingDown = true;
});
let previous = 0,
  worker,
  revision = '',
  busy = false;
log(
  'start v' +
    version +
    ' pid=' +
    process.pid +
    ' agentapi=' +
    ready +
    ' dedicated_data=' +
    Boolean(process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR),
);
const heartbeat = setInterval(() => {
  try {
    if (!claim()) shuttingDown = true;
  } catch {}
}, 2500);
const revisionPath = new URL('../../src/build.txt', import.meta.url);
while (!shuttingDown) {
  try {
    if (!previous && !claim()) {
      await sleep(3200);
      continue;
    }
    if (now() - previous >= 2000) {
      previous = now();
      const current = existsSync(revisionPath) ? readFileSync(revisionPath, 'utf8').trim() : '';
      if (current && current !== revision && /^[a-zA-Z0-9._-]{1,40}$/.test(current)) {
        const mod = await import('../../src/courier.mjs?build=' + current);
        worker = mod.start({ db, agent, log, instance, ready });
        revision = current;
        put(db, 'build', current);
        log('loaded ' + current);
      }
    }
    if (worker && ready && !busy) {
      busy = true;
      try {
        await worker();
      } finally {
        busy = false;
      }
    }
  } catch (e) {
    log(
      'worker error ' +
        String(e?.code || e?.name || 'unknown') +
        ' ' +
        String(e?.message || '')
          .slice(0, 160)
          .replace(/[\r\n]/g, ' '),
    );
    await sleep(2000);
  }
  await sleep(350);
}
clearInterval(heartbeat);
try {
  tx(db, () => {
    if (get(db, 'courier')?.instance === instance) put(db, 'courier', { ts: 0, ready: false, version });
  });
} catch {}
db.close();
