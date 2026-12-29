// Local Codex MCP App. Keep original bridge tools separate. No listener, chat input, or model calls.
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const manifest = JSON.parse(read('./plugin.json'));
// Keep a running view consistent if the host rotates the versioned cache on upgrade.
const roomHTML = read('./assets/room.html');
const title = manifest.extensions['com.openai'].interface.displayName;
const icons = ['light', 'dark'].map((theme) => ({
  src:
    'data:image/svg+xml;base64,' +
    Buffer.from(read(theme === 'light' ? './assets/mark.svg' : './assets/mark-dark.svg')).toString('base64'),
  mimeType: 'image/svg+xml',
  sizes: ['any'],
  theme,
}));
const serverInfo = { name: manifest.name, title, version: manifest.version, icons };
const capabilities = { tools: {}, resources: {} };
// The app resource address is a compatibility contract, separate from the
// package version. A new menu must still work with a running 1.2.2 service.
const uri = (surface, viewVersion = '1.2.2') =>
  'ui://gpt-gemini-room/' + surface + '-v' + viewVersion.replaceAll('.', '-');
const mimeType = 'text/html;profile=mcp-app';
const entries = { group_home: 'global', group_panel: 'thread' };
const boolHints = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const zero = { type: 'object', properties: {}, additionalProperties: false };
const tools = Object.entries(entries).map(([name, surface]) => ({
  name,
  title,
  icons,
  description:
    surface === 'global' ? '打开固定的本机协作群。' : '在当前对话旁查看已绑定的协作群，不读取当前对话。',
  inputSchema: zero,
  annotations: boolHints,
  _meta: {
    ui: { resourceUri: uri(surface), visibility: ['app'] },
    'openai/ui': { entrypoints: [{ type: surface }] },
    'openai/iconStyle': 'monochrome',
  },
}));
const operations = {
  group_view: ['snapshot', 'portrait', 'file'],
  group_send: ['send', 'relay', 'upload'],
  group_sync: ['sync', 'urgent'],
};
for (const [name, ops] of Object.entries(operations))
  tools.push({
    name,
    title: { group_view: '读取群消息和文件', group_send: '投递指定的群消息', group_sync: '设置点名同步和紧急提醒' }[
      name
    ],
    description: '仅供已打开的协作群界面调用。',
    inputSchema: {
      type: 'object',
      properties: {
        session: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        op: { type: 'string', enum: ops },
        payload: { type: 'object' },
      },
      required: ['session', 'op', 'payload'],
      additionalProperties: false,
    },
    annotations: {
      ...boolHints,
      readOnlyHint: name === 'group_view',
      openWorldHint: name === 'group_send',
      idempotentHint: name !== 'group_send',
    },
    _meta: { ui: { visibility: ['app'] } },
  });
const resources = Object.values(entries).map((s) => ({ uri: uri(s), name: 'room-' + s, title, mimeType }));
// Already-open tabs and cached navigation entries can keep a previous resource
// address across a local upgrade. Match only previously published room views.
const supportedViews = new Set(resources.map((r) => r.uri));
for (const surface of Object.values(entries))
  for (const prior of ['1.2.0', '1.2.1']) supportedViews.add(uri(surface, prior));
let live;
async function gateway() {
  if (!live) {
    const path = join(homedir(), '.gemini', 'config', 'plugins', 'dragon-cat-bridge', 'src', 'desktop.mjs');
    const mod = await import(pathToFileURL(path).href);
    live ??= mod.desktopGateway();
  }
  return live;
}
const result = (value) => ({ content: [], _meta: { roomValue: value } });
function failure(e) {
  const msg = String(e?.message || '');
  const error =
    e?.code === 'ERR_MODULE_NOT_FOUND'
      ? '请先在本机安装 1.3 版协作桥。'
      : /^[\u4e00-\u9fff]/u.test(msg)
        ? msg.slice(0, 150)
        : '无法完成操作，请检查协作群连接和附件。';
  return {
    isError: true,
    content: [{ type: 'text', text: error }],
    _meta: { roomError: error, status: /授权|绑定协作群/.test(error) ? 401 : 400 },
  };
}
async function call(params) {
  const name = params.name,
    a = params.arguments || {};
  if (!a || Array.isArray(a) || typeof a !== 'object') throw Error('无效的请求');
  if (Object.hasOwn(entries, name)) {
    if (Object.keys(a).length) throw Error('不能指定其他聊天');
    return result((await gateway()).open());
  }
  if (
    !Object.hasOwn(operations, name) ||
    !operations[name].includes(a.op) ||
    Object.keys(a).some((k) => !['op', 'payload', 'session'].includes(k))
  )
    throw Error('未知操作');
  return result(await (await gateway()).call(a.session, a.op, a.payload));
}
const response = (id, result, error) =>
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) }) + '\n');
async function handle(line) {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    response(null, null, { code: -32700, message: 'Invalid JSON' });
    return;
  }
  if (m?.id === undefined) return;
  const { id, method, params = {} } = m;
  try {
    if (method === 'initialize') {
      const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
      return response(id, {
        protocolVersion: versions.includes(params?.protocolVersion) ? params.protocolVersion : versions[0],
        capabilities,
        serverInfo,
      });
    }
    if (method === 'server/discover')
      return response(id, {
        resultType: 'complete',
        supportedVersions: ['2026-07-28'],
        capabilities,
        _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo },
        ttlMs: 300000,
        cacheScope: 'private',
      });
    if (method === 'ping') return response(id, {});
    if (method === 'tools/list') return response(id, { tools });
    if (method === 'resources/list') return response(id, { resources });
    if (method === 'resources/templates/list') return response(id, { resourceTemplates: [] });
    if (method === 'resources/read') {
      if (!supportedViews.has(params?.uri))
        return response(id, null, { code: -32002, message: 'Unknown resource' });
      const display = { availableDisplayModes: ['fullscreen'], preferredDisplayMode: 'fullscreen' };
      const meta = {
        'openai/ui': display,
        ui: {
          ...display,
          prefersBorder: false,
          permissions: { clipboardWrite: {} },
          csp: { connectDomains: [], resourceDomains: [] },
        },
      };
      return response(id, {
        contents: [{ uri: params.uri, mimeType, text: roomHTML, _meta: meta }],
      });
    }
    if (method === 'tools/call') return response(id, await call(params));
    response(id, null, { code: -32601, message: 'Unknown method' });
  } catch (e) {
    response(id, failure(e));
  }
}
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', (line) => {
  if (line.length <= 800000) handle(line);
  else response(null, null, { code: -32600, message: 'Too large' });
});
lines.once('close', () => {
  live?.close();
});
