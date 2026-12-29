// Self-contained MCP Apps view. Never copy browser credentials, group history,
// or a page identifier into host context or persistent browser storage.
window.roomDesktop = (() => {
  const version = '__ROOM_VERSION__';
  let serial = 0,
    ready,
    ticket = '',
    hasInit = false,
    latest,
    ended = false,
    pendingEntry;
  const waiting = new Map();
  const post = (v) => parent.postMessage({ jsonrpc: '2.0', ...v }, '*');
  function rpc(method, params, ms = 16000) {
    return new Promise((resolve, reject) => {
      if (ended) return reject(Error('请重新打开协作群。'));
      const id = ++serial;
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(Error('桌面客户端没有响应，请重新打开协作群。'));
      }, ms);
      waiting.set(id, { resolve, reject, timer });
      post({ id, method, params });
    });
  }
  const ctx = {};
  const columns = ['root', 'rail', 'context'].map((id) => document.getElementById(id));
  const feed = document.getElementById('feed');
  function pixels(el, key, value) {
    const px = value + 'px';
    if (el.style.getPropertyValue(key) !== px) el.style.setProperty(key, px);
  }
  function insets() {
    const s = ctx.safeAreaInsets || {},
      pad = (v, span = innerHeight) => (Number.isFinite(v) ? Math.max(0, Math.min(v, span * 0.44)) : 0);
    const occluded = ctx['openai/occludingRects'];
    const atEnd = feed.clientHeight > 0 && feed.scrollHeight - feed.clientHeight - feed.scrollTop < 3;
    const top = pad(s.top),
      bottom = pad(s.bottom);
    pixels(document.body, 'padding-top', top);
    pixels(document.body, 'padding-left', pad(s.left, innerWidth));
    pixels(document.body, 'padding-right', pad(s.right, innerWidth));
    const bounds = columns.map((el) => el.getBoundingClientRect());
    for (let i = 0; i < columns.length; i++) {
      const el = columns[i];
      const space = roomClearance(bounds[i], occluded, bottom, el.id === 'root');
      pixels(el, '--room-bottom', space.bottom);
      if (el.id === 'root') {
        pixels(el, '--room-left', space.left);
        pixels(el, '--room-right', space.right);
      }
    }
    const center = innerWidth / 2;
    const modal = roomClearance(
      { left: center - 228, right: center + 228, top, bottom: innerHeight },
      occluded,
      bottom,
    );
    pixels(document.body, '--overlay-top', top);
    pixels(document.body, '--overlay-bottom', modal.bottom);
    if (atEnd) feed.scrollTop = feed.scrollHeight;
  }
  function apply(update = {}) {
    Object.assign(ctx, update);
    const theme = ctx.theme;
    if (theme === 'dark' || theme === 'light') {
      document.documentElement.dataset.theme = theme;
      document.documentElement.style.colorScheme = theme;
    }
    insets();
  }
  addEventListener('resize', insets);
  // The workspace starts hidden while the group connection initializes.
  // Re-measure after it becomes visible and when responsive columns change.
  const observer = new ResizeObserver(insets);
  for (const column of columns) observer.observe(column, { box: 'border-box' });
  function value(r) {
    const meta = r?._meta || {};
    if (r?.isError || meta.roomError) {
      const e = Error(meta.roomError || r?.content?.find((c) => c.type === 'text')?.text || '操作未完成。');
      e.code = meta.status || 400;
      throw e;
    }
    if (!Object.hasOwn(meta, 'roomValue')) throw Error('未获得桌面视图数据。请在原聊天里说“打开协作群”。');
    return meta.roomValue;
  }
  addEventListener('message', (event) => {
    if (event.source !== parent || event.source === window) return;
    const m = event.data;
    if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0') return;
    if (!m.method) {
      const item = waiting.get(m.id);
      if (!item) return;
      waiting.delete(m.id);
      clearTimeout(item.timer);
      if (m.error) item.reject(Error('客户端没有完成这次请求。'));
      else item.resolve(m.result);
      return;
    }
    if (m.method === 'ui/notifications/host-context-changed') apply(m.params);
    else if (m.method === 'ui/notifications/tool-result') {
      if (!ticket) {
        latest = m.params;
        pendingEntry?.(latest);
      }
    } else if (m.method === 'ui/resource-teardown') {
      ended = true;
      observer.disconnect();
      removeEventListener('resize', insets);
      ticket = '';
      latest = null;
      if (m.id !== undefined) post({ id: m.id, result: {} });
      for (const x of waiting.values()) {
        clearTimeout(x.timer);
        x.reject(Error('页面已关闭'));
      }
      waiting.clear();
    } else if (m.method === 'ping') post({ id: m.id, result: {} });
    else if (m.id !== undefined) post({ id: m.id, error: { code: -32601, message: 'Unsupported method' } });
  });
  async function connect() {
    if (window === parent) throw Error('请从桌面客户端的插件入口打开协作群。');
    if (!hasInit) {
      const h = await rpc('ui/initialize', {
        appInfo: { name: 'gpt-gemini-room', version },
        appCapabilities: { availableDisplayModes: ['fullscreen'] },
        protocolVersion: '2026-01-26',
      });
      apply(h.hostContext);
      if (
        ctx.platform === 'desktop' &&
        /^\d\d\.\d{3,4}\.\d+/.test(h.hostInfo?.version || '') &&
        h.hostInfo.version.localeCompare('26.928.20710', undefined, { numeric: true }) < 0
      )
        throw Error('请先更新桌面客户端，或使用原聊天里的网页入口。');
      if (!h.hostCapabilities?.serverTools) throw Error('这个视图无法连接本机工具，请在原聊天里打开网页版。');
      hasInit = true;
      post({ method: 'ui/notifications/initialized', params: {} });
    }
    let entry = latest;
    if (!entry)
      entry = await new Promise((resolve) => {
        const t = setTimeout(() => {
          pendingEntry = null;
          resolve(null);
        }, 3500);
        pendingEntry = (out) => {
          clearTimeout(t);
          pendingEntry = null;
          resolve(out);
        };
      });
    if (!entry) entry = await rpc('tools/call', { name: 'group_home', arguments: {} });
    latest = null;
    const result = value(entry);
    if (!/^[a-f0-9]{64}$/.test(result?.session || '')) throw Error('本机协作群尚未授权。');
    ticket = result.session;
  }
  async function start() {
    if (!ready) ready = connect();
    try {
      await ready;
    } finally {
      ready = null;
    }
  }
  async function send(op, payload) {
    const name = ['sync', 'urgent'].includes(op)
      ? 'group_sync'
      : ['send', 'relay', 'upload'].includes(op)
        ? 'group_send'
        : 'group_view';
    const result = await rpc(
      'tools/call',
      { name, arguments: { session: ticket, op, payload } },
      op === 'send' ? 50000 : 16000,
    );
    return value(result);
  }
  async function request(op, args, asFile) {
    if (asFile) {
      let b,
        offset = 0;
      do {
        const piece = await send(op, { ...args, offset });
        const limit = (op === 'portrait' ? 2 : 12) * 1024 * 1024;
        if (!Number.isSafeInteger(piece.size) || piece.size > limit || piece.size < 0)
          throw Error('无效的文件大小。');
        if (!b) b = new Uint8Array(piece.size);
        const s = atob(piece.bytes);
        if (piece.size !== b.length || offset + s.length > b.length) throw Error('文件不完整。');
        for (let i = 0; i < s.length; i++) b[offset + i] = s.charCodeAt(i);
        offset += s.length;
        if (piece.next === null && offset === b.length) return b;
        if (piece.next !== offset || !s.length) throw Error('文件不完整。');
      } while (offset < b.length);
      throw Error('文件不完整。');
    }
    if (op === 'send' && args.data.files.length) {
      const files = [];
      for (const file of args.data.files) {
        const id = crypto.randomUUID();
        let offset = 0;
        do {
          const bytes = file.base64.slice(offset, offset + 262144);
          const res = await send('upload', { room: args.room, id, offset, bytes });
          if (res.offset !== offset + bytes.length) throw Error('请重新选择附件。');
          offset = res.offset;
        } while (offset < file.base64.length);
        files.push({ name: file.name, upload: id, length: offset });
      }
      args = { ...args, data: { ...args.data, files } };
    }
    return send(op, args);
  }
  return Object.freeze({ start, request, version });
})();
