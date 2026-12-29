import { createInterface } from 'node:readline';
import { openDb } from './store.mjs';
import { readFileSync } from 'node:fs';
const db = openDb();
const role = process.argv[2];
if (!['antigravity', 'codex'].includes(role)) throw new Error('Set peer to antigravity or codex');
const version = JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url), 'utf8')).version;
const send = (id, result, error) =>
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) }) + '\n');
const tasks = new Map();
let api,
  build = '';
async function receive(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    send(null, null, { code: -32700, message: 'Invalid JSON' });
    return;
  }
  const { id, method, params = {} } = msg || {};
  if (method === 'notifications/cancelled') {
    tasks.get(params.requestId)?.abort();
    return;
  }
  if (id === undefined) return;
  try {
    if (method === 'initialize') {
      const supported = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
      return send(id, {
        protocolVersion: supported.includes(params.protocolVersion) ? params.protocolVersion : '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'dragon-cat-bridge', version },
      });
    }
    if (method === 'ping') return send(id, {});
    const revision = readFileSync(new URL('./build.txt', import.meta.url), 'utf8').trim();
    if (!api || revision !== build) {
      api = await import('./api.mjs?build=' + encodeURIComponent(revision));
      build = revision;
    }
    if (method === 'tools/list') return send(id, { tools: api.definitions(role) });
    if (method !== 'tools/call') return send(id, null, { code: -32601, message: 'Unsupported method' });
    const a = new AbortController();
    tasks.set(id, a);
    const result = await api.invoke(db, role, params.name, params.arguments || {}, a.signal);
    send(id, {
      content: [{ type: 'text', text: JSON.stringify(result.data) }, ...(result.media || [])],
    });
  } catch (e) {
    send(id, {
      isError: true,
      content: [
        {
          type: 'text',
          text: JSON.stringify({ error: String(e.message || 'Unexpected error').slice(0, 420) }),
        },
      ],
    });
  } finally {
    tasks.delete(id);
  }
}
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (line.length <= 18000000) receive(line);
  else send(null, null, { code: -32600, message: 'Request too large' });
});
rl.on('close', () => {
  for (const a of tasks.values()) a.abort();
});
