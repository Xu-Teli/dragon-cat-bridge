import { one, all, run, put, get, tx, key, link, now, utc, event, str, num, check, state } from './store.mjs';
import { prepare, storeFiles, hash } from './files.mjs';
import { enqueue } from './callback.mjs?panel=1.2.0';
import { urgentState } from './urgent.mjs';

// A room's public alias is not an API credential. Never send a bridge capability
// or the desktop thread id to the browser.
export const alias = (p) => hash(Buffer.from('room/' + p.id)).slice(0, 20);
export const safeText = (s) =>
  String(s ?? '')
    .replace(/\bdc_[a-f0-9]{32}\b/gi, '[配对号]')
    .replace(/#connect=[a-f0-9]{48,}/gi, '[连接凭据]')
    .replace(/(?:http:\/\/127\.0\.0\.1:\d+\/)?room\/[a-f0-9]{16,64}#\S+/gi, '[群聊链接]');
export const metaKey = (n) => 'msg:' + n;
export const roles = { cat: 'antigravity', dragon: 'codex', human: 'human' };
export function mentions(text, native = false) {
  // Only explicit addresses in ordinary user text, never an example in code,
  // a quoted message, API envelope, email or tool's XML reply.
  if (
    typeof text !== 'string' ||
    !text.trim() ||
    /^\s*<(?:[a-z][\w_.:-]*|!)/i.test(text) ||
    /^\s*[{[]\s*"[^"]+"\s*:/.test(text)
  )
    return [];
  let skip = null;
  const plain = text
    .split(/\r?\n/)
    .map((line) => {
      const fence = line.match(/^\s*([~\x60]{3,})/);
      if (fence) {
        if (!skip) skip = fence[1][0];
        else if (skip === fence[1][0]) skip = null;
        return '';
      }
      return skip ||
        /^\s*(?:>|[|]|(?:例子|示例|比如|例如|格式|演示|命令示例|测试用例|引用)\s*[：:])/u.test(line)
        ? ''
        : line;
    })
    .join('\n')
    .replace(
      /\x60[^\x60\n]*\x60|“[^”\n]*”|「[^」\n]*」|『[^』\n]*』|‘[^’\n]*’|"[^"\n]*"|'[^'\n]*'|https?:\/\/\S+|\]\([^)]*\)/gu,
      ' ',
    );
  const targets = new Set();
  for (const m of plain.matchAll(
    /(?:^|[\s，。！、？；：,:!?;）(（【\[])[@＠](Gemini|GPT|所有人|全体|我|你|用户)(?=$|[\s，。！、？；：,:!?;）)】\]～~…]|请|能否|帮|你|麻烦|你好)/giu,
  )) {
    if (m[1].toLowerCase() === 'gemini') targets.add('antigravity');
    else if (m[1].toLowerCase() === 'gpt') targets.add('codex');
    else if (!native && ['全体', '所有人'].includes(m[1])) {
      targets.add('codex');
      targets.add('antigravity');
    } else if (!native) targets.add('human');
  }
  return [...targets];
}
export function details(db, row) {
  const saved = get(db, metaKey(row.seq)) || {};
  const tags = saved.mentions || mentions(row.body);
  let target =
    saved.to || (row.who === 'codex' ? ['antigravity'] : row.who === 'antigravity' ? ['codex'] : []);
  if (row.who === 'antigravity') {
    const direct = saved.reply
      ? one(
          db,
          "SELECT who FROM events WHERE seq=? AND link=? AND delivery IN ('accepted','sending')",
          saved.reply,
          row.link,
        )
      : null;
    const explicit = tags.filter((w) => w === 'codex' || w === 'human');
    if (direct) target = Array.from(new Set([direct.who, ...explicit]));
    else if (explicit.length) target = explicit;
    else if (saved.inResponseTo === 'human') target = ['human'];
    if (saved.urgent && !target.includes('codex')) target = [...target, 'codex'];
  }
  return {
    to: target,
    mentions: tags,
    via: saved.via || 'bridge',
    reply: saved.reply || null,
    alert: urgentState(saved, row.ts) || null,
    ...(saved.urgent
      ? { urgent: true, combined: Boolean(saved.urgentFor && saved.urgentFor !== row.seq) }
      : {}),
  };
}
export function replyRef(db, p, v) {
  if (v == null) return null;
  const seq = num(v, 1, Number.MAX_SAFE_INTEGER);
  const e = one(
    db,
    "SELECT seq FROM events WHERE link=? AND seq=? AND who IN ('codex','antigravity','human')",
    p.id,
    seq,
  );
  check(e, '引用的消息不在本群');
  return e.seq;
}
function queue(db, id, seq) {
  run(
    db,
    "INSERT INTO jobs(seq,link,op,status,created,expires) VALUES(?,?,'send','queued',?,?)",
    seq,
    id,
    now(),
    now() + 900000,
  );
  state(db, id, 'queued');
}
function active(db, p) {
  const x = link(db, p.id, p.thread);
  check(!x.closed && x.agy, '该会话已归档或尚未接通');
  return x;
}
export function relayMention(db, p, seq) {
  return tx(db, () => {
    active(db, p);
    const item = one(
      db,
      "SELECT * FROM events WHERE link=? AND seq=? AND who='human'",
      p.id,
      num(seq, 1, Number.MAX_SAFE_INTEGER),
    );
    check(item, '未找到这条点名消息');
    const m = details(db, item);
    check(
      m.via === 'codex-mention' && m.mentions.includes('antigravity'),
      '只能转交明确点名 Gemini 的原消息',
    );
    if (item.delivery !== 'mirrored') return { seq, delivery: item.delivery, repeated: true };
    str(item.body, '点名内容', 5500);
    run(db, "UPDATE events SET delivery='queued' WHERE seq=?", seq);
    put(db, metaKey(seq), { ...m, to: [...new Set([...m.to, 'antigravity'])] });
    queue(db, p.id, seq);
    return { seq, delivery: 'queued' };
  });
}
export function mirror(db, p, { text, itemId, ts }) {
  const tags = mentions(text, true);
  if (!tags.length || !itemId || text.length > 64000 || !Number.isSafeInteger(ts)) return null;
  const token = 'native:' + hash(Buffer.from(p.thread + '\n' + itemId));
  return tx(db, () => {
    if (!link(db, p.id, p.thread).agy || link(db, p.id).closed) return null;
    const old = one(db, 'SELECT seq FROM events WHERE token=?', token);
    if (old) return old.seq;
    const seq = event(db, p.id, 'human', 'chat', safeText(text), [], token, 'mirrored');
    run(db, 'UPDATE events SET ts=? WHERE seq=?', ts, seq);
    put(db, metaKey(seq), { via: 'codex-mention', to: ['codex'], mentions: tags });
    return seq;
  });
}
export function publish(db, p, a) {
  // Codex may post a public response to the human without waking Antigravity.
  const body = str(a.message, 'message', 32000),
    files = prepare(a.files, 'codex', a.workspace, p.id);
  const token = a.request_id ? 'public:' + p.id + ':' + str(a.request_id, 'request_id', 100) : null;
  return tx(db, () => {
    active(db, p);
    const reply = replyRef(db, p, a.in_reply_to);
    const seen = token && one(db, 'SELECT * FROM events WHERE token=?', token);
    if (seen) {
      check(
        seen.body === body &&
          JSON.parse(seen.files)
            .map((x) => x.sha256)
            .join() === files.map((x) => x.sha256).join() &&
          details(db, seen).reply === reply,
        'request_id already used',
      );
      return { seq: seen.seq, repeated: true };
    }
    const f = storeFiles(db, p.id, 'codex', files);
    const seq = event(db, p.id, 'codex', 'chat', body, f, token, 'posted');
    put(db, metaKey(seq), { to: ['human'], mentions: mentions(body), via: 'panel', reply });
    return { seq, delivery: 'posted', files: f };
  });
}
export async function humanPost(db, p, a, notify = enqueue) {
  check(a && typeof a === 'object' && !Array.isArray(a), '消息格式无效');
  const okKeys = ['request_id', 'message', 'files', 'reply', 'targets', 'notify'];
  check(
    Object.keys(a).every((k) => okKeys.includes(k)),
    '消息参数无效',
  );
  const msg = str(a.message, '消息', 5500);
  const tags = mentions(msg).filter((t) => t !== 'human');
  check(
    tags.length > 0 &&
      Array.isArray(a.targets) &&
      tags.length === a.targets.length &&
      tags.every((t) => a.targets.includes(t)),
    '请选择要联系的成员，并确认 @ 名单',
  );
  const cat = tags.includes('antigravity'),
    dragon = tags.includes('codex');
  const ring = a.notify === true;
  check(a.notify === undefined || typeof a.notify === 'boolean', '提醒参数无效');
  check(!ring || dragon, '提醒前请先点名 GPT');
  const token = 'panel:' + p.id + ':' + str(a.request_id, '发送编号', 100);
  const fs = a.files || [];
  check(
    Array.isArray(fs) &&
      fs.every(
        (x) =>
          x &&
          typeof x === 'object' &&
          Object.keys(x).every((k) => ['name', 'base64'].includes(k)) &&
          typeof x.base64 === 'string',
      ),
    '请直接选择文件，不能提交路径',
  );
  const pending = prepare(fs, 'human', null, p.id);
  const result = tx(db, () => {
    active(db, p);
    const quote = replyRef(db, p, a.reply);
    const dupe = one(db, 'SELECT * FROM events WHERE token=? AND link=?', token, p.id);
    if (dupe) {
      const old = details(db, dupe);
      check(
        dupe.body === msg &&
          old.reply === quote &&
          Boolean(old.alert) === ring &&
          JSON.stringify(JSON.parse(dupe.files).map((f) => [f.name, f.sha256])) ===
            JSON.stringify(pending.map((f) => [f.name, f.sha256])),
        '这是另一条消息，请重新发送',
      );
      return { seq: dupe.seq, repeated: true, notify: old.alert };
    }
    const f = storeFiles(db, p.id, 'human', pending);
    const seq = event(db, p.id, 'human', 'chat', msg, f, token, cat ? 'queued' : 'recorded');
    put(db, metaKey(seq), {
      to: tags,
      mentions: tags,
      via: 'panel',
      reply: quote,
      alert: ring ? 'sending' : null,
    });
    if (cat) queue(db, p.id, seq);
    return { seq };
  });
  if (!ring || result.repeated) return result;
  // Only an explicit click in the authenticated UI can reach this branch.
  // No text from peers enters Codex as user input.
  let outcome;
  try {
    outcome = await notify(p.thread, undefined, 'GPT × Gemini 协作群收到消息');
  } catch {
    outcome = { status: 'failed' };
  }
  tx(db, () => {
    const k = metaKey(result.seq),
      cur = get(db, k);
    if (cur?.alert === 'sending') put(db, k, { ...cur, alert: outcome.status });
    event(db, p.id, 'bridge', 'user_notice', 'Codex notification #' + result.seq + ' ' + outcome.status);
  });
  return { ...result, notify: outcome.status };
}
export function pendingNotices(db, id) {
  const rows = all(
    db,
    "SELECT e.seq FROM events e JOIN meta m ON m.k='msg:'||e.seq WHERE e.link=? " +
      "AND (e.who='human' OR (e.who='antigravity' AND json_extract(m.v,'$.urgent')=1)) " +
      "AND json_extract(m.v,'$.alert') IN ('sending','queued','uncertain') ORDER BY e.seq",
    id,
  );
  return rows.map((row) => row.seq);
}
