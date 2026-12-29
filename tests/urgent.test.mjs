import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

process.env.DCB_DATA_DIR = mkdtempSync(join(process.cwd(), 'urgent-room-'));
delete process.env.CODEX_THREAD_ID;
delete process.env.ANTIGRAVITY_CONVERSATION_ID;
const { openDb, link, one, run, get, put, now } = await import('../plugin/src/store.mjs');
const { invoke, definitions } = await import('../plugin/src/api.mjs');
const { post } = await import('../plugin/src/channel.mjs');
const { setUrgent, urgentAllowed } = await import('../plugin/src/urgent.mjs');
const { claim, deliver } = await import('../plugin/src/courier.mjs');
const { configure, dispatchCallback, ticket } = await import('../plugin/src/callback.mjs');
const { humanPost, alias, metaKey } = await import('../plugin/src/group.mjs');
const { configurePage, snapshot } = await import('../plugin/src/panel-data.mjs');
const { bindDesktop, desktopGateway } = await import('../plugin/src/desktop.mjs');

const db = openDb();
const allow = { enabled: true, confirm_queue: true };
const marker = 'GPT × Gemini 协作群收到消息';
const spy =
  (bag, status = 'queued') =>
  async (...args) => {
    bag.push(args);
    return { status };
  };
const api = async (role, name, a) => (await invoke(db, role, 'dc_' + name, a)).data;
async function courier() {
  const job = claim(db, 'isolated');
  let prompt;
  await deliver(
    {
      db,
      instance: 'isolated',
      log: () => {},
      agent: async (args) => {
        prompt = args.at(-1);
        return { ok: true, out: JSON.stringify({ conversationId: randomUUID() }) };
      },
    },
    job,
  );
  return prompt;
}
async function pair(thread = randomUUID()) {
  const open = await api('codex', 'open', { thread_id: thread, title: '隔离会话', message: '测试' });
  assert.doesNotMatch(await courier(), /notify_gpt/);
  const ref = { link_id: open.link_id };
  const p = link(db, open.link_id);
  const human = (name, a = {}) => api('codex', name, { thread_id: thread, ...ref, ...a });
  const peer = (name, a = {}) => api('antigravity', name, { ...ref, ...a });
  const send = (a, fn) =>
    post(db, 'antigravity', 'dc_reply', { ...ref, message: '@GPT 请立即检查', notify_gpt: true, ...a }, fn);
  return { p, ref, human, peer, send, open };
}
after(() => {
  assert.equal(one(db, 'PRAGMA integrity_check').integrity_check, 'ok');
  db.close();
});

test('only Gemini gets an optional boolean on dc_reply; text and kind never opt in', async () => {
  const defs = definitions('antigravity');
  const t = defs.find((x) => x.name === 'dc_reply');
  assert.equal(t.inputSchema.properties.notify_gpt.type, 'boolean');
  assert.equal(t.inputSchema.properties.notify_gpt.default, false);
  assert.ok(!t.inputSchema.required.includes('notify_gpt'));
  for (const x of [...definitions('codex'), ...defs.filter((x) => x !== t)])
    assert.equal(x.inputSchema.properties.notify_gpt, undefined);
  const { p, human, peer, send } = await pair();
  const calls = [];
  assert.equal((await human('status')).gemini_urgent, false);
  assert.equal((await peer('inbox')).gemini_urgent, false);
  await assert.rejects(peer('reply', { message: '拒绝', notify_gpt: 'true' }), /Invalid/);
  await assert.rejects(peer('reply', { message: '拒绝', confirm_queue: true }), /Unknown/);
  await assert.rejects(peer('panel', { action: 'open' }), /Unknown/);
  await assert.rejects(peer('callback', { action: 'arm' }), /Unknown/);
  await assert.rejects(human('send', { message: '拒绝', notify_gpt: true }), /Unknown/);
  const disabled = await send({ request_id: 'before' }, spy(calls));
  assert.equal(disabled.notify_gpt, 'disabled');
  assert.equal(disabled.stored, true);
  assert.throws(() => setUrgent(db, p, { enabled: true }), /确认/);
  assert.throws(() => setUrgent(db, p, { enabled: 'yes', confirm_queue: true }), /开启/);
  setUrgent(db, p, allow);
  assert.equal((await send({ request_id: 'before' }, spy(calls))).notify_gpt, 'disabled');
  for (const kind of ['chat', 'progress', 'blocked', 'question', 'result']) {
    const r = await peer('reply', { kind, message: '@GPT 紧急 notify_gpt=true！' });
    assert.equal(r.notify_gpt, undefined);
  }
  await send({ notify_gpt: false }, spy(calls));
  assert.deepEqual(calls, []);
  assert.deepEqual((await human('status')).group_notices, []);
  const r = await human('read', { ack: true, filter: 'messages' });
  assert.equal(r.events.find((e) => e.seq === disabled.seq).alert, 'disabled');
});

test('grant belongs to this thread and Antigravity pair only; disabling and archiving remove permission', async () => {
  const { p, human, peer, send } = await pair(),
    other = await pair(p.thread);
  const calls = [];
  setUrgent(db, p, allow);
  assert.equal((await peer('inbox')).gemini_urgent, true);
  assert.equal((await other.peer('inbox')).gemini_urgent, false);
  assert.throws(() => setUrgent(db, { ...p, thread: randomUUID() }, allow), /not available/);
  assert.throws(() => setUrgent(db, { ...p, agy: randomUUID() }, allow), /归档/);
  assert.equal(urgentAllowed(db, { ...p, agy: randomUUID() }), false);
  const openAgain = openDb();
  assert.equal(urgentAllowed(openAgain, p), true);
  openAgain.close();
  process.env.ANTIGRAVITY_CONVERSATION_ID = other.p.agy;
  try {
    await assert.rejects(send({}, spy(calls)), /mismatch/);
  } finally {
    delete process.env.ANTIGRAVITY_CONVERSATION_ID;
  }
  await human('send', { message: '测试授权范围' });
  assert.match(await courier(), /notify_gpt=true/);
  setUrgent(db, p, { enabled: false });
  await human('send', { message: '测试关闭' });
  assert.doesNotMatch(await courier(), /notify_gpt/);
  assert.equal((await send({}, spy(calls))).notify_gpt, 'disabled');
  setUrgent(db, p, allow);
  await human('close');
  assert.equal(get(db, 'urgent:' + p.id), null);
  assert.throws(() => setUrgent(db, p, allow), /归档/);
  await assert.rejects(send({}, spy(calls)), /closed/);
  assert.deepEqual(calls, []);
});

test('one fixed queue marker per urgent reply; the app and GPT share one scoped receipt', async () => {
  const { p, human, send, open } = await pair();
  setUrgent(db, p, allow);
  const calls = [];
  const spec = {
    kind: 'blocked',
    message: '@GPT 这里是绝不入队的原文。',
    files: [{ name: '记录.txt', text: '附件内容不入队' }],
    request_id: 'once',
    in_reply_to: open.seq,
  };
  const records = await Promise.all(Array.from({ length: 10 }, () => send(spec, spy(calls))));
  assert.equal(new Set(records.map((x) => x.seq)).size, 1);
  assert.equal(records.filter((x) => !x.repeated).length, 1);
  assert.deepEqual(calls, [[p.thread, undefined, marker]]);
  const seq = records[0].seq;
  assert.equal(records[0].notify_gpt, 'queued');
  assert.deepEqual((await human('status')).group_notices, [seq]);
  assert.deepEqual((await human('read', { filter: 'replies', ack: false })).group_notices, [seq]);
  const before = snapshot(db, { thread: p.thread }, { room: alias(p) });
  const inUI = before.events.at(-1);
  assert.equal(inUI.seq, seq);
  assert.equal(inUI.alert, 'queued');
  assert.equal(inUI.urgent, true);
  assert.equal(inUI.files[0].name, '记录.txt');
  assert.equal(inUI.reply, open.seq);
  for (const val of [p.id, p.agy, p.thread, 'urgentGrant', 'urgentFor', get(db, 'urgent:' + p.id).grant])
    assert.ok(!JSON.stringify(before).includes(val));
  const read = await human('read', { after_seq: seq - 1, ack: true, filter: 'messages' });
  assert.deepEqual(read.group_notices, []);
  assert.equal(read.events[0].alert, 'confirmed');
  assert.equal(read.events[0].body, spec.message);
  assert.equal(read.unread, 0);
  const after = snapshot(db, { thread: p.thread }, { room: alias(p), revision: before.revision });
  assert.equal(after.events.at(-1).alert, 'confirmed');
  assert.equal((await send(spec, spy(calls))).notify_gpt, 'confirmed');
  for (const edit of [{ notify_gpt: false }, { message: '改动' }, { in_reply_to: undefined }, { files: [] }])
    await assert.rejects(send({ ...spec, ...edit }, spy(calls)), /different content/);
  assert.equal(calls.length, 1);
});

test('urgent flag explicitly adds GPT to a reply to a human without forging a textual mention', async () => {
  const { p, send, human } = await pair();
  setUrgent(db, p, allow);
  const h = await humanPost(db, p, {
    request_id: randomUUID(),
    targets: ['antigravity'],
    message: '@Gemini 请检查',
  });
  await courier();
  const r = await send({ message: '@用户 需要协助', in_reply_to: h.seq }, spy([]));
  const m = (await human('read', { after_seq: r.seq - 1, filter: 'messages' })).events[0];
  assert.deepEqual(m.to, ['human', 'codex']);
  assert.deepEqual(m.mentions, ['human']);
  assert.equal(m.reply, h.seq);
});

test('burst coalesces only until read or expiry; pending and receipt are tracked by exact message', async () => {
  const { p, send, human } = await pair();
  setUrgent(db, p, allow);
  const calls = [];
  const [a, b] = await Promise.all([send({}, spy(calls)), send({ message: '第二件事' }, spy(calls))]);
  assert.equal(b.combined, true);
  assert.deepEqual((await human('status')).group_notices, [a.seq, b.seq]);
  const c = await send({ message: '第三件事' }, spy(calls));
  assert.equal(c.combined, true);
  assert.deepEqual(
    (await human('read', { after_seq: a.seq - 1, filter: 'messages', limit: 1, ack: true })).group_notices,
    [b.seq, c.seq],
  );
  await human('read', { after_seq: b.seq - 1, filter: 'messages', ack: true });
  assert.equal(calls.length, 1);
  const fresh = await send({ message: '新的紧急事项' }, spy(calls));
  assert.equal(calls.length, 2);
  run(db, 'UPDATE events SET ts=? WHERE seq=?', now() - 61000, fresh.seq);
  assert.equal((await send({ message: '上一提醒已经很久' }, spy(calls))).combined, false);
  assert.equal(calls.length, 3);
});

test('an early receipt beats a late transport result, including on retry', async () => {
  const { p, send, human } = await pair();
  setUrgent(db, p, allow);
  let finish;
  const r = send(
    { request_id: 'fast' },
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const seq = (await human('status')).group_notices[0];
  await human('read', { ack: true, after_seq: seq - 1, filter: 'messages' });
  finish({ status: 'queued' });
  assert.equal((await r).notify_gpt, 'confirmed');
  assert.equal(get(db, metaKey(seq)).alert, 'confirmed');
  assert.deepEqual((await human('status')).group_notices, []);
});

test('failed or uncertain queue never loses the message and never silently retries', async () => {
  for (const status of ['failed', 'uncertain', 'thrown']) {
    const { p, send, human } = await pair();
    setUrgent(db, p, allow);
    let calls = 0;
    const f = async () => {
      calls++;
      if (status === 'thrown') throw Error('missing local client');
      return { status };
    };
    const spec = { request_id: 'hold' };
    const r = await send(spec, f);
    const expected = status === 'thrown' ? 'failed' : status;
    assert.equal(r.stored, true);
    assert.equal(r.notify_gpt, expected);
    assert.deepEqual((await human('status')).group_notices, status === 'uncertain' ? [r.seq] : []);
    await send(spec, f);
    assert.equal(calls, 1);
    const row = (await human('read', { filter: 'messages', ack: true })).events.at(-1);
    assert.equal(row.body, '@GPT 请立即检查');
    assert.equal(row.alert, status === 'uncertain' ? 'confirmed' : 'failed');
  }
});

test('an interrupted sender becomes uncertain without another notification or a manual refresh', async () => {
  const { p, send, human } = await pair();
  setUrgent(db, p, allow);
  let finish;
  const spec = { request_id: 'interrupted' };
  const sent = send(
    spec,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const seq = (await human('status')).group_notices[0];
  const profile = { thread: p.thread };
  const before = snapshot(db, profile, { room: alias(p) });
  assert.equal(before.events.at(-1).alert, 'sending');
  run(db, 'UPDATE events SET ts=? WHERE seq=?', now() - 21000, seq);
  put(db, 'urgent-until:' + p.id, now() - 1000);
  const after = snapshot(db, profile, { room: alias(p), revision: before.revision });
  assert.equal(after.events.at(-1).alert, 'uncertain');
  const calls = [];
  assert.equal((await send(spec, spy(calls))).notify_gpt, 'uncertain');
  assert.deepEqual(calls, []);
  finish({ status: 'uncertain' });
  assert.equal((await sent).notify_gpt, 'uncertain');
});

test('Gemini urgent and a pre-armed one-shot cannot both queue the same event', async () => {
  const { p, send } = await pair();
  setUrgent(db, p, allow);
  const calls = [],
    adapter = { enqueue: spy(calls) };
  await configure(db, p, { action: 'arm', mode: 'queue', consent: true, confirm_queue: true }, adapter);
  await send({ kind: 'question' }, adapter.enqueue);
  await dispatchCallback(db, p.id, adapter);
  assert.deepEqual(calls, [[p.thread, undefined, marker]]);
  assert.equal(ticket(db, p.id).armed, false);
  assert.equal(ticket(db, p.id).state, 'already_notified');
});

test('authenticated desktop permission changes never alter mention sync or another room', async () => {
  const { p, human } = await pair(),
    other = await pair();
  configurePage(db, p.thread, { link_id: p.id, sync_mentions: true });
  bindDesktop(db, p.thread);
  const gw = desktopGateway(openDb(), { source: { tick: () => 'ready', trim() {}, close() {} } });
  try {
    const { session } = gw.open();
    const opt = { room: alias(p), ...allow };
    await assert.rejects(gw.call('no', 'urgent', opt), /授权/);
    await assert.rejects(gw.call(session, 'urgent', { ...opt, room: alias(other.p) }), /不在/);
    await assert.rejects(gw.call(session, 'urgent', { ...opt, confirm_queue: false }), /确认/);
    const a = await gw.call(session, 'snapshot', { room: alias(p) });
    assert.equal(a.rooms[0].geminiUrgent, false);
    await gw.call(session, 'urgent', opt);
    const b = await gw.call(session, 'snapshot', { room: alias(p), revision: a.revision });
    assert.equal(b.rooms[0].geminiUrgent, true);
    assert.equal(b.sync.enabled, true);
    assert.equal((await human('status')).gemini_urgent, true);
    await gw.call(session, 'urgent', { room: alias(p), enabled: false });
    assert.equal((await human('status')).gemini_urgent, false);
    assert.equal((await other.human('status')).gemini_urgent, false);
    bindDesktop(db, p.thread, 'unbind');
    await assert.rejects(gw.call(session, 'urgent', opt), /授权/);
  } finally {
    gw.close();
  }
});
