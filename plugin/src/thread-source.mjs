// Private read-only projection. No thread/start, resume, injection, or other
// chat access. Never cache an unaddressed message or an agent/tool output.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { get, put, one, now, link, uuid, check } from './store.mjs';
import { codexBin } from './codex.mjs';
import { mirror, mentions } from './group.mjs';
import { hash } from './files.mjs';

export function publicAddress(entry) {
  const item = entry?.item;
  if (item?.type !== 'userMessage' || !Array.isArray(item.content) || typeof item.id !== 'string')
    return null;
  const text = item.content
    .filter((c) => c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join('\n')
    .trim();
  if (
    !mentions(text, true).length ||
    text.includes('<send_user_message_question_reply>') ||
    text.startsWith('[Team Bus')
  )
    return null;
  const ts = entry.startedAtMs ?? entry.completedAtMs;
  if (!Number.isSafeInteger(ts)) return null;
  return { itemId: item.id, text, ts };
}
function createReader(bin) {
  const env = { ...process.env };
  for (const k of Object.keys(env))
    if (/^(ANTIGRAVITY_|CODEX_(THREAD_ID|SESSION_ID|APP_TOOLS|MCP_PARENT)|PLUGIN_|GEMINI_API_KEY)/i.test(k))
      delete env[k];
  const p = spawn(
    bin,
    ['app-server', '--stdio', '-c', 'features.plugins=false', '-c', 'features.remote_plugin=false'],
    { env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] },
  );
  let serial = 0,
    closed = false;
  const pending = new Map();
  function send(v) {
    if (!closed && p.stdin.writable) p.stdin.write(JSON.stringify(v) + '\n');
  }
  const rpc = (method, params) =>
    new Promise((done, fail) => {
      if (closed) return fail(new Error('closed'));
      const id = ++serial;
      const timer = setTimeout(() => {
        pending.delete(id);
        fail(new Error('timeout'));
      }, 10000);
      pending.set(id, { done, fail, timer });
      send({ method, id, params });
    });
  const lines = createInterface({ input: p.stdout, crlfDelay: Infinity });
  lines.on('line', (s) => {
    let message;
    try {
      message = JSON.parse(s);
    } catch {
      return;
    }
    if (message?.method) {
      if (message.id != null) send({ id: message.id, error: { code: -32601, message: 'Read-only panel' } });
      return;
    }
    const r = pending.get(message?.id);
    if (!r) return;
    pending.delete(message.id);
    clearTimeout(r.timer);
    if (message.error) r.fail(new Error('read:' + Number(message.error.code)));
    else r.done(message.result);
  });
  function close() {
    if (closed) return;
    closed = true;
    lines.close();
    p.stdin.end();
    for (const r of pending.values()) {
      clearTimeout(r.timer);
      r.fail(new Error('disconnected'));
    }
    pending.clear();
    if (p.exitCode == null)
      setTimeout(() => {
        if (p.exitCode == null) p.kill();
      }, 1800).unref();
  }
  p.stderr.resume();
  p.on('error', close);
  p.on('exit', close);
  p.stdin.on('error', close);
  const start = async () => {
    await rpc('initialize', {
      clientInfo: { name: 'dragon_cat_panel', version: '1.3.1', title: 'Shared mentions' },
      capabilities: { experimentalApi: true },
    });
    send({ method: 'initialized', params: {} });
  };
  return { rpc, start, close };
}
export async function readMentions(rpc, threadId, since, previous) {
  check(uuid.test(threadId), 'Invalid thread id');
  const selected = [],
    seen = new Set();
  let cursor,
    head,
    complete = false,
    pages = 0;
  do {
    const page = await rpc('thread/items/list', {
      threadId,
      limit: 20,
      sortDirection: 'desc',
      ...(cursor ? { cursor } : {}),
    });
    if (!Array.isArray(page?.data)) throw Error('Invalid thread items');
    for (const entry of page.data) {
      const id = entry?.item?.id,
        ts = entry?.startedAtMs ?? entry?.completedAtMs;
      const key = typeof id === 'string' ? hash(Buffer.from(id)) : null;
      if (!head && key) head = key;
      if ((key && key === previous) || (Number.isSafeInteger(ts) && ts < since - 5000)) {
        complete = true;
        break;
      }
      if (!Number.isSafeInteger(ts) || ts < since || !id || seen.has(id)) continue;
      seen.add(id);
      const candidate = publicAddress(entry);
      if (candidate) selected.push(candidate);
    }
    cursor = page.nextCursor;
    if (!cursor || !page.data.length) complete = true;
    pages++;
  } while (!complete && pages < 60);
  return { selected: selected.reverse(), head, limited: !complete };
}
export function observer(db, options = {}) {
  const streams = new Map();
  let reader, connecting;
  async function connect() {
    if (!reader) {
      const client = options.client || createReader(options.bin || codexBin());
      reader = client;
      connecting = client.start();
    }
    await connecting;
    return reader;
  }
  const sync = async (s) => {
    const pref = get(db, 'page:' + s.slug);
    if (!pref?.sync || !pref.primary || !pref.since || !uuid.test(pref.thread)) return;
    const p = one(
      db,
      'SELECT * FROM links WHERE thread=? AND id=? AND closed=0 AND agy IS NOT NULL',
      pref.thread,
      pref.primary,
    );
    if (!p) {
      s.status = 'paused';
      return;
    }
    const latest = get(db, 'cursor:' + s.slug);
    const client = await connect();
    const result = await readMentions(client.rpc, pref.thread, pref.since, latest?.last);
    if (s.stopped) return;
    const still = get(db, 'page:' + s.slug);
    if (!still?.sync || still.primary !== p.id || still.since !== pref.since) return;
    for (const info of result.selected) mirror(db, p, info);
    if (result.head && result.head !== latest?.last) put(db, 'cursor:' + s.slug, { last: result.head });
    s.status = result.limited ? 'limited' : 'ready';
  };
  function tick(slug) {
    const pref = get(db, 'page:' + slug);
    if (!pref?.sync) {
      streams.delete(slug);
      return 'off';
    }
    let s = streams.get(slug);
    if (!s) {
      s = { slug, status: 'connecting', next: 0, busy: false, stopped: false };
      streams.set(slug, s);
    }
    s.last = now();
    if (!s.busy && now() >= s.next) {
      s.busy = true;
      sync(s)
        .catch((e) => {
          s.status = 'offline';
          reader?.close();
          reader = null;
          connecting = null;
        })
        .finally(() => {
          s.busy = false;
          s.next = now() + (s.status === 'offline' ? 15000 : 1800);
        });
    }
    return s.status;
  }
  function trim() {
    for (const [slug, s] of streams)
      if (now() - s.last > 20000) {
        s.stopped = true;
        streams.delete(slug);
      }
    if (!streams.size && reader) {
      reader.close();
      reader = null;
      connecting = null;
    }
  }
  function close() {
    for (const s of streams.values()) s.stopped = true;
    streams.clear();
    trim();
  }
  return { tick, trim, close };
}
