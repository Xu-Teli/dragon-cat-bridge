import { execFile } from 'node:child_process';
import { codexBin, probe, notifyBound } from './codex.mjs';
import { all, one, link, run, get, put, event, now, num, uuid, utc, check, tx, key } from './store.mjs';

// Fixed user-side queue marker. Never include the peer's prompt, title, file,
// identifiers or arbitrary text in a queued message.
export const MARKER = '龙猫桥收到回报';
export function enqueue(thread, bin = codexBin(), marker = MARKER) {
  check(uuid.test(thread), 'Invalid destination');
  const env = { ...process.env };
  for (const k of Object.keys(env))
    if (/^ANTIGRAVITY_|^CODEX_(THREAD_ID|SESSION_ID|APP_TOOLS|MCP_PARENT)/i.test(k)) delete env[k];
  return new Promise((resolve) => {
    execFile(
      bin,
      [
        'queue',
        '--thread',
        thread,
        '--message',
        marker === 'GPT × Gemini 协作群收到消息' ? marker : MARKER,
      ],
      { env, timeout: 14000, shell: false, windowsHide: true, encoding: 'utf8', maxBuffer: 1024 * 256 },
      (err) =>
        resolve(
          err
            ? {
                status: err.killed ? 'uncertain' : 'failed',
                reason: 'codex queue ' + String(err.code || 'failed'),
              }
            : {
                status: 'queued',
                note: 'Queue command returned successfully. Receipt not yet confirmed.',
              },
        ),
    );
  });
}
const allowed = new Set(['question', 'result', 'blocked', 'public_reply', 'error', 'chat']);
const ticketKey = (id) => 'callback:' + id;
export function ticket(db, id) {
  const v = get(db, ticketKey(id));
  if (!v) return { state: 'off', armed: false };
  const active = v.state === 'armed' && v.expires >= now();
  const state =
    v.state === 'armed' && !active
      ? 'expired'
      : v.state === 'sending' && v.started < now() - 45000
        ? 'uncertain'
        : v.state;
  return {
    mode: v.mode,
    state,
    armed: active,
    expires: active ? utc(v.expires) : null,
    after_seq: v.after,
    seq: v.seq || null,
    reason: v.reason || '',
    confirmed: utc(v.confirmed),
    one_shot: true,
  };
}
function next(db, id, since) {
  return one(
    db,
    "SELECT seq,kind FROM events WHERE link=? AND seq>? AND ((who='antigravity' AND kind IN ('chat','question','result','blocked','public_reply')) OR (who='bridge' AND kind='error')) ORDER BY seq LIMIT 1",
    id,
    since,
  );
}
export async function configure(db, p, a, clients = {}) {
  const mode = a.mode || 'native';
  const k = ticketKey(p.id);
  const inspect = clients.probe || probe;
  if (a.action === 'status') return ticket(db, p.id);
  if (a.action === 'probe')
    return {
      native: await inspect(p.thread),
      local_queue: 'explicit opt-in; displays a fixed marker as a user message',
      current: ticket(db, p.id),
    };
  if (a.action === 'cancel') {
    return tx(db, () => {
      const old = get(db, k);
      if (old?.state === 'armed') {
        put(db, k, { ...old, state: 'cancelled' });
        run(db, 'UPDATE links SET wake=0 WHERE id=?', p.id);
      }
      return ticket(db, p.id);
    });
  }
  check(['arm', 'notify'].includes(a.action), 'Invalid callback action');
  check(!p.closed, 'Already closed');
  check(a.consent === true, 'A one-shot callback needs explicit user consent');
  check(mode === 'native' || mode === 'queue', 'Invalid callback mode');
  if (mode === 'queue') {
    check(
      a.confirm_queue === true,
      'Queue messages display on the user side. Confirm that behavior explicitly.',
    );
    if (!clients.enqueue) codexBin();
  } else {
    const result = await inspect(p.thread);
    check(result.available, result.reason || 'Native control unavailable; use dc_wait');
  }
  tx(db, () => {
    const current = link(db, p.id);
    check(!current.closed, 'Already closed');
    const old = ticket(db, p.id);
    check(!['armed', 'sending'].includes(old.state), 'A callback is already active');
    const latest = one(db, 'SELECT MAX(seq) n FROM events WHERE link=?', p.id).n || 0;
    const since =
      a.action === 'notify' ? num(a.event_seq, 1, latest, 0) - 1 : num(a.after_seq, 0, latest, latest);
    if (a.action === 'notify') {
      const e = next(db, p.id, since);
      check(e && e.seq === a.event_seq, 'Provide an existing question, handoff or error event');
    }
    const expires = now() + num(a.duration_s, 15, 3600, 900) * 1000;
    put(db, k, { key: key(12), mode, state: 'armed', expires, after: since });
    run(db, 'UPDATE links SET wake=1 WHERE id=?', p.id);
  });
  if (a.action === 'notify') await dispatchCallback(db, p.id, clients);
  return ticket(db, p.id);
}
export async function dispatchCallback(db, id, clients = {}) {
  const k = ticketKey(id);
  const job = tx(db, () => {
    const current = get(db, k),
      p = link(db, id);
    if (!current || current.state !== 'armed' || p.closed || now() > current.expires) {
      run(db, 'UPDATE links SET wake=0 WHERE id=?', id);
      if (current?.state === 'armed') put(db, k, { ...current, state: p.closed ? 'cancelled' : 'expired' });
      return null;
    }
    const e = next(db, id, current.after);
    if (!e || !allowed.has(e.kind)) return null;
    const token = 'cb:' + id + ':' + e.seq;
    const duplicate = one(db, 'SELECT seq FROM events WHERE token=?', token);
    if (duplicate) {
      put(db, k, { ...current, state: 'already_notified', seq: e.seq });
      run(db, 'UPDATE links SET wake=0 WHERE id=?', id);
      return null;
    }
    // Commit before the external call. Uncertain attempts never auto-repeat.
    event(db, id, 'bridge', 'callback_attempt', 'One-shot ' + current.mode + ' for #' + e.seq, [], token);
    put(db, k, { ...current, state: 'sending', seq: e.seq, started: now() });
    run(db, 'UPDATE links SET wake=0 WHERE id=?', id);
    return { p, e, current };
  });
  if (!job) return;
  const { p, e, current } = job;
  let reply;
  try {
    reply =
      current.mode === 'queue'
        ? await (clients.enqueue || enqueue)(p.thread)
        : await (clients.notify || notifyBound)(p.thread, id, e.seq, e.kind);
  } catch (e2) {
    reply = { status: 'uncertain', reason: String(e2.message).slice(0, 140) };
  }
  tx(db, () => {
    const latest = get(db, k);
    if (latest?.key !== current.key) return;
    const confirmed = latest.confirmed;
    const final = confirmed ? 'confirmed' : reply.status;
    put(db, k, { ...latest, state: final, reason: reply.reason || reply.note || '' });
    event(db, id, 'bridge', 'callback', 'One-shot ' + current.mode + ' for #' + e.seq + ' → ' + final);
  });
}
export function confirmCallback(db, p, a) {
  return tx(db, () => {
    const k = ticketKey(p.id),
      old = get(db, k);
    check(
      old &&
        old.seq === a.event_seq &&
        ['queued', 'accepted', 'sending', 'confirmed', 'uncertain'].includes(old.state),
      'No matching notification',
    );
    if (!old.confirmed) {
      put(db, k, {
        ...old,
        state: 'confirmed',
        confirmed: now(),
        reason: 'Receiving Codex thread acknowledged this notification',
      });
      event(db, p.id, 'bridge', 'callback_receipt', 'Codex confirmed notification for #' + old.seq);
    }
    return ticket(db, p.id);
  });
}
export function pump(db) {
  for (const r of all(db, 'SELECT id FROM links WHERE closed=0 AND wake=1 LIMIT 8')) {
    dispatchCallback(db, r.id).catch(() => {});
  }
}
