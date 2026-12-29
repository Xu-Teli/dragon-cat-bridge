import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { openDb, DATA, uuid } from './store.mjs';
import { stopped } from './observe.mjs';
// Never delay completion, alter hook policy or persist unpaired chat data.
try {
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    if (input.length + chunk.length <= 2 * 1024 * 1024) input += chunk;
  }
  const info = JSON.parse(input);
  if (
    info.hookEventName === 'Stop' &&
    uuid.test(info.conversationId || '') &&
    existsSync(join(DATA, 'bridge.sqlite'))
  ) {
    const lookup = new DatabaseSync(join(DATA, 'bridge.sqlite'), { readOnly: true });
    let matched;
    try {
      matched = lookup.prepare('SELECT 1 FROM links WHERE agy=? AND closed=0').get(info.conversationId);
    } finally {
      lookup.close();
    }
    if (matched) {
      const db = openDb();
      try {
        stopped(db, info);
      } finally {
        db.close();
      }
    }
  }
} catch {}
process.stdout.write('{}');
