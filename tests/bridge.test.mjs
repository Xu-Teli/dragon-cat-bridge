import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  symlinkSync,
  readdirSync,
  copyFileSync,
} from 'node:fs';
import { resolve, join } from 'node:path';
import { randomUUID, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const folder = mkdtempSync(join(process.cwd(), 'dcb-fixture-'));
process.env.DCB_DATA_DIR = folder;
delete process.env.CODEX_THREAD_ID;
delete process.env.ANTIGRAVITY_CONVERSATION_ID;
const { openDb, put, get, one, all, run, link, now, event, health } = await import('../plugin/src/store.mjs');
const { invoke, definitions } = await import('../plugin/src/api.mjs');
const { claim, deliver } = await import('../plugin/src/courier.mjs');
const { observe, stopped } = await import('../plugin/src/observe.mjs');
const { prepare, hash, dropFolder } = await import('../plugin/src/files.mjs');
const { agentArgs, conversationId, safeFailure } = await import('../plugin/src/agent.mjs');
const { configure, dispatchCallback, ticket, confirmCallback, MARKER } =
  await import('../plugin/src/callback.mjs');
const { notifyBound } = await import('../plugin/src/codex.mjs');
const src = fileURLToPath(new URL('../plugin/src/', import.meta.url));
const thread = randomUUID(),
  other = randomUUID(),
  worker = 'w1';
let db = openDb();
const tool = (role, name, args, signal) => invoke(db, role, name, args, signal);
const call = async (name, a = {}, role = 'codex') =>
  (await tool(role, 'dc_' + name, role === 'codex' ? { thread_id: thread, ...a } : a)).data;
const cat = (name, a) => call(name, a, 'antigravity');
const opening = (a = {}) => call('open', { title: '协作回执', message: '收到后请回报', ...a });
const agent = async (args) => ({
  ok: true,
  out: JSON.stringify({ response: { conversationId: randomUUID(), prompt: args.at(-1) } }),
});
async function sendOne(fn = agent) {
  const job = claim(db, worker);
  assert.ok(job);
  await deliver({ db, agent: fn, instance: worker, log: () => {} }, job);
  return job;
}
async function paired(args = {}) {
  const sent = await opening(args);
  await sendOne();
  const p = link(db, sent.link_id);
  assert.ok(p.agy);
  return { p, a: { link_id: p.id }, sent };
}
const txt = (name, text) => ({ name, text });
const read = (a) => call('read', a);
after(() => {
  assert.equal(one(db, 'PRAGMA integrity_check').integrity_check, 'ok');
  db.close();
});

test('role-specific MCP schemas and no implicit owner when thread is missing', async () => {
  assert.ok(definitions('codex').some((t) => t.name === 'dc_callback'));
  assert.deepEqual(
    definitions('antigravity').map((t) => t.name),
    ['dc_reply', 'dc_read_file', 'dc_inbox'],
  );
  await assert.rejects(async () => tool('codex', 'dc_list', {}), /thread_id/);
  await assert.rejects(async () => tool('antigravity', 'dc_open', {}), /Unknown tool/);
  await assert.rejects(() => opening({ extra: 1 }), /Unknown argument/);
  await assert.rejects(() => opening({ model: '--bad model' }), /Invalid model/);
  process.env.CODEX_THREAD_ID = other;
  await assert.rejects(() => opening(), /Thread mismatch/);
  delete process.env.CODEX_THREAD_ID;
});
test('offline queue survives restart, two dispatchers cannot double claim, same id retries are inert', async () => {
  const arg = { request_id: 'r1', files: [txt('约定.md', 'hello')] };
  const sent = await opening(arg);
  assert.equal(sent.conversation.courier.online, false);
  assert.equal((await opening(arg)).seq, sent.seq);
  await assert.rejects(() => opening({ ...arg, message: 'new content' }), /different content/);
  db.close();
  db = openDb();
  const j = claim(db, worker);
  assert.equal(j.q.seq, sent.seq);
  const concurrent = openDb();
  assert.equal(claim(concurrent, 'other'), null);
  concurrent.close();
  const args = agentArgs(j.p, j.e, 'open');
  assert.equal(args[0], 'new-conversation');
  assert.ok(!args.at(-1).includes('hello'));
  const cid = randomUUID();
  await deliver(
    {
      db,
      instance: worker,
      agent: async () => ({
        ok: true,
        out: JSON.stringify({
          response: { newConversation: { conversationId: cid, prompt: 'also ' + randomUUID() } },
        }),
      }),
      log: () => {},
    },
    j,
  );
  const a = { link_id: sent.link_id };
  assert.equal((await call('status', a)).conversation_id, cid);
  assert.equal((await opening(arg)).delivery, 'accepted');
  assert.equal(claim(db, worker), null);
  await call('send', { ...a, message: 'hello\n"& x | y', request_id: 'follow' });
  const j2 = await sendOne();
  const follow = agentArgs(j2.p, j2.e, 'send');
  assert.deepEqual(follow.slice(0, 3), ['send-message', '--title=[GPT × Gemini] 协作回执', cid]);
  assert.ok(!follow.includes('--as-user'));
  assert.ok(follow.at(-1).endsWith('hello\n"& x | y'));
  assert.equal((await call('status', a)).conversation_id, cid);
});
test('quoted UUID in a model prompt is not a destination; diagnostic text never echoes the prompt', () => {
  const id = randomUUID();
  assert.equal(conversationId(JSON.stringify({ prompt: 'X ' + id })), null);
  assert.equal(conversationId(id), id);
  assert.equal(conversationId('Conversation ID: ' + id), id);
  assert.equal(conversationId('Conversation: ' + id + '\nConversation: ' + randomUUID()), null);
  assert.ok(!safeFailure({ err: 'private_phrase', code: 1 }).includes('private_phrase'));
});
test('separate sessions, different thread, unopened and closed links cannot borrow attachments', async () => {
  const queued = await opening({ files: [txt('私有.txt', 'A')] });
  const key = { link_id: queued.link_id, file_id: queued.files[0].id };
  await assert.rejects(() => cat('read_file', key), /unavailable|delivered/);
  await sendOne();
  const { a } = await paired();
  await assert.rejects(() => cat('read_file', { ...key, ...a }), /delivered/);
  await assert.rejects(() => call('read_file', { ...key, thread_id: other }), /not available/);
  assert.equal((await call('list', { thread_id: other })).conversations.length, 0);
  assert.equal((await cat('read_file', key)).text, 'A');
  const visible = await read({ link_id: key.link_id });
  assert.ok(visible.events[0].files[0].first_accessed_by_peer);
  process.env.ANTIGRAVITY_CONVERSATION_ID = randomUUID();
  await assert.rejects(() => cat('inbox', a), /mismatch/);
  delete process.env.ANTIGRAVITY_CONVERSATION_ID;
  await call('close', a);
  await assert.rejects(() => cat('reply', { ...a, message: 'later' }), /closed/);
  await assert.rejects(() => call('send', { ...a, message: 'later' }), /closed/);
  assert.equal((await call('close', a)).state, 'closed');
});
test('two-way text, base64, image, chunking, same filename, scoped outbox, hash tampering', async () => {
  const data = randomBytes(1024);
  const text = '甲乙丙😸'.repeat(80);
  const { p, a, sent } = await paired({
    files: [txt('同名.txt', text), { name: '同名.bin', base64: data.toString('base64') }],
  });
  const first = await cat('read_file', { ...a, file_id: sent.files[0].id, limit: 20 });
  const next = await cat('read_file', { ...a, file_id: sent.files[0].id, offset: first.next_offset });
  assert.equal(first.text + next.text, text);
  const received = await cat('read_file', { ...a, file_id: sent.files[1].id });
  assert.deepEqual(Buffer.from(received.base64, 'base64'), data);
  const pic = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2O0AAAAASUVORK5CYII=',
    'base64',
  );
  writeFileSync(join(dropFolder(p.id), '图.png'), pic);
  const reply = await cat('reply', {
    ...a,
    kind: 'result',
    in_reply_to: sent.seq,
    message: '收到了',
    files: [txt('同名.txt', '修改版'), { outbox: '图.png' }],
  });
  const view = await tool('codex', 'dc_read_file', {
    ...a,
    thread_id: thread,
    file_id: reply.files[1].id,
  });
  assert.equal(view.media[0].mimeType, 'image/png');
  assert.equal(view.data.sha256, hash(pic));
  const ret = await call('read_file', { ...a, file_id: reply.files[0].id });
  assert.equal(ret.text, '修改版');
  assert.notEqual(ret.local_path, first.local_path);
  writeFileSync(ret.local_path, '未确认');
  await assert.rejects(() => call('read_file', { ...a, file_id: reply.files[0].id }), /digest mismatch/);
});
test('path traversal, system files, invalid uploads, symlinks, oversize and wrong-role reads fail closed', async () => {
  const dir = join(folder, 'work');
  mkdirSync(dir);
  writeFileSync(join(dir, 'ref.txt'), 'original');
  writeFileSync(join(folder, 'unrelated.txt'), 'x');
  const { a, sent } = await paired({ workspace: dir, files: [{ path: 'ref.txt' }] });
  writeFileSync(join(dir, 'ref.txt'), 'changed');
  assert.equal((await cat('read_file', { ...a, file_id: sent.files[0].id })).text, 'original');
  for (const f of [
    { name: '../../x', text: 'x' },
    txt('aux.md', 'x'),
    txt('a.b:stream', 'x'),
    { path: '../unrelated.txt' },
    { path: join(dir, 'ref.txt') },
    { path: '.env' },
    { name: 'secret.key', text: 'k' },
    { name: 'z', base64: '!xyz' },
    txt('1.md', 'a'.repeat(12582913)),
  ]) {
    assert.throws(() => prepare([f], 'codex', dir, a.link_id));
  }
  await assert.rejects(
    () => cat('reply', { ...a, message: 'x', files: [{ path: 'bad' }] }),
    /Unknown argument/,
  );
  assert.throws(() => prepare([{ outbox: '..\\x' }], 'antigravity', null, a.link_id));
  const alt = join(folder, 'external');
  mkdirSync(alt);
  writeFileSync(join(alt, 'unrelated.txt'), 'x');
  const dest = join(dir, 'alias');
  symlinkSync(alt, dest, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => prepare([{ path: 'alias/unrelated.txt' }], 'codex', dir, a.link_id), /escapes/);
});
test('waiting returns progress then an independent result; cursor and read receipt are monotone', async () => {
  const { a, sent } = await paired();
  const w = call('wait', { ...a, after_seq: sent.seq, timeout_s: 3, ack: true });
  const q = await cat('reply', { ...a, kind: 'progress', message: '来了', request_id: 'same' });
  assert.equal(
    (await cat('reply', { ...a, kind: 'progress', message: '来了', request_id: 'same' })).seq,
    q.seq,
  );
  const r = await w;
  assert.equal(r.events[0].seq, q.seq);
  assert.equal(r.unread, 0);
  await cat('reply', { ...a, kind: 'result', message: '完毕', in_reply_to: sent.seq });
  const final = await call('wait', { ...a, after_seq: r.cursor, ack: true });
  assert.equal(final.events[0].kind, 'result');
  assert.ok(final.receipts.some((x) => x.who === 'antigravity' && x.through === sent.seq));
  await read({ ...a, limit: 1, ack: true });
  assert.equal((await call('status', a)).unread, 0);
  assert.equal((await call('wait', { ...a, after_seq: final.cursor, timeout_s: 1 })).timed_out, true);
  const ctl = new AbortController();
  const paused = tool(
    'codex',
    'dc_wait',
    { ...a, thread_id: thread, after_seq: final.cursor, timeout_s: 30 },
    ctl.signal,
  );
  ctl.abort();
  await assert.rejects(() => paused, /abort/i);
});
test('offline expiry, cancellation, malformed response and lost lease are never re-sent', async () => {
  const early = await opening({ ttl_s: 15 });
  run(db, 'UPDATE jobs SET expires=? WHERE seq=?', now() - 1, early.seq);
  assert.equal(claim(db, worker), null);
  assert.equal(link(db, early.link_id).state, 'expired');
  const gone = await opening();
  await call('close', { link_id: gone.link_id });
  assert.equal(claim(db, worker), null);
  const un = await opening();
  await sendOne(async () => ({ ok: true, out: '{}' }));
  assert.equal(link(db, un.link_id).state, 'uncertain');
  const ambig = await opening();
  await sendOne(async () => ({ ok: false, timeout: true, code: 'killed' }));
  assert.equal(link(db, ambig.link_id).state, 'uncertain');
  const cut = await opening();
  const job = claim(db, worker);
  await assert.rejects(() => call('close', { link_id: cut.link_id }), /in progress/);
  run(db, 'UPDATE jobs SET claimed=? WHERE seq=?', now() - 115000, cut.seq);
  assert.equal(claim(db, 'replacement'), null);
  assert.equal(link(db, cut.link_id).state, 'uncertain');
  await deliver({ db, agent, instance: worker, log: () => {} }, job);
  assert.equal(link(db, cut.link_id).agy, null);
  const bad = await opening();
  await sendOne(async () => ({ ok: false, code: 1, err: 'permission denied' }));
  assert.equal(link(db, bad.link_id).state, 'failed');
});

test('paired transcript publishes only completed public replies, never thinking, arguments or system text', async () => {
  const { p, a } = await paired();
  const brainRoot = join(folder, 'brain'),
    logDir = join(brainRoot, p.agy, '.system_generated', 'logs');
  mkdirSync(logDir, { recursive: true });
  const file = join(logDir, 'transcript.jsonl');
  const base = {
    source: 'MODEL',
    status: 'DONE',
    type: 'PLANNER_RESPONSE',
    created_at: new Date().toISOString(),
  };
  const rows = [
    { ...base, step_index: 0, type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'do_not_copy' },
    { ...base, step_index: 1, source: 'SYSTEM_SDK', content: 'do_not_copy' },
    { ...base, step_index: 2, type: 'GENERIC', content: 'do_not_copy' },
    {
      ...base,
      step_index: 3,
      tool_calls: [{ name: 'call_mcp_tool', args: { ToolName: '"dc_read_file"', Arguments: 'do_not_copy' } }],
      content: 'do_not_copy',
      thinking: 'do_not_copy',
    },
    {
      ...base,
      step_index: 4,
      thinking: 'do_not_copy',
      content: '可公开的回信\n<<<DC_FILE 短文.txt>>>\n交付样例\n<<<END_DC_FILE>>>',
    },
  ];
  const raw = rows.map((x) => JSON.stringify(x)).join('\n');
  writeFileSync(file, raw);
  observe({ db, brainRoot }, p, true);
  assert.equal((await read({ ...a, filter: 'replies' })).events.length, 0);
  appendFileSync(file, '\n');
  observe({ db, brainRoot }, link(db, p.id), true);
  const allEvents = await read(a),
    out = allEvents.events.find((e) => e.kind === 'public_reply');
  assert.ok(!JSON.stringify(allEvents).includes('do_not_copy'));
  assert.ok(allEvents.events.some((e) => e.body === 'dc_read_file'));
  assert.equal(out.files[0].name, '短文.txt');
  assert.equal((await call('read_file', { ...a, file_id: out.files[0].id })).text, '交付样例');
  run(db, 'UPDATE links SET offset=0 WHERE id=?', p.id);
  observe({ db, brainRoot }, link(db, p.id), true);
  assert.equal((await read({ ...a, filter: 'replies' })).events.length, 1);
  assert.equal(
    stopped(db, {
      hookEventName: 'Stop',
      conversationId: randomUUID(),
      terminationReason: 'ERROR',
      fullyIdle: true,
    }),
    false,
  );
  assert.equal(
    stopped(db, {
      hookEventName: 'Stop',
      conversationId: p.agy,
      terminationReason: 'NO_TOOL_CALL',
      fullyIdle: false,
    }),
    true,
  );
  assert.equal((await call('status', a)).state, 'background');
  assert.equal(
    stopped(db, {
      hookEventName: 'Stop',
      conversationId: p.agy,
      terminationReason: 'ERROR',
      fullyIdle: true,
      error: 'do_not_copy',
    }),
    true,
  );
  assert.equal((await call('status', a)).state, 'error');
  assert.ok(!JSON.stringify(await read(a)).includes('do_not_copy'));
});
test('progress does not consume the one-shot ticket, concurrent pumps notify once, only the receiver confirms', async () => {
  const { p, a } = await paired();
  let count = 0;
  const adapter = {
    enqueue: async (owner) => {
      assert.equal(owner, thread);
      count++;
      return { status: 'queued' };
    },
  };
  const opt = { action: 'arm', mode: 'queue', consent: true, confirm_queue: true };
  await assert.rejects(() => configure(db, p, { ...opt, consent: false }, adapter), /consent/);
  await assert.rejects(() => configure(db, p, { ...opt, confirm_queue: false }, adapter), /Confirm/);
  await assert.rejects(
    () => configure(db, p, { action: 'arm', consent: true }, { probe: async () => ({ available: false }) }),
    /unavailable/,
  );
  const flag = await configure(db, p, opt, adapter);
  assert.ok(flag.armed);
  const progress = await cat('reply', { ...a, kind: 'progress', message: 'still working' });
  await dispatchCallback(db, p.id, adapter);
  assert.equal(count, 0);
  assert.ok(ticket(db, p.id).armed);
  const reply = await cat('reply', { ...a, kind: 'question', message: 'private content' });
  await Promise.all(Array.from({ length: 20 }, () => dispatchCallback(db, p.id, adapter)));
  assert.equal(count, 1);
  assert.equal(ticket(db, p.id).seq, reply.seq);
  assert.equal(ticket(db, p.id).state, 'queued');
  assert.equal(ticket(db, p.id).armed, false);
  assert.throws(() => confirmCallback(db, p, { event_seq: progress.seq }), /matching/);
  confirmCallback(db, p, { event_seq: reply.seq });
  assert.equal(ticket(db, p.id).state, 'confirmed');
  assert.equal(MARKER, '龙猫桥收到回报');
  await configure(db, p, { ...opt, action: 'notify', event_seq: reply.seq }, adapter);
  assert.equal(count, 1);
  await cat('reply', { ...a, kind: 'result', message: 'done' });
  await dispatchCallback(db, p.id, adapter);
  assert.equal(count, 1);
});
test('cancel, expiration and closure prevent callbacks, including after process restart', async () => {
  for (const op of ['cancel', 'expire', 'close']) {
    const { p, a } = await paired();
    let count = 0;
    const client = {
      enqueue: async () => {
        count++;
        return { status: 'queued' };
      },
    };
    await configure(db, p, { action: 'arm', mode: 'queue', consent: true, confirm_queue: true }, client);
    if (op === 'cancel') await configure(db, p, { action: 'cancel' }, client);
    if (op === 'expire')
      put(db, 'callback:' + p.id, { ...get(db, 'callback:' + p.id), expires: now() - 100 });
    if (op === 'close') await call('close', a);
    if (op !== 'close') await cat('reply', { ...a, kind: 'result', message: 'answer' });
    db.close();
    db = openDb();
    await dispatchCallback(db, p.id, client);
    assert.equal(count, 0);
    assert.equal(ticket(db, p.id).armed, false);
  }
});
test('native callback sends only a link reference and uses an existing active or idle thread', async () => {
  const { p, a } = await paired();
  const got = [];
  const factory =
    (state = 'idle') =>
    () => ({
      start: async () => {},
      close: () => {},
      rpc: async (m, args) => {
        got.push({ m, args });
        return m === 'thread/read'
          ? { thread: { id: thread, status: { type: state } } }
          : { turn: { id: 'local-test-id' } };
      },
    });
  const resp = await notifyBound(thread, p.id, 11, 'question', factory());
  assert.equal(resp.status, 'accepted');
  assert.equal(got[1].m, 'turn/start');
  assert.equal(got[1].args.input.length, 0);
  assert.equal(got[1].args.toolOutput.name, 'dc_notice');
  assert.ok(!got[1].args.toolOutput.output.includes('private content'));
  const miss = await notifyBound(thread, p.id, 11, 'question', factory('notLoaded'));
  assert.equal(miss.status, 'unavailable');
  assert.equal(got.length, 3);
  const adapters = {
    probe: async () => ({ available: true }),
    notify: async () => ({ status: 'uncertain' }),
  };
  await configure(db, p, { action: 'arm', consent: true }, adapters);
  await cat('reply', { ...a, message: 'private content', kind: 'result' });
  await dispatchCallback(db, p.id, adapters);
  assert.equal(ticket(db, p.id).state, 'uncertain');
  assert.ok(!ticket(db, p.id).armed);
});
test('real stdio MCP frames are separate by role; malformed JSON gets an error, never a partial send', () => {
  for (const role of ['codex', 'antigravity']) {
    const frames = [
      { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { method: 'notifications/initialized' },
      { id: 2, method: 'tools/list' },
      {
        id: 3,
        method: 'tools/call',
        params: { name: role === 'codex' ? 'dc_reply' : 'dc_open', arguments: {} },
      },
    ];
    const cli = spawnSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', join(src, 'mcp.mjs'), role],
      {
        encoding: 'utf8',
        input: 'bad JSON\n' + frames.map((r) => JSON.stringify({ jsonrpc: '2.0', ...r })).join('\n') + '\n',
        windowsHide: true,
        timeout: 10000,
      },
    );
    assert.equal(cli.status, 0);
    const results = cli.stdout
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s));
    assert.equal(results.find((x) => x.id === 1).result.protocolVersion, '2025-06-18');
    assert.equal(results.find((x) => x.id === null).error.code, -32700);
    assert.equal(results.find((x) => x.id === 2).result.tools.length, definitions(role).length);
    assert.equal(results.find((x) => x.id === 3).result.isError, true);
  }
});
test('heartbeat, read-only diagnostics and dead dispatcher detection', () => {
  put(db, 'courier', { ts: now(), ready: true });
  assert.ok(health(db).online);
  put(db, 'courier', { ts: now() - 18000, ready: true });
  assert.equal(health(db).online, false);
  assert.ok(all(db, 'PRAGMA foreign_key_check').length === 0);
});

test('family plus effort maps to the exact requested variant; tier names cannot silently consume an effort', async () => {
  const { chooseModel, describeModel } = await import('../plugin/src/models.mjs');
  assert.equal(chooseModel('neon', 'high'), 'gemini-4-neon-high');
  assert.equal(chooseModel('gemini-4-neon', 'low'), 'gemini-4-neon-low');
  assert.equal(chooseModel('Helium', 'extra'), 'gemini-helium-xhigh');
  assert.equal(chooseModel('hydrogen', 'xhigh'), 'gemini-4-hydrogen-xhigh');
  assert.equal(chooseModel('gemini-4-carbon-low'), 'gemini-4-carbon-low');
  assert.throws(() => chooseModel('carbon', 'xhigh'), /Unsupported/);
  assert.throws(() => chooseModel('flash', 'high'), /choose a model family/);
  assert.throws(() => chooseModel('gemini-4-neon-high', 'low'), /complete model/);
  assert.equal(describeModel('flash', { id: 'gemini-4-hydrogen-tiered-high' }).match, 'tier_resolved');
  assert.equal(
    describeModel('gemini-4-hydrogen-high', { id: 'gemini-4-hydrogen-tiered-high' }).match,
    'matched',
  );
  const { p } = await paired({ model: 'Neon', effort: 'low' });
  assert.equal(p.model, 'gemini-4-neon-low');
});
test('a different recorded model is reported, never relabelled as the request', async () => {
  const { p, a } = await paired({ model: 'neon', effort: 'high' });
  const brainRoot = join(folder, 'models'),
    where = join(brainRoot, p.agy, '.system_generated', 'logs');
  mkdirSync(where, { recursive: true });
  const r = {
    step_index: 3,
    status: 'DONE',
    source: 'MODEL',
    type: 'PLANNER_RESPONSE',
    created_at: new Date().toISOString(),
    model: 'gemini-4-hydrogen-tiered-high',
    content: 'test',
  };
  writeFileSync(join(where, 'transcript.jsonl'), JSON.stringify(r) + '\n');
  observe({ db, brainRoot }, p, true);
  const current = await read(a);
  assert.equal(current.model.actual, r.model);
  assert.equal(current.model.match, 'different');
  assert.equal(current.model.actual_effort, 'high');
  assert.ok(current.events.some((x) => x.kind === 'model_mismatch'));
  assert.equal((await call('models', { thread_id: other })).observed.length, 0);
});
test('Stop endpoint is silent for unrelated sessions, records error and cancellation for paired sessions only', async () => {
  const { p, a } = await paired();
  for (const x of [randomUUID(), p.agy]) {
    const pkt = JSON.stringify({
      hookEventName: 'Stop',
      conversationId: x,
      terminationReason: 'USER_CANCELED',
      fullyIdle: true,
      lastUserInput: 'never-persist-this',
    });
    const child = spawnSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', join(src, 'stop.mjs')],
      { input: pkt, encoding: 'utf8', windowsHide: true },
    );
    assert.equal(child.status, 0);
    assert.equal(child.stdout, '{}');
  }
  const r = await read(a);
  assert.equal(r.events.filter((x) => x.kind === 'cancelled').length, 1);
  assert.equal(r.last_stop.status, 'cancelled');
  assert.ok(!JSON.stringify(r).includes('never-persist-this'));
});

const { humanPost, alias, details, mentions, mirror, relayMention, metaKey } =
  await import('../plugin/src/group.mjs');
const { configurePage, exchange, authorize, room, snapshot, publicProfile, setScope } =
  await import('../plugin/src/panel-data.mjs');
const { readMentions, publicAddress } = await import('../plugin/src/thread-source.mjs');
const { listen } = await import('../plugin/src/panel-host.mjs');
const to = (data) => ({ request_id: randomUUID(), ...data });
const gift = { name: '登记.txt', base64: Buffer.from('first').toString('base64') };
function address(text, extra = {}) {
  return {
    startedAtMs: now(),
    item: { id: randomUUID(), type: 'userMessage', content: [{ type: 'text', text }], ...extra },
  };
}
test('only explicit human addresses are mirrored, never prompts from tools, agents, quotes, code or email', () => {
  for (const s of [
    'plain private text',
    'abc@GPT.com',
    '@GPT-4 is a model',
    '提问 “@GPT 这句能显示吗”',
    '「@Gemini」',
    '\x60@Gemini file\x60',
    '示例：@GPT 帮我',
    '> @GPT 你好',
    '\x60\x60\x60\n@Gemini 不要同步\n\x60\x60\x60',
    '<send_user_message_question_reply>\n@GPT x\n</send_user_message_question_reply>',
    '@所有人 请注意',
    '@用户 hello',
  ]) {
    assert.equal(publicAddress(address(s)), null, s);
  }
  assert.equal(publicAddress(address('@GPT 你好', { type: 'agentMessage' })), null);
  assert.equal(publicAddress(address('@Gemini 你好', { type: 'functionCallOutput' })), null);
  assert.deepEqual(mentions('@GPT @Gemini 帮我', true), ['codex', 'antigravity']);
  assert.deepEqual(mentions('＠gpt，@GEMINI 你好', true), ['codex', 'antigravity']);
  assert.deepEqual(mentions('@用户 已完成'), ['human']);
  assert.equal(publicAddress(address('请 @Gemini 复核')).text, '请 @Gemini 复核');
});
test('private read projection follows pages, skips unaddressed items, and resumes at previous cursor', async () => {
  const items = [
    address('unrelated'),
    address('@GPT 你好'),
    address('test', { type: 'agentMessage' }),
    address('@Gemini 结果'),
  ];
  const methods = [];
  const rpc = async (method, p) => {
    assert.equal(method, 'thread/items/list');
    assert.equal(p.threadId, thread);
    methods.push(method);
    if (!p.cursor) return { data: [items[3], items[2]], nextCursor: 't' };
    return { data: [items[1], items[0]] };
  };
  const first = await readMentions(rpc, thread, now() - 10000, null);
  assert.deepEqual(
    first.selected.map((x) => x.text),
    ['@GPT 你好', '@Gemini 结果'],
  );
  assert.equal(methods.length, 2);
  assert.equal((await readMentions(rpc, thread, now() - 10000, first.head)).selected.length, 0);
  assert.equal((await readMentions(rpc, thread, now() + 10000, null)).selected.length, 0);
});
test('mention copied locally never creates a Gemini job without an explicit relay; retries are idempotent', async () => {
  const { p, a } = await paired();
  const m = { text: '@Gemini 复核一下', itemId: randomUUID(), ts: now() };
  const n = mirror(db, p, m);
  assert.equal(mirror(db, p, m), n);
  assert.equal(mirror(db, p, { text: 'private', itemId: 'x', ts: now() }), null);
  assert.equal(claim(db, worker), null);
  assert.ok(!(await cat('inbox', a)).events.find((e) => e.seq === n));
  const row = (await read(a)).events.find((e) => e.seq === n);
  assert.deepEqual(row.to, ['codex']);
  assert.equal(row.delivery, 'mirrored');
  assert.equal((await call('forward', { ...a, seq: n })).delivery, 'queued');
  assert.equal(relayMention(db, p, n).repeated, true);
  const j = await sendOne();
  assert.ok(agentArgs(j.p, j.e, 'send').at(-1).includes('用户 → Gemini'));
  assert.equal((await cat('inbox', a)).events.at(-1).seq, n);
  assert.equal(claim(db, worker), null);
  const g = mirror(db, p, { text: '@GPT 只问你', itemId: randomUUID(), ts: now() });
  assert.throws(() => relayMention(db, p, g), /Gemini/);
});
test('GPT-only upload and response never arrive in Gemini inbox or file API, no implicit notification', async () => {
  const { p, a } = await paired();
  const msgs = to({ message: '@GPT 核对', targets: ['codex'], files: [gift] });
  const r = await humanPost(db, p, msgs, async () => assert.fail('no notification expected'));
  assert.equal((await humanPost(db, p, msgs)).repeated, true);
  assert.equal(claim(db, worker), null);
  assert.equal((await call('status', a)).unread, 1);
  const inbox = await call('wait', { ...a, after_seq: r.seq - 1, ack: true, timeout_s: 1 });
  assert.equal(inbox.events[0].who, 'human');
  assert.equal(inbox.unread, 0);
  const file = inbox.events[0].files[0];
  await assert.rejects(() => cat('read_file', { ...a, file_id: file.id }), /delivered/);
  assert.equal((await call('read_file', { ...a, file_id: file.id })).text, 'first');
  const answer = await call('say', {
    ...a,
    message: '@用户 已核验',
    in_reply_to: r.seq,
    files: [txt('回复.txt', 'secret_to_user_only')],
  });
  assert.equal(answer.delivery, 'posted');
  assert.equal(claim(db, worker), null);
  assert.equal((await cat('inbox', a)).events.length, 1);
  await assert.rejects(() => cat('read_file', { ...a, file_id: answer.files[0].id }), /delivered/);
  const final = (await read(a)).events.at(-1);
  assert.deepEqual(final.mentions, ['human']);
  assert.equal(final.reply, r.seq);
  assert.deepEqual(final.to, ['human']);
});
test('Gemini-only message goes to Gemini, with quoted origin and verified upload', async () => {
  const { p, a, sent } = await paired();
  const r = await humanPost(
    db,
    p,
    to({ message: '@Gemini 看附件', targets: ['antigravity'], files: [gift], reply: sent.seq }),
  );
  assert.equal((await call('status', a)).unread, 0);
  const j = await sendOne();
  assert.equal(j.e.who, 'human');
  assert.equal(details(db, j.e).reply, sent.seq);
  const inbox = await cat('inbox', a);
  assert.equal(inbox.events.at(-1).seq, r.seq);
  assert.equal((await cat('read_file', { ...a, file_id: inbox.events.at(-1).files[0].id })).text, 'first');
  await cat('reply', { ...a, message: '@用户 读完了', in_reply_to: r.seq, kind: 'result' });
  const combined = await read(a);
  assert.equal(combined.events.at(-1).reply, r.seq);
  assert.deepEqual(combined.events.at(-1).to, ['human']);
  await cat('reply', { ...a, message: '两位都可以看。 @GPT 请复核。', in_reply_to: r.seq });
  const both = (await read(a)).events.at(-1);
  assert.deepEqual(both.to, ['human', 'codex']);
  assert.deepEqual(both.mentions, ['codex']);
  assert.equal(combined.unread, 1);
});
test('dual recipient: fixed optional marker only once and scoped receipt, never auto-queue on agent output', async () => {
  const { p, a } = await paired();
  let marks = 0;
  const spy = async (t, b, m) => {
    assert.equal(t, thread);
    assert.equal(m, 'GPT × Gemini 协作群收到消息');
    marks++;
    return { status: 'queued' };
  };
  const spec = to({ message: '@GPT @Gemini 私密测试', targets: ['antigravity', 'codex'], notify: true });
  const results = await Promise.all([humanPost(db, p, spec, spy), humanPost(db, p, spec, spy)]);
  assert.equal(marks, 1);
  assert.equal(results[0].seq, results[1].seq);
  assert.deepEqual((await call('status', a)).group_notices, [results[0].seq]);
  await sendOne();
  assert.equal(claim(db, worker), null);
  await cat('reply', { ...a, kind: 'result', message: '@GPT 已完成' });
  assert.equal(marks, 1);
  await read({ ...a, after_seq: results[0].seq - 1, limit: 1, ack: true });
  assert.equal((await call('status', a)).group_notices.length, 0);
});
test('reject invalid targets, impersonation, unexpected paths, cross-room references and archived sends', async () => {
  const { p, a } = await paired(),
    otherPair = await paired();
  for (const invalid of [
    { targets: [] },
    { targets: ['antigravity'] },
    { who: 'codex' },
    { reply: otherPair.sent.seq },
    { files: [{ path: 'x' }] },
    { message: 'unaddressed' },
    { files: [{ name: '..\\secret.txt', base64: 'YQ==' }] },
  ]) {
    await assert.rejects(() =>
      humanPost(db, p, to({ message: '@GPT 你好', targets: ['codex'], ...invalid })),
    );
  }
  await call('close', a);
  await assert.rejects(() => humanPost(db, p, to({ message: '@GPT 试试', targets: ['codex'] })), /归档/);
  assert.equal(claim(db, worker), null);
});
test('panel tickets are single-use, thread scoped, revocable and snapshots omit internal IDs, raw paths and credentials', async () => {
  const { p, a } = await paired();
  const outsider = await opening({ thread_id: other });
  await sendOne();
  const config = configurePage(db, thread, { link_id: p.id, sync_mentions: true });
  const url = new URL(config.url),
    slug = url.pathname.split('/').at(-1),
    code = url.hash.slice(9);
  const access = exchange(db, slug, code).access;
  assert.throws(() => exchange(db, slug, code));
  assert.throws(() => authorize(db, slug, 'Bearer ' + key(32)));
  const pf = authorize(db, slug, 'Bearer ' + access);
  const o = link(db, outsider.link_id);
  assert.throws(() => room(db, pf, alias(o)));
  const value = snapshot(db, pf, { room: alias(p) });
  assert.ok(value.rooms.every((r) => r.id !== alias(o)));
  for (const forbidden of [p.id, thread, p.agy, code, access, folder])
    assert.ok(!JSON.stringify(value).includes(forbidden));
  const check = snapshot(db, pf, { room: alias(p), revision: value.revision });
  assert.ok(check.unchanged);
  await cat('reply', { ...a, message: '最新回复' });
  assert.ok(!snapshot(db, pf, { room: alias(p), revision: value.revision }).unchanged);
  setScope(db, slug, pf, alias(p), false);
  assert.equal(publicProfile(db, slug).sync, false);
  configurePage(db, thread, { action: 'revoke' });
  assert.throws(() => authorize(db, slug, 'Bearer ' + access));
});
test('HTTP on loopback: requires exact origin plus authorized browser, validates downloads and never accepts remote source paths', async () => {
  const { p, a, sent } = await paired({ files: [txt('记录.txt', '联调')] });
  const http = await listen(db, {
    port: 0,
    source: { tick: () => 'ready', trim: () => {}, close: () => {} },
    notify: () => assert.fail('no live queue'),
  });
  try {
    const base = 'http://127.0.0.1:' + http.port;
    put(db, 'panel:port', http.port);
    const info = configurePage(db, thread, { link_id: p.id, sync_mentions: true });
    const url = new URL(info.url),
      slug = url.pathname.split('/').at(-1),
      code = url.hash.slice(9);
    const request = (op, body, headers = {}) =>
      fetch(base + '/p/' + slug + '/' + op, {
        method: 'POST',
        headers: { Origin: base, 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
    const shell = await fetch(base + url.pathname);
    assert.ok(shell.headers.get('content-security-policy').includes("frame-ancestors 'none'"));
    assert.ok(!(await shell.text()).includes(p.id));
    assert.equal((await request('enter', { code }, { Origin: 'https://example.org' })).status, 403);
    assert.equal((await request('snapshot', {})).status, 401);
    const entry = await (await request('enter', { code })).json();
    const auth = { Authorization: 'Bearer ' + entry.access };
    const allow = { room: alias(p), enabled: true, confirm_queue: true };
    assert.equal((await request('urgent', allow)).status, 401);
    assert.equal((await request('urgent', allow, { ...auth, Origin: 'https://example.org' })).status, 403);
    assert.equal((await request('urgent', { ...allow, confirm_queue: false }, auth)).status, 400);
    assert.equal((await request('urgent', { ...allow, enabled: 'true' }, auth)).status, 400);
    assert.equal((await request('urgent', allow, auth)).status, 200);
    assert.equal((await call('status', a)).gemini_urgent, true);
    assert.equal((await request('urgent', { room: alias(p), enabled: false }, auth)).status, 200);
    assert.equal((await call('status', a)).gemini_urgent, false);
    assert.equal((await fetch(base + '/portraits/codex.jpg')).status, 404);
    assert.equal((await request('portrait', { who: 'codex' })).status, 401);
    assert.equal((await request('portrait', { who: '../bridge.sqlite' }, auth)).status, 400);
    assert.equal((await request('portrait', { who: 'codex' }, auth)).status, 204);
    const face = Buffer.from([255, 216, 255, 224, 7, 1, 2, 3, 255, 217]);
    mkdirSync(join(folder, 'portraits'));
    writeFileSync(join(folder, 'portraits', 'codex.jpg'), face);
    const image = await request('portrait', { who: 'codex' }, auth);
    assert.equal(image.headers.get('content-type'), 'image/jpeg');
    assert.equal(image.headers.get('cache-control'), 'no-store, max-age=0');
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), face);
    assert.equal((await request('enter', { code })).status, 401);
    const result = await (await request('snapshot', { room: alias(p) }, auth)).json();
    assert.equal(result.current, alias(p));
    const f = await request('file', { room: alias(p), file: sent.files[0].id }, auth);
    assert.equal(f.headers.get('x-content-sha256'), sent.files[0].sha256);
    assert.equal(await f.text(), '联调');
    const bad = await request(
      'send',
      {
        room: alias(p),
        data: to({ targets: ['codex'], message: '@GPT 读', files: [{ path: 'C:\\other' }] }),
      },
      auth,
    );
    assert.equal(bad.status, 400);
    const close = await request('logout', {}, auth);
    assert.equal(close.status, 200);
    assert.equal((await request('portrait', { who: 'codex' }, auth)).status, 401);
    assert.equal((await request('snapshot', { room: alias(p) }, auth)).status, 401);
  } finally {
    http.close();
  }
});
const { bindDesktop, desktopSession, desktopGateway } = await import('../plugin/src/desktop.mjs');
const { portrait } = await import('../plugin/src/portraits.mjs');
const native = () =>
  desktopGateway(openDb(), {
    source: { tick: () => 'ready', trim: () => {}, close: () => {} },
    notify: () => assert.fail('no notification'),
  });
test('desktop binding is explicit, exclusive and not an implicit most-recent selection', async () => {
  const { p } = await paired();
  assert.throws(() => desktopSession(db));
  assert.throws(() => bindDesktop(db, 'not-an-id'));
  configurePage(db, thread, { link_id: p.id });
  const outsider = await opening({ thread_id: other });
  await sendOne();
  configurePage(db, other, { link_id: outsider.link_id });
  assert.equal(bindDesktop(db, thread).changed, true);
  assert.equal(bindDesktop(db, thread).changed, false);
  assert.equal(bindDesktop(db, other, 'status').bound, false);
  assert.throws(() => bindDesktop(db, other));
  const gw = native();
  try {
    const { session } = gw.open();
    await assert.rejects(() => gw.call('0'.repeat(64), 'snapshot', {}));
    await assert.rejects(() => gw.call(session, 'snapshot', { room: alias(link(db, outsider.link_id)) }));
    const r = await gw.call(session, 'snapshot', { room: alias(p) });
    assert.equal(r.current, alias(p));
    for (const k of [session, p.id, outsider.link_id, other, thread, folder])
      assert.ok(!JSON.stringify(r).includes(k));
    assert.equal(bindDesktop(db, other, 'replace').changed, true);
    await assert.rejects(() => gw.call(session, 'snapshot', {}), /授权/);
    const another = gw.open().session;
    configurePage(db, other, { action: 'revoke' });
    await assert.rejects(() => gw.call(another, 'snapshot', {}));
    assert.throws(() => gw.open());
  } finally {
    gw.close();
  }
});
test('desktop photo and file reads are bounded and revoked on unbind', async () => {
  const { p, sent } = await paired({ files: [txt('read.txt', '桌面读取')] });
  configurePage(db, thread, { link_id: p.id });
  bindDesktop(db, thread);
  const gw = native();
  try {
    const { session } = gw.open();
    const dir = join(folder, 'portraits');
    const b = Buffer.concat([Buffer.from([255, 216, 255]), randomBytes(311000), Buffer.from([255, 217])]);
    writeFileSync(join(dir, 'antigravity.jpg'), b);
    const fetchPhoto = (offset = 0) => gw.call(session, 'portrait', { who: 'antigravity', offset });
    const first = await fetchPhoto();
    assert.ok(first.next > 0 && first.bytes.length === 262144);
    const second = await fetchPhoto(first.next);
    assert.equal(second.next, null);
    assert.deepEqual(
      Buffer.concat([Buffer.from(first.bytes, 'base64'), Buffer.from(second.bytes, 'base64')]),
      b,
    );
    await assert.rejects(() => fetchPhoto(-1));
    await assert.rejects(() => gw.call(session, 'portrait', { who: 'constructor' }));
    const read = await gw.call(session, 'file', { room: alias(p), file: sent.files[0].id });
    assert.equal(Buffer.from(read.bytes, 'base64').toString(), '桌面读取');
    writeFileSync(join(dir, 'antigravity.jpg'), 'not a jpeg');
    assert.equal(portrait('antigravity'), null);
    bindDesktop(db, thread, 'unbind');
    await assert.rejects(() => fetchPhoto());
    await assert.rejects(() => gw.call(session, 'file', { room: alias(p), file: sent.files[0].id }));
  } finally {
    gw.close();
  }
});
test('desktop upload parts are room and session scoped, in memory and never accept a path', async () => {
  const { p } = await paired(),
    otherPair = await paired();
  configurePage(db, thread, { link_id: p.id });
  bindDesktop(db, thread);
  const gw = native();
  try {
    const { session } = gw.open(),
      second = gw.open().session,
      room = alias(p),
      id = randomUUID();
    const putPart = (offset, bytes) => gw.call(session, 'upload', { room, id, offset, bytes });
    const bytes = randomBytes(198030),
      data = bytes.toString('base64');
    const a = await putPart(0, data.slice(0, 262144));
    await assert.rejects(() => putPart(1, 'YWJj'));
    await assert.rejects(() => putPart(a.offset, 'bad!'));
    await putPart(a.offset, data.slice(a.offset));
    const msg = to({
      message: '@GPT 查看',
      targets: ['codex'],
      files: [{ name: '桌面测试.bin', upload: id, length: data.length }],
    });
    await assert.rejects(() => gw.call(second, 'send', { room, data: msg }));
    await assert.rejects(() => gw.call(session, 'send', { room: alias(otherPair.p), data: msg }));
    await assert.rejects(() =>
      gw.call(session, 'send', { room, data: { ...msg, files: [{ path: 'other' }] } }),
    );
    const s = await gw.call(session, 'send', { room, data: msg });
    assert.equal(claim(db, worker), null);
    const snap = await gw.call(second, 'snapshot', { room });
    assert.equal(snap.events.at(-1).seq, s.seq);
    assert.equal(snap.events.at(-1).files[0].sha256, hash(bytes));
    await assert.rejects(() => gw.call(session, 'send', { room, data: msg }));
  } finally {
    gw.close();
  }
});
test('desktop current group message to Gemini keeps one job on re-entry, no implicit reminder', async () => {
  const { p } = await paired();
  configurePage(db, thread, { link_id: p.id });
  bindDesktop(db, thread);
  const gw = native();
  try {
    const { session } = gw.open(),
      room = alias(p);
    const data = to({ message: '@Gemini 联调', targets: ['antigravity'], files: [] });
    const r = await gw.call(session, 'send', { room, data });
    assert.equal((await gw.call(session, 'send', { room, data })).repeated, true);
    assert.equal((await sendOne()).e.seq, r.seq);
    assert.equal(claim(db, worker), null);
    assert.ok((await gw.call(session, 'sync', { room, enabled: false })).ok);
    await assert.rejects(() => gw.call(session, 'open', {}));
  } finally {
    gw.close();
  }
});
