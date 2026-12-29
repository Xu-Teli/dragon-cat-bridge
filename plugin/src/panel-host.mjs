import http from 'node:http';
import { readFileSync } from 'node:fs';
import { one, get, put, now, run, check, tx, uuid } from './store.mjs';
import { loadFile } from './files.mjs?panel=1.2.0';
import { humanPost, relayMention } from './group.mjs';
import { PORT, service, authorize, exchange, room, setScope, snapshot } from './panel-data.mjs?panel=1.3.1';
import { setUrgent } from './urgent.mjs';
import { observer } from './thread-source.mjs?panel=1.3.1';
import { portrait } from './portraits.mjs';

const HOST = '127.0.0.1',
  MAX = 34 * 1024 * 1024;
const assets = new Map([
  ['/app.js', ['text/javascript', 'app.js']],
  ['/style.css', ['text/css', 'style.css']],
  ['/mark.svg', ['image/svg+xml', 'mark.svg']],
]);
const extFields =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; font-src 'self'; media-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
function send(res, status, data, mime = 'application/json; charset=utf-8') {
  if (res.writableEnded || res.destroyed) return;
  const body = Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data), 'utf8');
  res.writeHead(status, { 'Content-Type': mime, 'Content-Length': body.length });
  res.end(body);
}
async function body(req, cap = 24000) {
  const chunks = [];
  let n = 0;
  if (Number(req.headers['content-length'] || 0) > cap) throw new Error('Request too large');
  for await (const chunk of req) {
    n += chunk.length;
    if (n > cap) throw new Error('Request too large');
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  check(data && typeof data === 'object' && !Array.isArray(data), 'Bad JSON');
  return data;
}
function staticFile(res, path, type) {
  send(res, 200, readFileSync(new URL('../panel/' + path, import.meta.url)), type + '; charset=utf-8');
}
function allowedMessage(e) {
  const s = String(e?.message || '');
  if (/^[\u4e00-\u9fff]/u.test(s)) return s.slice(0, 150);
  if (s.includes('Sensitive files')) return '不接受密钥或凭据文件。';
  if (s.includes('Unsafe file name')) return '文件名不能包含路径或特殊控制符。';
  if (s.includes('Unsafe storage') || s.includes('mismatch') || s.includes('Attachment is'))
    return '附件已更改或不可用。';
  if (s.includes('large') || s.includes('MiB')) return '每个文件最多 12 MiB，合计不超过 24 MiB。';
  return '无法完成请求，请检查内容或刷新后重试。';
}
export async function listen(db, { port = PORT, source, notify, assetsRoot } = {}) {
  const reader = source || observer(db);
  const sockets = new Set();
  let boundPort;
  const app = http.createServer(
    { maxHeaderSize: 8192, requestTimeout: 30000, headersTimeout: 10000 },
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      res.setHeader('Content-Security-Policy', extFields);
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
      const authority = HOST + ':' + boundPort,
        origin = 'http://' + authority;
      if (
        req.socket.remoteAddress !== HOST ||
        req.headers.host !== authority ||
        req.url.length > 260 ||
        !req.url.startsWith('/') ||
        req.url.startsWith('//')
      )
        return send(res, 403, { error: '仅允许本机访问' });
      try {
        const url = new URL(req.url, origin),
          path = url.pathname;
        if (req.method === 'GET') {
          if (/^\/room\/[a-f0-9]{24}\/?$/.test(path) || path === '/')
            return staticFile(res, 'index.html', 'text/html');
          if (assets.has(path)) {
            const [mime, f] = assets.get(path);
            return staticFile(res, f, mime);
          }
          return send(res, 404, { error: '不存在' });
        }
        if (
          req.method !== 'POST' ||
          req.headers.origin !== origin ||
          !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '') ||
          (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')
        )
          return send(res, 403, { error: '来源不匹配' });
        const m = path.match(/^\/p\/([a-f0-9]{24})\/(enter|snapshot|portrait|file|send|relay|sync|urgent|logout)$/);
        if (!m) return send(res, 404, { error: '不存在' });
        const [, slug, op] = m;
        if (op === 'enter') {
          const a = await body(req, 4096);
          try {
            return send(res, 200, exchange(db, slug, a.code));
          } catch {
            return send(res, 401, { error: '邀请已使用或已过期，请让 GPT 重新打开群聊。' });
          }
        }
        let profile;
        try {
          profile = authorize(db, slug, req.headers.authorization);
        } catch {
          return send(res, 401, { error: '请从当前 Codex 对话重新打开群聊。' });
        }
        const a = await body(req, op === 'send' ? MAX : 20000);
        if (op === 'portrait') {
          const bytes = portrait(a.who);
          return send(res, bytes ? 200 : 204, bytes || Buffer.alloc(0), 'image/jpeg');
        }
        if (op === 'logout') {
          const { hash } = await import('./files.mjs');
          const token = req.headers.authorization.slice(7);
          run(db, 'DELETE FROM meta WHERE k=?', 'web-access:' + slug + ':' + hash(Buffer.from(token)));
          return send(res, 200, { ok: true });
        }
        if (op === 'snapshot') {
          const stat = reader.tick(slug);
          return send(res, 200, snapshot(db, profile, a, stat));
        }
        if (op === 'sync') return send(res, 200, setScope(db, slug, profile, a.room, a.enabled));
        const p = room(db, profile, a.room);
        if (op === 'urgent') return send(res, 200, setUrgent(db, p, a));
        if (op === 'file') {
          const f = loadFile(db, p.id, a.file, { raw: true });
          res.setHeader(
            'Content-Disposition',
            "attachment; filename*=UTF-8''" +
              encodeURIComponent(f.data.name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16)),
          );
          res.setHeader('X-Content-SHA256', f.data.sha256);
          return send(res, 200, f.bytes, 'application/octet-stream');
        }
        if (op === 'relay') return send(res, 200, relayMention(db, p, a.seq));
        if (op === 'send') return send(res, 200, await humanPost(db, p, a.data, notify));
      } catch (e) {
        send(res, 400, { error: allowedMessage(e) });
      }
    },
  );
  app.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  app.maxConnections = 32;
  app.keepAliveTimeout = 6000;
  await new Promise((resolve, reject) => {
    app.once('error', reject);
    app.listen({ port, host: HOST, exclusive: true }, () => {
      boundPort = app.address().port;
      app.removeListener('error', reject);
      resolve();
    });
  });
  const trim = setInterval(() => reader.trim(), 6000);
  trim.unref();
  app.unref();
  return {
    port: boundPort,
    app,
    close: () => {
      clearInterval(trim);
      reader.close();
      for (const s of sockets) s.destroy();
      app.close();
    },
  };
}
// The sidecar normally owns the HTTP listener. An already-open Codex MCP host
// can take over the same loopback port if the sidecar stops. No system startup
// task, shell launcher, firewall change, or outside network listener.
const singleton = Symbol.for('dragon-cat-bridge.panel.owner');
export function attachPanel(db, build = '1.3.1', log = () => {}) {
  const prior = globalThis[singleton];
  if (prior && prior.build === build) return prior;
  if (prior) prior.dispose();
  let host = null,
    stopped = false,
    launching = false,
    timer = null,
    counter = 0;
  const pulse = async () => {
    if (stopped || launching) return;
    try {
      if (
        !get(db, 'panel:enabled') ||
        !one(db, "SELECT 1 AS active FROM meta WHERE k LIKE 'page:%' LIMIT 1")
      ) {
        if (host) {
          host.close();
          host = null;
        }
        return;
      }
      if (!host) {
        const leader = service(db);
        if (leader && leader.pid !== process.pid && leader.ts > now() - 7200) {
          try {
            process.kill(leader.pid, 0);
            return;
          } catch {}
        }
        launching = true;
        const port = get(db, 'panel:port') || PORT;
        try {
          host = await listen(db, { port });
        } catch (e) {
          if (e.code === 'EADDRINUSE' && !get(db, 'panel:port')) host = await listen(db, { port: 0 });
          else throw e;
        }
        if (stopped) {
          host.close();
          return;
        }
        put(db, 'panel:port', host.port);
        log('panel online ' + host.port);
      }
      put(db, 'panel:service', { pid: process.pid, ts: now(), build, port: host.port });
      counter = 0;
    } catch (e) {
      if (counter++ % 40 === 0)
        log('panel unavailable: ' + String(e.code || e.name || 'error').slice(0, 40));
    } finally {
      launching = false;
    }
  };
  const dispose = () => {
    stopped = true;
    clearInterval(timer);
    host?.close();
  };
  timer = setInterval(pulse, 2400);
  timer.unref();
  pulse();
  globalThis[singleton] = { build, dispose, pulse };
  return globalThis[singleton];
}
