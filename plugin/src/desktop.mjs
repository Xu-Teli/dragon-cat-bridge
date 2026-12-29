// The desktop app has one explicit local binding. Opening it from another chat
// never changes the selected source or reads the conversation that opened it.
import { check, get, put, run, now, num, uuid, key, tx, openDb } from './store.mjs';
import { publicProfile, room, snapshot, setScope } from './panel-data.mjs';
import { humanPost, relayMention } from './group.mjs';
import { setUrgent } from './urgent.mjs';
import { portrait } from './portraits.mjs';
import { observer } from './thread-source.mjs';
import { loadFile, hash } from './files.mjs';

const binding = 'desktop:binding';
const sessionKey = (s) => 'desktop:session:' + hash(Buffer.from(s));
const stale = '协作群授权已结束。请在原 Codex 聊天中重新绑定插件。';
const noGroup = '还没有绑定协作群。请在已配对的原聊天里说“把这个群绑定到本地插件”。';
export function bindDesktop(db, thread, action = 'bind') {
  check(uuid.test(thread), '缺少当前聊天标识，不能自动选择会话。');
  return tx(db, () => {
    const slug = get(db, 'slug:' + thread);
    const old = get(db, binding);
    if (action === 'status') return { bound: Boolean(old && old.slug === slug && get(db, 'page:' + slug)) };
    check(slug && publicProfile(db, slug).thread === thread, '请先在本聊天打开协作群。');
    if (action === 'unbind') {
      check(old?.slug === slug, '当前聊天没有绑定此插件。');
      run(db, "DELETE FROM meta WHERE k=? OR k LIKE 'desktop:session:%'", binding);
      return { bound: false };
    }
    check(action === 'bind' || action === 'replace', '未知操作');
    if (old?.slug === slug) return { bound: true, changed: false };
    check(
      !old || !get(db, 'page:' + old.slug) || action === 'replace',
      '已绑定另一个群。确认切换后再重新绑定。',
    );
    put(db, binding, { slug, mark: key(16) });
    run(db, "DELETE FROM meta WHERE k LIKE 'desktop:session:%'");
    return { bound: true, changed: true };
  });
}
export function desktopSession(db) {
  return tx(db, () => {
    const active = get(db, binding);
    check(active && get(db, 'page:' + active.slug), noGroup);
    const session = key(32);
    run(db, "DELETE FROM meta WHERE k LIKE 'desktop:session:%' AND json_extract(v,'$.expires')<?", now());
    put(db, sessionKey(session), { mark: active.mark, expires: now() + 24 * 3600 * 1000 });
    return { session };
  });
}
function grant(db, token) {
  check(typeof token === 'string' && /^[0-9a-f]{64}$/.test(token), stale);
  const active = get(db, binding),
    lease = get(db, sessionKey(token));
  check(
    lease && active && lease.mark === active.mark && lease.expires >= now() && get(db, 'page:' + active.slug),
    stale,
  );
  return { slug: active.slug, profile: publicProfile(db, active.slug) };
}
function chunk(buf, offset) {
  const start = num(offset, 0, buf.length, 0);
  const end = Math.min(buf.length, start + 192 * 1024);
  return {
    bytes: buf.subarray(start, end).toString('base64'),
    size: buf.length,
    next: end < buf.length ? end : null,
  };
}
export function desktopGateway(db = openDb(), options = {}) {
  const reader = options.source || observer(db);
  const timer = setInterval(() => reader.trim(), 6000);
  timer.unref();
  const pending = new Map();
  function trim() {
    for (const [id, item] of pending) if (item.until < now()) pending.delete(id);
  }
  async function call(session, op, a) {
    const { slug, profile } = grant(db, session);
    check(a && typeof a === 'object' && !Array.isArray(a), '参数格式无效');
    if (op === 'snapshot') {
      if (a.room) room(db, profile, a.room);
      return snapshot(db, profile, a, reader.tick(slug));
    }
    if (op === 'portrait') return chunk(portrait(a.who) || Buffer.alloc(0), a.offset);
    const p = room(db, profile, a.room);
    if (op === 'file') return chunk(loadFile(db, p.id, a.file, { raw: true }).bytes, a.offset);
    if (op === 'sync') return setScope(db, slug, profile, a.room, a.enabled);
    if (op === 'urgent') return setUrgent(db, p, a);
    if (op === 'relay') return relayMention(db, p, a.seq);
    if (op === 'upload') {
      trim();
      check(
        typeof a.id === 'string' &&
          uuid.test(a.id) &&
          typeof a.bytes === 'string' &&
          /^[A-Za-z0-9+/]*={0,2}$/.test(a.bytes) &&
          a.bytes.length <= 262144 &&
          a.bytes.length % 4 === 0,
        '附件分段无效',
      );
      const slot = session + ':' + p.id + ':' + a.id;
      if (a.offset === 0) {
        check(pending.size < 24 || pending.has(slot), '待上传文件过多，请稍后重试');
        pending.set(slot, { text: '', until: now() + 180000 });
      }
      const f = pending.get(slot);
      check(
        f && f.text.length === a.offset && f.text.length + a.bytes.length <= 16777216,
        '附件分段已过期，请重新发送',
      );
      const total = Array.from(pending.values()).reduce((n, x) => n + x.text.length, 0);
      check(total + a.bytes.length <= 48 * 1024 * 1024, '请完成其他附件的上传后再试');
      f.text += a.bytes;
      f.until = now() + 180000;
      return { offset: f.text.length };
    }
    if (op === 'send') {
      trim();
      const message = a.data;
      check(message && Array.isArray(message.files) && message.files.length <= 8, '附件格式无效');
      const items = [];
      const files = message.files.map((f) => {
        check(
          f && Object.keys(f).every((k) => ['name', 'upload', 'length'].includes(k)) && uuid.test(f.upload),
          '只允许在群内选择附件',
        );
        const slot = session + ':' + p.id + ':' + f.upload;
        const file = pending.get(slot);
        check(file && file.text.length === f.length && !items.includes(slot), '请重新上传附件');
        items.push(slot);
        return { name: f.name, base64: file.text };
      });
      const result = await humanPost(db, p, { ...message, files }, options.notify);
      for (const slot of items) pending.delete(slot);
      return result;
    }
    throw Error('不支持该操作');
  }
  const clean = setInterval(trim, 30000);
  clean.unref();
  return {
    open: () => desktopSession(db),
    call,
    close: () => {
      clearInterval(timer);
      clearInterval(clean);
      pending.clear();
      reader.close();
      db.close();
    },
  };
}
