import { realpathSync, existsSync, readSync, openSync, closeSync, lstatSync, fstatSync } from 'node:fs';
import { join, relative } from 'node:path';
import { homedir } from 'node:os';
import { uuid, one, run, link, event, now, tx, state, check, put, get } from './store.mjs';
import { prepare, storeFiles } from './files.mjs';
import { recordModel } from './models.mjs';

const MAX_CHUNK = 4 * 1024 * 1024;
const DUPLICATE = /^dc_[a-f0-9]{32}$/;
const finalStates = new Set([
  'question',
  'reported',
  'blocked',
  'error',
  'cancelled',
  'expired',
  'failed',
  'uncertain',
  'closed',
]);
function publicToolName(c) {
  const raw = c?.name === 'call_mcp_tool' ? c.args?.ToolName || c.args?.tool_name || c.name : c?.name;
  return (
    String(raw || 'tool')
      .replace(/[^A-Za-z0-9_.:-]/g, '')
      .slice(0, 70) || 'tool'
  );
}
function eventOnce(db, p, token, who, kind, body, files = []) {
  if (one(db, 'SELECT 1 FROM events WHERE token=?', token)) return null;
  return event(db, p.id, who, kind, body, files, token, who === 'antigravity' ? 'observed' : null);
}
function asFileMessage(db, p, s) {
  const payload = [];
  const text = s.replace(
    /^<<<DC_FILE ([^<>\r\n]{1,118})>>>\r?\n([\s\S]*?)\r?\n<<<END_DC_FILE>>>[ \t]*\r?$/gm,
    (_, name, body) => {
      if (payload.length >= 8) return _;
      payload.push({ name, text: body });
      return '[附件 ' + name + ']';
    },
  );
  if (!payload.length) return { body: s, files: [] };
  try {
    return {
      body: text,
      files: storeFiles(db, p.id, 'antigravity', prepare(payload, 'antigravity', null, p.id)),
    };
  } catch {
    return { body: s, files: [] };
  }
}
function applyLine(db, p, s) {
  const step = s?.step_index;
  if (!Number.isInteger(step) || s.status !== 'DONE') return;
  const token = 'step:' + p.id + ':' + step + ':' + String(s.created_at || '').slice(0, 35);
  if (s.type === 'USER_INPUT' && s.source === 'USER_EXPLICIT') {
    eventOnce(db, p, token, 'bridge', 'activity', 'A user message reached the paired conversation');
    return;
  }
  if (s.type !== 'PLANNER_RESPONSE' || s.source !== 'MODEL') return;
  recordModel(db, p, s);
  const current = link(db, p.id);
  if (current.closed) return;
  const latest = one(
    db,
    "SELECT seq,ts,who FROM events WHERE link=? AND who IN ('codex','human') AND delivery IN ('accepted','sending') ORDER BY seq DESC LIMIT 1",
    p.id,
  );
  const stamp = Date.parse(s.created_at || '');
  const fresh = !latest || !stamp || stamp + 1200 >= latest.ts;
  if (Array.isArray(s.tool_calls) && s.tool_calls.length) {
    const names = [...new Set(s.tool_calls.slice(0, 10).map(publicToolName))].join(', ');
    if (
      eventOnce(db, p, token, 'bridge', 'activity', names) &&
      fresh &&
      !finalStates.has(current.state) &&
      current.state !== 'queued'
    ) {
      const idle = get(db, 'stop:' + p.id);
      if (!idle || !stamp || idle.at < stamp) state(db, p.id, 'running', names);
    }
    return;
  }
  if (typeof s.content !== 'string' || !s.content.trim() || !fresh) return;
  if (one(db, 'SELECT 1 FROM events WHERE token=?', token)) return;
  const boundary =
    one(
      db,
      "SELECT MAX(seq) n FROM events WHERE link=? AND (kind IN ('turn_end','stop','public_reply','no_reply') OR (who IN ('codex','human') AND delivery IN ('accepted','sending')))",
      p.id,
    )?.n || 0;
  const explicit = one(
    db,
    "SELECT seq,body FROM events WHERE link=? AND seq>? AND who='antigravity' AND delivery='recorded' AND kind!='progress' ORDER BY seq DESC LIMIT 1",
    p.id,
    boundary,
  );
  const text = s.content
    .trim()
    .replace(/dc_[a-f0-9]{32}/g, '[paired]')
    .slice(0, 64000);
  if (explicit && !text.includes('<<<DC_FILE ')) {
    eventOnce(
      db,
      p,
      token,
      'bridge',
      'turn_end',
      'Agent published a final reply after reporting through MCP.',
    );
  } else {
    const out = asFileMessage(db, p, text);
    const added = eventOnce(db, p, token, 'antigravity', 'public_reply', out.body, out.files);
    if (added && latest?.who === 'human') put(db, 'msg:' + added, { inResponseTo: 'human', via: 'bridge' });
  }
  if (!finalStates.has(current.state) && current.state !== 'queued')
    state(db, p.id, 'replied', 'Public reply observed');
}
function collect(path, offset) {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    if (size === offset) return null;
    if (size < offset) offset = 0;
    const block = Buffer.alloc(Math.min(MAX_CHUNK, size - offset));
    const n = readSync(fd, block, 0, block.length, offset);
    const end = block.subarray(0, n).lastIndexOf(10);
    if (end < 0) {
      if (n === MAX_CHUNK) return { end: offset + n, lines: [], oversize: true };
      return null;
    }
    const body = block.subarray(0, end).toString('utf8');
    const lines = [];
    for (const line of body.split('\n')) {
      if (!line.includes('PLANNER_RESPONSE') && !line.includes('USER_INPUT')) continue;
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      if (row.type === 'PLANNER_RESPONSE' && row.source === 'MODEL') {
        lines.push({
          step_index: row.step_index,
          type: row.type,
          status: row.status,
          source: row.source,
          model: row.model,
          created_at: row.created_at,
          tool_calls: row.tool_calls?.map((c) => ({ name: publicToolName(c) })),
          content: row.tool_calls?.length ? undefined : row.content,
        });
      } else if (row.type === 'USER_INPUT')
        lines.push({
          step_index: row.step_index,
          type: row.type,
          status: row.status,
          source: row.source,
          created_at: row.created_at,
        });
    }
    return { end: offset + end + 1, lines };
  } finally {
    closeSync(fd);
  }
}
export function observe({ db, brainRoot, log }, p, force = false) {
  if (p.closed || !uuid.test(p.agy || '') || !DUPLICATE.test(p.id)) return;
  const t = now(),
    age = t - p.updated;
  if (!force && t - p.last_poll < (age < 90000 ? 500 : age < 15 * 60000 ? 4000 : 30000)) return;
  const root = brainRoot || join(homedir(), '.gemini', 'antigravity', 'brain');
  const path = join(root, p.agy, '.system_generated', 'logs', 'transcript.jsonl');
  if (!existsSync(path)) {
    if (age > 30000 && t - p.last_poll > 15000) run(db, 'UPDATE links SET last_poll=? WHERE id=?', t, p.id);
    return;
  }
  const rel = relative(realpathSync(root), realpathSync(path));
  check(
    rel === join(p.agy, '.system_generated', 'logs', 'transcript.jsonl') &&
      !lstatSync(path).isSymbolicLink(),
    'Unexpected transcript location',
  );
  const result = collect(path, p.offset);
  if (!result) {
    if (t - p.last_poll > 5000) run(db, 'UPDATE links SET last_poll=? WHERE id=?', t, p.id);
    return;
  }
  tx(db, () => {
    const current = link(db, p.id);
    if (current.closed || current.offset !== p.offset || current.agy !== p.agy) return;
    if (result.oversize)
      event(
        db,
        p.id,
        'bridge',
        'notice',
        'Skipped oversized log record; use dc_reply for important messages.',
      );
    for (const row of result.lines) applyLine(db, p, row);
    run(db, 'UPDATE links SET offset=?,last_poll=? WHERE id=?', result.end, t, p.id);
  });
}
export function stopped(db, info) {
  const cid = info?.conversationId;
  if (!uuid.test(cid || '') || info.hookEventName !== 'Stop') return false;
  const p = one(db, 'SELECT * FROM links WHERE agy=? AND closed=0', cid);
  if (!p) return false;
  try {
    observe({ db }, p, true);
  } catch {}
  return tx(db, () => {
    const q = link(db, p.id);
    if (q.closed) return false;
    const reason = String(info.terminationReason || 'STOP')
      .replace(/[^A-Z_]/g, '')
      .slice(0, 60);
    const idle = info.fullyIdle === true;
    const status =
      reason === 'USER_CANCELED'
        ? 'cancelled'
        : /ERROR|MAX_/.test(reason)
          ? 'error'
          : idle
            ? 'idle'
            : 'background';
    const detail = reason + ' / fullyIdle=' + idle;
    put(db, 'stop:' + p.id, { at: now(), status, reason, idle });
    const outbound =
      one(
        db,
        "SELECT MAX(seq) n FROM events WHERE link=? AND who IN ('codex','human') AND delivery IN ('accepted','sending')",
        p.id,
      )?.n || 0;
    const answer = one(
      db,
      "SELECT 1 FROM events WHERE link=? AND seq>? AND who='antigravity' AND kind!='progress' LIMIT 1",
      p.id,
      outbound,
    );
    const kind = ['error', 'cancelled'].includes(status) ? status : idle && !answer ? 'no_reply' : 'stop';
    event(db, p.id, 'bridge', kind, detail);
    if (
      !['queued', 'sending', 'uncertain', 'failed'].includes(q.state) &&
      (!finalStates.has(q.state) || ['error', 'cancelled'].includes(status))
    )
      state(db, p.id, status, detail);
    return true;
  });
}
