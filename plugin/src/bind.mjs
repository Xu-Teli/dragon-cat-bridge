import { openDb } from './store.mjs';
import { bindDesktop } from './desktop.mjs';
const db = openDb();
try {
  const op = process.argv[2];
  if (!['bind', 'status', 'unbind', 'replace'].includes(op))
    throw Error('Expected bind, status, unbind or replace');
  console.log(JSON.stringify(bindDesktop(db, process.env.CODEX_THREAD_ID, op)));
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  db.close();
}
