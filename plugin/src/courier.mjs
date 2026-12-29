import { tx, run, one, all, now, link, event, state, uuid } from './store.mjs';
import { urgentAllowed } from './urgent.mjs';
const { agentArgs, conversationId, safeFailure } = await import(
  './agent.mjs' + new URL(import.meta.url).search
);
const { observe } = await import('./observe.mjs' + new URL(import.meta.url).search);
const { pump } = await import('./callback.mjs' + new URL(import.meta.url).search);
function failJob(db, q, status, detail) {
  run(db, 'UPDATE jobs SET status=? WHERE seq=?', status, q.seq);
  run(db, 'UPDATE events SET delivery=?,error=? WHERE seq=?', status, detail, q.seq);
  state(db, q.link, status, detail);
  event(db, q.link, 'bridge', status === 'failed' ? 'error' : status, detail);
}
export function claim(db, instance) {
  return tx(db, () => {
    const t = now();
    for (const q of all(
      db,
      "SELECT * FROM jobs WHERE status='sending' AND (claimed<? OR (lease!=? AND claimed<?))",
      t - 90000,
      instance,
      t - 35000,
    ))
      failJob(db, q, 'uncertain', 'Delivery interrupted; the bridge will not resend automatically.');
    for (const q of all(db, "SELECT * FROM jobs WHERE status='queued' AND expires<?", t))
      failJob(db, q, 'expired', 'Message expired before delivery.');
    const q = one(
      db,
      "SELECT j.* FROM jobs j JOIN links l ON l.id=j.link WHERE j.status='queued' AND l.closed=0 AND NOT EXISTS(SELECT 1 FROM jobs p WHERE p.link=j.link AND p.seq<j.seq AND p.status IN ('queued','sending','uncertain')) ORDER BY j.seq LIMIT 1",
    );
    if (!q) return null;
    run(db, "UPDATE jobs SET status='sending',claimed=?,lease=? WHERE seq=?", t, instance, q.seq);
    run(db, "UPDATE events SET delivery='sending' WHERE seq=?", q.seq);
    state(db, q.link, 'sending');
    return { q, p: link(db, q.link), e: one(db, 'SELECT * FROM events WHERE seq=?', q.seq) };
  });
}
export async function deliver(ctx, job) {
  const { db, log, agent, instance } = ctx;
  const { q, p, e } = job;
  let result;
  try {
    result = await agent(agentArgs(p, e, q.op, urgentAllowed(db, p)));
  } catch {
    result = { ok: false, code: 'exec', err: 'Agent invocation failed' };
  }
  const id = q.op === 'open' ? conversationId(result.out) : p.agy;
  const why = result.ok ? '' : safeFailure(result);
  log(
    'dispatch #' +
      q.seq +
      ' ' +
      q.op +
      ' ok=' +
      result.ok +
      ' has_id=' +
      !!id +
      ' bytes=' +
      String(result.out || '').length +
      (why ? ' ' + why : ''),
  );
  tx(db, () => {
    if (!one(db, "SELECT seq FROM jobs WHERE status='sending' AND seq=? AND lease=?", q.seq, instance))
      return;
    if (!result.ok) return failJob(db, q, result.timeout ? 'uncertain' : 'failed', why);
    if (!id || !uuid.test(id))
      return failJob(
        db,
        q,
        'uncertain',
        'Antigravity accepted the command but did not return a unique conversation id. No automatic resend.',
      );
    if (q.op === 'open') {
      if (one(db, 'SELECT id FROM links WHERE agy=? AND id!=?', id, p.id))
        return failJob(db, q, 'uncertain', 'Another link already owns this conversation');
      run(db, 'UPDATE links SET agy=? WHERE id=?', id, p.id);
    }
    run(db, "UPDATE jobs SET status='accepted' WHERE seq=?", q.seq);
    run(db, "UPDATE events SET delivery='accepted' WHERE seq=?", q.seq);
    if (link(db, p.id).state === 'sending')
      state(db, p.id, 'accepted', 'Agent command accepted; waiting for activity');
    event(db, p.id, 'bridge', 'accepted', 'Antigravity accepted #' + q.seq);
  });
}
export function start(ctx) {
  const version = new URL(import.meta.url).searchParams.get('build') || '1.3.1';
  if (process.env.ANTIGRAVITY_AGENTAPI_EXE && !process.env.DCB_DATA_DIR)
    import('./panel-host.mjs?build=' + version)
      .then((m) => m.attachPanel(ctx.db, version, ctx.log))
      .catch(() => ctx.log('panel startup failed'));
  let nextPoll = 0,
    nextReview = 0;
  return async function cycle() {
    pump(ctx.db);
    if (now() >= nextReview || one(ctx.db, "SELECT seq FROM jobs WHERE status='queued' LIMIT 1")) {
      const job = claim(ctx.db, ctx.instance);
      nextReview = now() + 15000;
      if (job) await deliver(ctx, job);
    }
    if (now() >= nextPoll) {
      nextPoll = now() + 650;
      const sessions = all(
        ctx.db,
        'SELECT * FROM links WHERE closed=0 AND agy IS NOT NULL AND updated>? ORDER BY last_poll LIMIT 50',
        now() - 86400000 * 7,
      );
      for (const p of sessions) {
        try {
          await observe(ctx, p);
        } catch (e) {
          ctx.log('observe ' + String(e?.code || e?.message || 'err').slice(0, 110));
        }
      }
    }
  };
}
