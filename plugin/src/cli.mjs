import { readFileSync } from 'node:fs';
import { openDb } from './store.mjs';
import { definitions, invoke } from './api.mjs';
const [op, filename] = process.argv.slice(2);
if (!op || op === 'help') {
  console.log(
    'node cli.mjs <name> [request.json]  (default: JSON from stdin)\n' +
      definitions('codex')
        .map((t) => t.name + '  ' + t.description)
        .join('\n'),
  );
} else {
  const db = openDb();
  try {
    const raw = filename
      ? readFileSync(filename, 'utf8')
      : process.stdin.isTTY
        ? ''
        : readFileSync(0, 'utf8');
    const a = JSON.parse(raw.replace(/^\uFEFF/, '').trim() || '{}');
    const r = await invoke(db, 'codex', op.startsWith('dc_') ? op : 'dc_' + op, a);
    process.stdout.write(JSON.stringify(r.media ? { ...r.data, media: r.media } : r.data, null, 2) + '\n');
  } catch (e) {
    process.stderr.write(JSON.stringify({ error: e.message }) + '\n');
    process.exitCode = 1;
  } finally {
    db.close();
  }
}
