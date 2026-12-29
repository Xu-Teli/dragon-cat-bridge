import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { resolve, join } from 'node:path';
import { mkdirSync, lstatSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

export const DATA = resolve(
  process.env.DCB_DATA_DIR ||
    join(process.env.LOCALAPPDATA || join(homedir(), '.local', 'share'), 'DragonCatBridge'),
);
export const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
export const key = (n = 16) => randomBytes(n).toString('hex');
export const now = () => Date.now();
export const utc = (ms) => (ms ? new Date(ms).toISOString() : null);
export const fail = (msg) => {
  throw new Error(msg);
};
export const check = (value, msg) => {
  if (!value) fail(msg);
  return value;
};
export function str(value, name, max = 6000) {
  check(
    typeof value === 'string' && value.trim() && value.length <= max && !value.includes('\x00'),
    name + ' must be 1..' + max + ' characters',
  );
  return value.trim();
}
export function num(value, min, max, def) {
  if (value === undefined) return def;
  check(
    Number.isSafeInteger(value) && value >= min && value <= max,
    'Expected integer ' + min + '..' + max,
  );
  return value;
}
export function safeDir(p) {
  mkdirSync(p, { recursive: true, mode: 0o700 });
  const st = lstatSync(p);
  check(st.isDirectory() && !st.isSymbolicLink(), 'Unsafe storage folder');
  return p;
}
export function openDb(root = DATA) {
  const db = new DatabaseSync(join(safeDir(root), 'bridge.sqlite'));
  db.exec(
    'PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;',
  );
  db.exec(
    [
      'CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL) STRICT',
      'CREATE TABLE IF NOT EXISTS links (id TEXT PRIMARY KEY, thread TEXT NOT NULL, agy TEXT UNIQUE, title TEXT NOT NULL, model TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL, state TEXT NOT NULL, detail TEXT, closed INTEGER DEFAULT 0, offset INTEGER DEFAULT 0, last_poll INTEGER DEFAULT 0, wake INTEGER DEFAULT 0) STRICT',
      'CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, link TEXT NOT NULL REFERENCES links(id), ts INTEGER NOT NULL, who TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, files TEXT NOT NULL, token TEXT UNIQUE, delivery TEXT, error TEXT) STRICT',
      'CREATE INDEX IF NOT EXISTS by_link_seq ON events(link,seq)',
      'CREATE TABLE IF NOT EXISTS jobs (seq INTEGER PRIMARY KEY REFERENCES events(seq), link TEXT NOT NULL REFERENCES links(id), op TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, claimed INTEGER, lease TEXT) STRICT',
      'CREATE INDEX IF NOT EXISTS by_job ON jobs(status,seq)',
      'CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, link TEXT NOT NULL REFERENCES links(id), who TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, mime TEXT NOT NULL, created INTEGER NOT NULL) STRICT',
      'CREATE TABLE IF NOT EXISTS receipts (link TEXT NOT NULL REFERENCES links(id), who TEXT NOT NULL, through INTEGER NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY(link,who)) STRICT',
    ].join(';\n'),
  );
  return db;
}
export const one = (db, sql, ...p) => db.prepare(sql).get(...p);
export const all = (db, sql, ...p) => db.prepare(sql).all(...p);
export const run = (db, sql, ...p) => db.prepare(sql).run(...p);
export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
export function put(db, k, v) {
  run(db, 'INSERT OR REPLACE INTO meta(k,v) VALUES (?,?)', k, JSON.stringify(v));
}
export function get(db, k) {
  return JSON.parse(one(db, 'SELECT v FROM meta WHERE k=?', k)?.v || 'null');
}
export function health(db) {
  const data = get(db, 'courier') || {};
  return {
    online: !!data.ts && now() - data.ts < 12000 && data.ts <= now() + 5000,
    agentapi: !!data.ready,
    heartbeat: utc(data.ts),
    version: data.version || null,
    pid: data.pid || null,
  };
}
export function link(db, id, thread = null) {
  check(typeof id === 'string' && /^dc_[a-f0-9]{32}$/.test(id), 'Invalid link_id');
  const p = one(db, 'SELECT * FROM links WHERE id=?', id);
  check(p && (!thread || p.thread === thread), 'Pair not available for this thread');
  return p;
}
export function event(db, id, who, kind, body = '', files = [], token = null, delivery = null) {
  const t = now();
  const row = run(
    db,
    'INSERT INTO events(link,ts,who,kind,body,files,token,delivery) VALUES(?,?,?,?,?,?,?,?)',
    id,
    t,
    who,
    kind,
    body,
    JSON.stringify(files),
    token,
    delivery,
  );
  run(db, 'UPDATE links SET updated=? WHERE id=?', t, id);
  return Number(row.lastInsertRowid);
}
export function state(db, id, status, detail = '') {
  run(db, 'UPDATE links SET state=?,detail=?,updated=? WHERE id=? AND closed=0', status, detail, now(), id);
}
export function status(db, p) {
  const max = one(db, 'SELECT max(seq) seq FROM events WHERE link=?', p.id).seq || 0;
  return {
    link_id: p.id,
    title: p.title,
    conversation_id: p.agy,
    model_requested: p.model,
    state: p.closed ? 'closed' : p.state,
    detail: p.detail || '',
    updated: utc(p.updated),
    latest_seq: max,
    receipts: all(db, 'SELECT who,through,ts FROM receipts WHERE link=?', p.id).map((x) => ({
      ...x,
      ts: utc(x.ts),
    })),
    pending: all(
      db,
      "SELECT seq,status,expires FROM jobs WHERE link=? AND status IN ('queued','sending','uncertain')",
      p.id,
    ).map((x) => ({ ...x, expires: utc(x.expires) })),
    courier: health(db),
  };
}
export function receipt(db, id, who, through) {
  check(
    one(db, 'SELECT 1 ok FROM events WHERE link=? AND seq=?', id, through),
    'Cannot acknowledge an unknown event',
  );
  run(
    db,
    'INSERT INTO receipts(link,who,through,ts) VALUES(?,?,?,?) ON CONFLICT(link,who) DO UPDATE SET through=excluded.through,ts=excluded.ts WHERE excluded.through>receipts.through',
    id,
    who,
    through,
    now(),
  );
}
