import { all, one, link, get, put, run, event, now, key, check, tx } from './store.mjs';
import { enqueue } from './callback.mjs';

// Grant only a specific pair. Starting or selecting another conversation never
// copies it. Gemini's MCP endpoint can inspect the flag but cannot change it.
const pref = (id) => 'urgent:' + id;
const msg = (seq) => 'msg:' + seq;
const marker = 'GPT × Gemini 协作群收到消息';
const burstMs = 60000;
const inFlightMs = 20000;

function grant(db, p) {
  if (p.closed || !p.agy) return null;
  const v = get(db, pref(p.id));
  return v && v.thread === p.thread && v.agy === p.agy ? v.grant : null;
}
export const urgentAllowed = (db, p) => Boolean(grant(db, p));

export function setUrgent(db, p, a) {
  check(typeof a.enabled === 'boolean', '请选择是否开启紧急提醒。');
  check(!a.enabled || a.confirm_queue === true, '请先确认紧急提醒会在 Codex 用户侧显示并可能消耗一轮额度。');
  return tx(db, () => {
    const current = link(db, p.id, p.thread);
    check(!current.closed && current.agy && current.agy === p.agy, '当前会话已归档或尚未接通。');
    if (!a.enabled) run(db, 'DELETE FROM meta WHERE k=?', pref(p.id));
    else if (!urgentAllowed(db, current))
      put(db, pref(p.id), { thread: current.thread, agy: current.agy, grant: key(12) });
    return { ok: true, enabled: urgentAllowed(db, current) };
  });
}

export function urgentState(m, stamp) {
  return m.urgent && m.alert === 'sending' && now() - stamp > inFlightMs ? 'uncertain' : m.alert;
}

// If the sender exits after committing the message, invalidate otherwise
// unchanged snapshots once at the timeout. Never replay an uncertain send.
export function noticeRevision(db, id) {
  const until = get(db, 'urgent-until:' + id);
  return [get(db, 'notice-rev:' + id), Boolean(until && now() > until)];
}

// Runs inside the same BEGIN IMMEDIATE as dc_reply. The transport is attempted
// only by the transaction that first reserved the message, never by a retry.
export function reserveUrgent(db, p, seq) {
  const permission = grant(db, p);
  if (!permission) return { urgent: true, alert: 'disabled' };
  const prior = one(
    db,
    "SELECT e.seq,e.ts,m.v FROM events e JOIN meta m ON m.k='msg:'||e.seq " +
      "WHERE e.link=? AND e.who='antigravity' AND e.ts>=? " +
      "AND json_extract(m.v,'$.urgentGrant')=? AND json_extract(m.v,'$.urgentFor')=e.seq " +
      "AND json_extract(m.v,'$.alert') IN ('sending','queued') ORDER BY e.seq DESC LIMIT 1",
    p.id,
    now() - burstMs,
    permission,
  );
  const previous = prior && urgentState(JSON.parse(prior.v), prior.ts);
  const combine = previous === 'sending' || previous === 'queued';
  if (!combine || previous === 'sending') put(db, 'urgent-until:' + p.id, now() + inFlightMs);
  // The existing optional one-shot callback uses this same per-event token.
  // It cannot send a second marker for an event already claimed here.
  event(
    db,
    p.id,
    'bridge',
    'urgent_attempt',
    'Gemini urgent #' + seq + (combine ? ' grouped' : ''),
    [],
    'cb:' + p.id + ':' + seq,
  );
  return {
    urgent: true,
    urgentGrant: permission,
    urgentFor: combine ? prior.seq : seq,
    alert: combine ? previous : 'sending',
  };
}

export async function finishUrgent(db, id, seq, repeated, notify = enqueue) {
  const read = () => get(db, msg(seq));
  const m = read();
  const combined = Boolean(m.urgentFor && m.urgentFor !== seq);
  if (!repeated && !combined && m.alert === 'sending') {
    const p = link(db, id);
    let outcome = 'disabled';
    if (grant(db, p) === m.urgentGrant) {
      try {
        // Never pass message text, files, selected names or peer identifiers.
        const r = await notify(p.thread, undefined, marker);
        outcome = ['queued', 'failed', 'uncertain'].includes(r?.status) ? r.status : 'uncertain';
      } catch {
        outcome = 'failed';
      }
    }
    tx(db, () => {
      const rows = all(
        db,
        "SELECT e.seq,m.v FROM events e JOIN meta m ON m.k='msg:'||e.seq WHERE e.link=? " +
          "AND e.who='antigravity' AND json_extract(m.v,'$.urgentFor')=?",
        id,
        seq,
      );
      for (const row of rows) {
        const latest = JSON.parse(row.v);
        if (latest.alert === 'sending') put(db, msg(row.seq), { ...latest, alert: outcome });
      }
      // A receipt can arrive during the queue call. Do not regress confirmed.
      event(db, id, 'bridge', 'urgent_notice', 'Codex notification #' + seq + ' ' + outcome);
    });
  }
  const state = urgentState(read(), one(db, 'SELECT ts FROM events WHERE link=? AND seq=?', id, seq).ts);
  const note = {
    disabled: '此会话未开启紧急提醒。消息已保存，请勿重复发送。',
    sending: '正在发送固定提示，请勿重发。',
    queued: '已排队提醒 GPT，尚未确认签收。请勿重发。',
    confirmed: 'GPT 已签收。',
    failed: '消息已保存，提醒未发出。请勿重复发送。',
    uncertain: '消息已保存，提醒状态待核实。请勿重复发送。',
  }[state];
  return { notify_gpt: state, combined, note };
}
