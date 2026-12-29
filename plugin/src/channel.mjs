import {
  all,
  check,
  event,
  get,
  health,
  key,
  link,
  now,
  num,
  one,
  put,
  receipt,
  run,
  state,
  status,
  str,
  tx,
  utc,
  uuid,
} from './store.mjs';
import { prepare, storeFiles, loadFile, dropFolder } from './files.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { configure, confirmCallback, ticket } from './callback.mjs';
import { urgentAllowed, reserveUrgent, finishUrgent } from './urgent.mjs';
import { chooseModel, modelStatus, catalog } from './models.mjs';
import {
  publish,
  relayMention,
  details,
  replyRef,
  metaKey,
  pendingNotices,
  mentions,
} from './group.mjs?panel=1.3.1';
import { configurePage } from './panel-data.mjs?panel=1.3.1';

function overview(db, p) {
  const r = status(db, p),
    stop = get(db, 'stop:' + p.id);
  const ack = r.receipts.find((x) => x.who === 'codex')?.through || 0;
  const unread = one(
    db,
    "SELECT count(*) n FROM events WHERE link=? AND (who='antigravity' OR (who='human' AND delivery!='mirrored' AND EXISTS (SELECT 1 FROM meta m, json_each(m.v, '$.to') r WHERE m.k='msg:'||events.seq AND r.value='codex'))) AND seq>?",
    p.id,
    ack,
  ).n;
  const lastJob = one(
    db,
    'SELECT e.seq,e.ts,e.delivery FROM events e JOIN jobs j ON e.seq=j.seq WHERE e.link=? ORDER BY e.seq DESC LIMIT 1',
    p.id,
  );
  const lastSeen = one(
    db,
    "SELECT seq,body,ts FROM events WHERE link=? AND kind='activity' ORDER BY seq DESC LIMIT 1",
    p.id,
  );
  const mostRecentStop = stop
    ? { ...stop, at: utc(stop.at), current: !lastJob || stop.at >= lastJob.ts }
    : null;
  return {
    ...r,
    model: modelStatus(db, p),
    callback: ticket(db, p.id),
    gemini_urgent: urgentAllowed(db, p),
    group_notices: pendingNotices(db, p.id),
    unread,
    last_stop: mostRecentStop,
    last_activity: lastSeen ? { ...lastSeen, ts: utc(lastSeen.ts) } : null,
    last_outbound: lastJob ? { ...lastJob, ts: utc(lastJob.ts) } : null,
  };
}

const POST_TYPES = ['chat', 'progress', 'question', 'result', 'blocked'];
export function origin(role, a) {
  if (role === 'antigravity') return null;
  const owner = process.env.CODEX_THREAD_ID || a.thread_id;
  check(
    uuid.test(owner || ''),
    'Set thread_id to the current Codex thread UUID (PowerShell $env:CODEX_THREAD_ID)',
  );
  check(!a.thread_id || owner === a.thread_id, 'Thread mismatch');
  return owner;
}
function pair(db, role, a) {
  const p = link(db, a.link_id, origin(role, a));
  check(!p.closed || role === 'codex', 'Conversation closed');
  if (role === 'antigravity') {
    const id = process.env.ANTIGRAVITY_CONVERSATION_ID;
    if (id && p.agy) check(id === p.agy, 'Conversation mismatch');
    check(p.agy || ['sending', 'accepted', 'running'].includes(p.state), 'Conversation unavailable');
  }
  return p;
}
function tokenFor(a, who, scope) {
  if (!a.request_id) return null;
  return 'req:' + who + ':' + scope + ':' + str(a.request_id, 'request_id', 100);
}
export async function post(db, role, op, a, notify) {
  const isOpen = op === 'dc_open',
    cat = role === 'antigravity';
  check(
    (cat && op === 'dc_reply') || (!cat && (isOpen || op === 'dc_send')),
    'Unknown operation for this endpoint',
  );
  const user = origin(role, a);
  const body = str(a.message, 'message', cat ? 32000 : 5500);
  const kind = cat ? a.kind || 'chat' : 'chat';
  const urgent = cat && a.notify_gpt === true;
  check(POST_TYPES.includes(kind), 'Invalid message kind');
  const id = isOpen ? 'dc_' + key() : pair(db, role, a).id;
  const token = tokenFor(a, role, isOpen ? user : id);
  const title = isOpen ? str(a.title, 'title', 72) : null;
  const model = isOpen ? chooseModel(a.model, a.effort) : null;
  const ttl = num(a.ttl_s, 15, 86400, 900);
  const files = prepare(a.files, role, a.workspace, id);
  const out = tx(db, () => {
    if (token) {
      const dup = one(db, 'SELECT seq,link,body,kind,files FROM events WHERE token=?', token);
      if (dup) {
        const prev = link(db, dup.link, user);
        const old = cat && get(db, metaKey(dup.seq));
        check(
          dup.body === body &&
            kind === dup.kind &&
            (!cat || (Boolean(old?.urgent) === urgent && (old?.reply ?? null) === (a.in_reply_to ?? null))) &&
            (isOpen ? prev.title === title && prev.model === model : id === prev.id) &&
            JSON.stringify(JSON.parse(dup.files).map((x) => [x.name, x.sha256])) ===
              JSON.stringify(files.map((x) => [x.name, x.sha256])),
          'request_id was used for different content',
        );
        return { link_id: prev.id, seq: dup.seq, repeated: true, files: JSON.parse(dup.files) };
      }
    }
    if (isOpen) {
      run(
        db,
        'INSERT INTO links(id,thread,title,model,created,updated,state) VALUES(?,?,?,?,?,?,?)',
        id,
        user,
        title,
        model,
        now(),
        now(),
        'queued',
      );
      dropFolder(id);
    } else {
      const current = pair(db, role, a);
      check(!current.closed, 'Conversation closed');
      if (!cat) check(current.agy, 'The initial conversation has not been bound');
    }
    if (cat && a.in_reply_to != null)
      check(
        one(
          db,
          "SELECT 1 AS ok FROM events WHERE link=? AND who IN ('codex','human') AND seq=? AND delivery IN ('accepted','sending')",
          id,
          num(a.in_reply_to, 1, Number.MAX_SAFE_INTEGER),
        ),
        'Unknown or undelivered in_reply_to',
      );
    const ref = a.in_reply_to != null ? replyRef(db, { id }, a.in_reply_to) : null;
    const entries = storeFiles(db, id, role, files);
    const seq = event(db, id, role, kind, body, entries, token, cat ? 'recorded' : 'queued');
    const recipient = cat
      ? one(
          db,
          "SELECT who FROM events WHERE link=? AND who IN ('codex','human') AND delivery IN ('accepted','sending') ORDER BY seq DESC LIMIT 1",
          id,
        )?.who
      : null;
    put(db, metaKey(seq), {
      to: cat ? ['codex'] : ['antigravity'],
      mentions: mentions(body),
      reply: ref,
      via: 'bridge',
      inResponseTo: recipient || null,
      ...(urgent ? reserveUrgent(db, pair(db, role, a), seq) : {}),
    });
    if (cat) {
      if (a.in_reply_to != null) receipt(db, id, 'antigravity', a.in_reply_to);
      state(
        db,
        id,
        { blocked: 'blocked', question: 'question', result: 'reported' }[kind] || 'running',
        'dc_reply',
      );
    } else {
      run(
        db,
        'INSERT INTO jobs(seq,link,op,status,created,expires) VALUES(?,?,?,?,?,?)',
        seq,
        id,
        isOpen ? 'open' : 'send',
        'queued',
        now(),
        now() + ttl * 1000,
      );
      if (!isOpen) state(db, id, 'queued');
    }
    return { link_id: id, seq, files: entries };
  });
  const p = link(db, out.link_id, user);
  return cat
    ? {
        ...out,
        stored: true,
        delivery: 'recorded',
        ...(urgent ? await finishUrgent(db, out.link_id, out.seq, out.repeated, notify) : {}),
      }
    : {
        ...out,
        delivery: one(db, 'SELECT delivery FROM events WHERE seq=?', out.seq).delivery,
        conversation: overview(db, p),
      };
}
const modes = {
  all: '',
  messages: "AND who!='bridge'",
  replies: "AND who='antigravity'",
  incoming: "AND who IN ('codex','human')",
  important:
    "AND (who='antigravity' OR (who='human' AND delivery!='mirrored' AND EXISTS (SELECT 1 FROM meta m, json_each(m.v, '$.to') r WHERE m.k='msg:'||events.seq AND r.value='codex')) OR kind IN ('error','uncertain','closed','expired','blocked','cancelled','no_reply','model_mismatch'))",
};
export function read(db, role, a) {
  const p = pair(db, role, a),
    after = num(a.after_seq, 0, Number.MAX_SAFE_INTEGER, 0),
    limit = num(a.limit, 1, 100, 30);
  const filter = role === 'antigravity' ? 'incoming' : a.filter || 'all';
  check(Object.hasOwn(modes, filter), 'Unsupported filter');
  const rows = all(
    db,
    'SELECT seq,ts,who,kind,body,files,delivery,error FROM events WHERE link=? AND seq>? ' +
      modes[filter] +
      (role === 'antigravity' ? " AND delivery IN ('accepted','sending')" : '') +
      ' ORDER BY seq LIMIT ?',
    p.id,
    after,
    limit + 1,
  );
  const items = rows.slice(0, limit).map((row) => ({
    ...row,
    ...(row.who === 'bridge' ? {} : details(db, { ...row, link: p.id })),
    ts: utc(row.ts),
    files: JSON.parse(row.files).map((f) => ({
      ...f,
      first_accessed_by_peer: utc(get(db, 'file-read:' + f.id)),
    })),
  }));
  const cursor = items.at(-1)?.seq ?? after;
  if (a.ack === true && items.length) {
    tx(db, () => {
      receipt(db, p.id, role, cursor);
      if (role !== 'codex') return;
      let changed = false;
      for (const e of items) {
        if (!e.alert || !(e.who === 'human' || (e.who === 'antigravity' && e.urgent))) continue;
        const k = metaKey(e.seq),
          v = get(db, k);
        if (['sending', 'queued', 'uncertain'].includes(v?.alert)) {
          put(db, k, { ...v, alert: 'confirmed' });
          e.alert = 'confirmed';
          changed = true;
        }
      }
      if (changed) put(db, 'notice-rev:' + p.id, key(8));
    });
  }
  const summary =
    role === 'codex'
      ? overview(db, p)
      : { state: p.state, outbox: dropFolder(p.id), gemini_urgent: urgentAllowed(db, p) };
  return { link_id: p.id, events: items, cursor, has_more: rows.length > limit, ...summary };
}
export async function wait(db, role, a, signal) {
  const end = now() + num(a.timeout_s, 1, 50, 25) * 1000;
  const args = { ...a, filter: a.filter || 'important' };
  while (true) {
    const r = read(db, role, args);
    if (r.events.length || r.state === 'closed' || signal?.aborted || now() >= end)
      return { ...r, timed_out: !r.events.length && now() >= end };
    await delay(Math.min(250, Math.max(1, end - now())), undefined, { signal });
  }
}
export async function action(db, role, name, a, signal) {
  if (['dc_open', 'dc_reply', 'dc_send'].includes(name)) return { data: await post(db, role, name, a) };
  if (name === 'dc_read_file') {
    const p = pair(db, role, a);
    if (role === 'antigravity')
      check(
        one(
          db,
          "SELECT f.id FROM files f JOIN events e ON e.link=f.link, json_each(e.files) j WHERE f.link=? AND f.id=? AND f.who IN ('codex','human') AND e.who=f.who AND e.delivery IN ('accepted','sending') AND json_extract(j.value,'$.id')=f.id",
          p.id,
          a.file_id,
        ),
        'No delivered file in this conversation',
      );
    const result = loadFile(db, p.id, a.file_id, a);
    if (role !== result.data.who && !get(db, 'file-read:' + a.file_id)) {
      tx(db, () => {
        if (!get(db, 'file-read:' + a.file_id)) put(db, 'file-read:' + a.file_id, now());
      });
    }
    return result;
  }
  if (name === 'dc_inbox' || name === 'dc_read') return { data: read(db, role, a) };
  check(role === 'codex', 'Unsupported endpoint');
  if (name === 'dc_panel') return { data: configurePage(db, origin(role, a), a) };
  if (name === 'dc_wait') return { data: await wait(db, role, a, signal) };
  if (name === 'dc_health')
    return {
      data: {
        ...health(db),
        build: get(db, 'build') || null,
        thread_present: uuid.test(process.env.CODEX_THREAD_ID || ''),
      },
    };
  if (name === 'dc_models') {
    const owner = origin(role, a);
    const rows = all(db, 'SELECT * FROM links WHERE thread=? ORDER BY updated DESC LIMIT 200', owner);
    const seen = rows.map((p) => modelStatus(db, p)).filter((x) => x.actual);
    return {
      data: {
        families: catalog(),
        tiers: ['flash', 'flash_lite', 'pro'],
        routing:
          'These are supported input forms, not the account entitlement list. An unavailable model can fall back. Check model.actual and model.match.',
        observed: [
          ...new Map(
            seen.map((x) => [
              x.requested + '|' + x.actual,
              { requested: x.requested, actual: x.actual, match: x.match },
            ]),
          ).values(),
        ],
      },
    };
  }
  if (name === 'dc_list') {
    const owner = origin(role, a);
    return {
      data: {
        conversations: all(
          db,
          'SELECT * FROM links WHERE thread=? ' +
            (a.include_closed ? '' : 'AND closed=0 ') +
            'ORDER BY updated DESC LIMIT ?',
          owner,
          num(a.limit, 1, 100, 20),
        ).map((p) => overview(db, p)),
        courier: health(db),
      },
    };
  }
  const p = pair(db, role, a);
  if (name === 'dc_say') return { data: publish(db, p, a) };
  if (name === 'dc_forward') return { data: relayMention(db, p, a.seq) };
  if (name === 'dc_status') return { data: overview(db, p) };
  if (name === 'dc_callback')
    return { data: a.action === 'confirm' ? confirmCallback(db, p, a) : await configure(db, p, a) };
  if (name === 'dc_close') {
    return {
      data: tx(db, () => {
        if (!link(db, p.id).closed) {
          check(
            !one(db, "SELECT seq FROM jobs WHERE link=? AND status='sending'", p.id),
            'Delivery is in progress. Check again after it settles.',
          );
          const prior = get(db, 'callback:' + p.id);
          if (prior?.state === 'armed')
            run(db, "UPDATE meta SET v=json_set(v,'$.state','cancelled') WHERE k=?", 'callback:' + p.id);
          run(db, "UPDATE events SET delivery='cancelled' WHERE link=? AND delivery='queued'", p.id);
          run(db, "UPDATE jobs SET status='cancelled' WHERE link=? AND status='queued'", p.id);
          run(db, "UPDATE links SET closed=1,wake=0,state='closed' WHERE id=?", p.id);
          run(db, 'DELETE FROM meta WHERE k IN (?,?)', 'urgent:' + p.id, 'urgent-until:' + p.id);
          event(
            db,
            p.id,
            'bridge',
            'closed',
            'Closed locally. Existing Antigravity chat and files are retained.',
          );
        }
        return status(db, link(db, p.id));
      }),
    };
  }
  throw new Error('Unknown tool');
}
