import { key, one, all, tx, get, put, run, now, utc, link, health, check, num, uuid } from './store.mjs';
import { alias, safeText, details } from './group.mjs?panel=1.3.1';
import { urgentAllowed, noticeRevision } from './urgent.mjs';
import { hash } from './files.mjs';
import { modelStatus } from './models.mjs';

export const PORT = 48327;
const secretHash = (s) => hash(Buffer.from(s));
const stamp = () => key(32);
const origin = (port) => 'http://127.0.0.1:' + port;
const rid = () => key(12);
export const service = (db) => get(db, 'panel:service');
export function publicProfile(db, slug) {
  check(/^[a-f0-9]{24}$/.test(slug), 'Invalid room group');
  const profile = get(db, 'page:' + slug);
  check(profile && uuid.test(profile.thread), 'Panel not registered');
  return profile;
}
export function room(db, profile, id) {
  check(typeof id === 'string' && /^[a-f0-9]{20}$/.test(id), '请选择当前线程的会话');
  const p = all(db, 'SELECT * FROM links WHERE thread=?', profile.thread).find((x) => alias(x) === id);
  check(p, '该会话不在当前聊天中');
  return p;
}
export function configurePage(db, owner, a = {}) {
  check(uuid.test(owner), 'Invalid current thread');
  const mode = a.action || 'open';
  return tx(db, () => {
    const slug = get(db, 'slug:' + owner) || rid();
    const old = get(db, 'page:' + slug);
    if (mode === 'status') {
      const svc = service(db);
      return {
        enabled: !!old,
        url: old ? origin(svc?.port || get(db, 'panel:port') || PORT) + '/room/' + slug : null,
        sync_mentions: !!old?.sync,
        online: !!svc && svc.ts > now() - 12000,
        build: svc?.build || null,
      };
    }
    if (mode === 'revoke') {
      if (old) {
        if (get(db, 'desktop:binding')?.slug === slug)
          run(db, "DELETE FROM meta WHERE k='desktop:binding' OR k LIKE 'desktop:session:%'");
        run(
          db,
          'DELETE FROM meta WHERE k=? OR k=? OR k=? OR k LIKE ? OR k LIKE ?',
          'page:' + slug,
          'slug:' + owner,
          'cursor:' + slug,
          'web-access:' + slug + ':%',
          'web-code:' + slug + ':%',
        );
      }
      return { revoked: true };
    }
    const links = all(db, 'SELECT * FROM links WHERE thread=? ORDER BY closed ASC,updated DESC', owner);
    check(links.length, '请先在当前聊天建立协作会话');
    const choice = a.link_id
      ? link(db, a.link_id, owner)
      : links.find((x) => x.id === old?.primary && !x.closed) || links[0];
    const previous = old || { thread: owner, sync: false, since: 0, primary: null };
    const sync = a.sync_mentions ?? previous.sync;
    if (sync !== previous.sync || (!choice.closed && choice.id !== previous.primary)) {
      previous.since = now();
      run(db, 'DELETE FROM meta WHERE k=?', 'cursor:' + slug);
    }
    const profile = { ...previous, sync, primary: choice.closed ? previous.primary : choice.id };
    put(db, 'slug:' + owner, slug);
    put(db, 'page:' + slug, profile);
    put(db, 'panel:enabled', true);
    const svc = service(db);
    const port = svc?.port || get(db, 'panel:port') || PORT;
    const address = origin(port) + '/room/' + slug;
    const code = stamp();
    run(
      db,
      "DELETE FROM meta WHERE (k LIKE 'web-code:%' OR k LIKE 'web-access:%') AND json_extract(v,'$.expires')<?",
      now(),
    );
    put(db, 'web-code:' + slug + ':' + secretHash(code), { expires: now() + 180000 });
    return {
      url: address + '#connect=' + code,
      bookmark: address,
      one_time: true,
      valid_for_s: 180,
      sync_mentions: sync,
      online: !!svc && svc.ts > now() - 12000,
    };
  });
}
export function exchange(db, slug, code) {
  check(/^[0-9a-f]{64}$/.test(code || ''), 'Invalid invitation');
  publicProfile(db, slug);
  return tx(db, () => {
    const path = 'web-code:' + slug + ':' + secretHash(code),
      value = get(db, path);
    check(value && value.expires >= now(), 'Expired or consumed invitation');
    run(db, 'DELETE FROM meta WHERE k=?', path);
    const access = stamp(),
      expires = now() + 14 * 86400000;
    put(db, 'web-access:' + slug + ':' + secretHash(access), { expires });
    return { access, expires };
  });
}
export function authorize(db, slug, header) {
  const code = header?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  check(code && /^[a-f0-9]{24}$/.test(slug), 'Invalid credential');
  const valid = get(db, 'web-access:' + slug + ':' + secretHash(code));
  check(valid && valid.expires >= now(), 'Sign in again');
  return publicProfile(db, slug);
}
export function setScope(db, slug, profile, selected, enabled) {
  const p = room(db, profile, selected);
  check(!p.closed || !enabled, '已归档的会话不接收点名');
  check(typeof enabled === 'boolean', '无效的设置');
  tx(db, () => {
    put(db, 'page:' + slug, {
      ...profile,
      primary: enabled ? p.id : profile.primary,
      sync: enabled,
      since: now(),
    });
    run(db, 'DELETE FROM meta WHERE k=?', 'cursor:' + slug);
  });
  return { ok: true };
}
const visible = "who IN ('codex','antigravity','human')";
function publicRow(db, row) {
  const m = details(db, row);
  const files = JSON.parse(row.files).map((f) => ({
    id: f.id,
    name: safeText(f.name),
    size: f.size,
    mime: f.mime,
    sha256: f.sha256,
    opened: get(db, 'file-read:' + f.id) || null,
  }));
  return {
    seq: row.seq,
    ts: row.ts,
    who: row.who,
    kind: row.kind,
    body: safeText(row.body),
    delivery: row.delivery,
    error: row.error ? '该条消息尚未成功送达' : null,
    files,
    ...m,
  };
}
export function snapshot(db, profile, a = {}, syncState = 'off') {
  const rows = all(db, 'SELECT * FROM links WHERE thread=? ORDER BY closed ASC,updated DESC', profile.thread);
  check(rows.length, '当前线程没有群聊记录');
  const rooms = rows.map((p) => {
    const model = modelStatus(db, p),
      stop = get(db, 'stop:' + p.id),
      last = one(
        db,
        'SELECT seq,ts,who FROM events WHERE link=? AND ' + visible + ' ORDER BY seq DESC LIMIT 1',
        p.id,
      );
    const latest = one(
      db,
      "SELECT seq,ts FROM events WHERE link=? AND who IN ('human','codex') AND delivery IN ('sending','accepted','queued') ORDER BY seq DESC LIMIT 1",
      p.id,
    );
    const latestActivity = one(
      db,
      "SELECT body,ts FROM events WHERE link=? AND kind='activity' ORDER BY seq DESC LIMIT 1",
      p.id,
    );
    const activity =
      latestActivity && latestActivity.ts >= (latest?.ts || 0)
        ? safeText(latestActivity.body).slice(0, 80)
        : null;
    const receipts = all(db, 'SELECT who,through FROM receipts WHERE link=?', p.id);
    return {
      id: alias(p),
      title: safeText(p.title),
      model: model.actual || p.model,
      modelRequested: p.model,
      modelStatus: model.match,
      state: p.closed ? 'closed' : p.state,
      active: !p.closed && !!p.agy,
      geminiUrgent: urgentAllowed(db, p),
      closed: !!p.closed,
      default: profile.primary === p.id,
      last: last?.seq || 0,
      latest: one(db, 'SELECT MAX(seq) seq FROM events WHERE link=?', p.id).seq || 0,
      activity,
      idle: !!stop?.idle && (!latest || stop.at >= latest.ts),
      receipts,
      updated: p.updated,
      pending: one(db, "SELECT count(*) n FROM jobs WHERE link=? AND status IN ('sending','queued')", p.id).n,
    };
  });
  const current = rooms.find((r) => r.id === a.room) || rooms.find((r) => r.default && !r.closed) || rooms[0];
  const p = rows.find((r) => alias(r) === current.id);
  const h = health(db),
    sync = { enabled: !!profile.sync, state: syncState };
  const limit = num(a.limit, 1, 800, 100);
  const noticeRev = noticeRevision(db, p.id);
  const revision = secretHash(
    JSON.stringify([rooms, sync, limit, current.id, h.online, h.agentapi, noticeRev]),
  ).slice(0, 24);
  if (a.revision === revision) return { unchanged: true, revision };
  const msgs = all(
    db,
    'SELECT * FROM events WHERE link=? AND ' + visible + ' ORDER BY seq DESC LIMIT ?',
    p.id,
    limit + 1,
  );
  const events = msgs
    .slice(0, limit)
    .reverse()
    .map((e) => publicRow(db, e));
  const info = all(
    db,
    "SELECT seq,kind,ts,body FROM events WHERE link=? AND who='bridge' AND kind IN ('error','expired','uncertain','cancelled','model_mismatch','no_reply') ORDER BY seq DESC LIMIT 4",
    p.id,
  ).map((r) => ({ kind: r.kind, ts: r.ts, seq: r.seq }));
  return {
    revision,
    rooms,
    current: current.id,
    online: h.online && h.agentapi,
    sync,
    events,
    more: msgs.length > limit,
    info,
  };
}
