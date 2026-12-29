const $ = (id) => document.getElementById(id);
const h = (s) =>
  String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
const icon = (name) => '<svg aria-hidden="true" class="icon"><use href="#s-' + name + '"/></svg>';
document.querySelectorAll('[data-icon]').forEach((e) => {
  e.innerHTML = icon(e.dataset.icon);
  if (e.ariaLabel) e.title = e.ariaLabel;
});
const names = { codex: 'GPT', antigravity: 'Gemini', human: '你' };
const desktop = window.roomDesktop;
const photos = new Map();
const photoLoads = new Set();
let photoEpoch = 0;
function asDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reader.onabort = () => reject(Error('文件读取失败'));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(file);
  });
}
// MCP Apps allow inline image data but can disallow blob: image URLs.
// Use only local, authenticated image bytes. Keep the web view's short blob URLs.
function imageURL(blob) {
  return desktop ? asDataURL(blob) : URL.createObjectURL(blob);
}
function releaseURL(url) {
  if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
}
// Keep full JPEG strings out of feed HTML, dialog comparison keys and data attributes.
function paintFaces(root) {
  for (const el of root.querySelectorAll('img[data-portrait]:not([src])')) {
    const url = photos.get(el.dataset.portrait);
    if (url) el.src = url;
  }
}
const face = (who) =>
  photos.has(who)
    ? '<img class="portrait" alt="" draggable="false" data-portrait="' + who + '">'
    : icon({ codex: 'gpt', antigravity: 'gem', human: 'user' }[who]);
function avatar(who, interactive = false) {
  const label = '查看 ' + names[who] + ' 的资料';
  const tag = interactive && who !== 'human' ? 'button' : 'span';
  const attr =
    tag === 'button'
      ? ' data-member="' + who + '" aria-label="' + label + '" title="' + label + '"'
      : ' aria-hidden="true"';
  return '<' + tag + attr + ' class="avatar ' + who + '">' + face(who) + '</' + tag + '>';
}
function clearPhotos() {
  photoEpoch++;
  photoLoads.clear();
  for (const url of photos.values()) releaseURL(url);
  photos.clear();
}
async function loadPhoto(who, retry = true) {
  if (locked || photos.has(who) || photoLoads.has(who)) return;
  photoLoads.add(who);
  const epoch = photoEpoch;
  let url;
  try {
    const bytes = await request('portrait', { who }, true);
    if (!bytes.length || bytes.length > 2097152 || epoch !== photoEpoch) return;
    url = await imageURL(new Blob([bytes], { type: 'image/jpeg' }));
    const img = new Image();
    img.src = url;
    await img.decode();
    if (locked || epoch !== photoEpoch) return;
    photos.set(who, url);
    url = null;
    document.querySelectorAll('.avatar.' + who).forEach((el) => (el.innerHTML = face(who)));
    paintFaces(document);
    if (dialogType === 'profile-' + who) profile(who);
  } catch (e) {
    // Retry a transient transfer once. A missing or corrupt photo keeps its local symbol.
    if (retry && !url && e.code !== 401 && epoch === photoEpoch)
      setTimeout(() => {
        if (locked || epoch !== photoEpoch) return;
        photoLoads.delete(who);
        loadPhoto(who, false);
      }, 1250);
  } finally {
    releaseURL(url);
  }
}
const formatTime = (ts) =>
  new Intl.DateTimeFormat('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' }).format(
    new Date(ts),
  );
const date = (ts) =>
  new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'short',
  }).format(new Date(ts));
function day(ts) {
  const d = new Date(ts),
    today = new Date(),
    y = new Date();
  y.setDate(today.getDate() - 1);
  return d.toDateString() === today.toDateString()
    ? '今天　' + date(ts).split('年').pop()
    : d.toDateString() === y.toDateString()
      ? '昨天'
      : date(ts);
}
const bytes = (n) =>
  n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
const hold = (fn, ms) => {
  let id;
  return (...args) => {
    clearTimeout(id);
    id = setTimeout(() => fn(...args), ms);
  };
};
const slug = location.pathname.match(/^\/room\/([0-9a-f]{24})\/?$/)?.[1];
const key = 'dcb:' + slug;
let access = '',
  data,
  roomId = '',
  tab = 'chat',
  filter = '',
  query = '',
  limit = 100,
  expanded = new Set(),
  reply = null,
  uploads = [],
  sending = false,
  locked = false,
  down = false,
  activeFile = '',
  composeRequest = null;
let revision = '',
  timer = null,
  version = 0,
  highlighted = -1,
  refreshing = false,
  pickerIndex = 0,
  composing = false;
let dialogType = '',
  modalKey = 0,
  objectURL,
  toastTimer;
const current = () => data?.rooms.find((x) => x.id === data.current);
const summary = ({ closed, state, active, idle, pending }) =>
  closed
    ? '已归档'
    : pending
      ? '正在投递'
      : state === 'question'
        ? '等待回复'
        : state === 'blocked'
          ? '需要协助'
          : ['failed', 'expired', 'uncertain', 'error', 'cancelled'].includes(state)
            ? '检查投递'
            : idle
              ? 'Gemini 空闲'
              : state === 'running'
                ? 'Gemini 处理中'
                : !active
                  ? '等待建连'
                  : '3 位成员';
function warn(text) {
  clearTimeout(toastTimer);
  $('toast').textContent = text;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => ($('toast').hidden = true), 3400);
}
async function request(action, params = {}, asFile = false) {
  if (desktop) return desktop.request(action, params, asFile);
  const response = await fetch('/p/' + slug + '/' + action, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(access ? { Authorization: 'Bearer ' + access } : {}),
    },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(action === 'send' ? 50000 : 15000),
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
  });
  if (!response.ok) {
    const err = new Error((await response.json().catch(() => ({}))).error || '连接失败');
    err.code = response.status;
    throw err;
  }
  return asFile ? new Uint8Array(await response.arrayBuffer()) : response.json();
}
function disable(text) {
  locked = true;
  version++;
  refreshing = false;
  data = null;
  revision = '';
  roomId = '';
  $('draft').value = '';
  $('bell').checked = false;
  $('reference').replaceChildren();
  $('uploads').replaceChildren();
  $('picker').replaceChildren();
  $('picker').hidden = true;
  $('topic').textContent = '';
  uploads = [];
  composeRequest = null;
  reply = null;
  clearSearch(false);
  clearPhotos();
  clearTimeout(timer);
  $('root').hidden = true;
  $('gate').hidden = false;
  $('gateText').textContent = text;
  $('retry').hidden = false;
  $('feed').replaceChildren();
  $('inner').replaceChildren();
  $('rail').replaceChildren();
  $('context').replaceChildren();
  delete $('rail').dataset.view;
  delete $('context').dataset.view;
  delete $('inner').dataset.profile;
  delete $('inner').dataset.settings;
  if ($('confirmBox').open) $('confirmBox').close('no');
  if ($('panel').open) $('panel').close();
}
function state() {
  if (!data) return;
  const r = current();
  $('root').hidden = false;
  $('gate').hidden = true;
  $('topic').textContent = r.title;
  $('dot').className = !down && data.online ? 'online' : 'warn';
  $('status').textContent = down ? '正在重连' : data.online ? '实时同步' : 'Gemini 离线';
  $('working').textContent = down ? '暂存上次画面' : summary(r);
  $('count').textContent = data.events.reduce((n, e) => n + e.files.length, 0);
  $('filterName').textContent = names[filter] || '全部成员';
  $('composeBox').hidden = r.closed || !r.active;
  $('readonly').hidden = r.active;
  $('readonly').textContent = r.closed ? '此会话已归档，仍可查看消息与附件。' : '正在建立会话，请稍候。';
  if (dialogType === 'settings') renderSettings();
  if (dialogType.startsWith('profile-')) profile(dialogType.slice(8));
  loadPhoto('codex');
  loadPhoto('antigravity');
  wide();
  composer();
}
function schedule(ms) {
  clearTimeout(timer);
  if (!locked) timer = setTimeout(() => refresh(), ms);
}
async function refresh(force = false) {
  if (locked) return;
  if (refreshing && !force) return;
  const my = ++version;
  refreshing = true;
  try {
    const r = await request('snapshot', { room: roomId, revision: force ? '' : revision, limit });
    if (my !== version) return;
    const wasDown = down;
    down = false;
    if (!r.unchanged) {
      const switched = !data || r.current !== data.current;
      const newer = !switched && r.events.at(-1)?.seq !== data.events.at(-1)?.seq;
      data = r;
      roomId = r.current;
      revision = r.revision;
      if (switched) {
        reply = null;
        uploads = [];
        expanded.clear();
        $('draft').value = '';
        $('bell').checked = false;
        tab = 'chat';
        filter = '';
        clearSearch(false);
      }
      state();
      draw(switched ? 'bottom' : 'keep', newer);
    } else if (wasDown) state();
  } catch (e) {
    if (my !== version) return;
    if (e.code === 401) return disable(e.message);
    down = true;
    if (data) state();
    else $('gateText').textContent = '本机通信服务尚未连上，正在重试。';
  } finally {
    if (my === version) {
      refreshing = false;
      schedule(down ? 3200 : document.hidden ? 4600 : 1000);
    }
  }
}
async function init() {
  if (desktop) {
    try {
      $('retry').hidden = true;
      $('gateText').textContent = '正在连接本机协作群…';
      await desktop.start();
      locked = false;
      access = 'desktop';
      revision = '';
      return refresh(true);
    } catch (e) {
      disable(e.message || '无法连接。请在原聊天里说“打开协作群”。');
      return;
    }
  }
  const code = location.hash.match(/^#connect=([a-f0-9]{64})$/)?.[1];
  if (!slug) {
    disable('请在 Codex 中说“打开 GPT 和 Gemini 协作群”，获取本次聊天的入口。');
    return;
  }
  locked = false;
  try {
    access = localStorage.getItem(key) || '';
  } catch {}
  if (code) {
    try {
      const r = await request('enter', { code });
      access = r.access;
      try {
        localStorage.setItem(key, access);
      } catch {}
    } catch (e) {
      if (!access) {
        if (!e.code) {
          $('gateText').textContent = '本机服务正在连接…';
          scheduleInit();
          return;
        }
        disable(e.message);
        return;
      }
    }
    history.replaceState(null, '', location.pathname);
  }
  if (!access) return disable('这个浏览器还没有本群的访问权限。请在原 Codex 聊天里说“打开协作群”。');
  revision = '';
  await refresh(true);
}
const scheduleInit = hold(init, 2000);
$('retry').onclick = init;
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && access && !locked) refresh(true);
});
window.ononline = () => refresh(true);
const strip = (s, n = 60) => s.replace(/\s+/g, ' ').slice(0, n);
function highlight(s) {
  if (!query) return h(s);
  const lo = s.toLocaleLowerCase(),
    k = query.toLocaleLowerCase();
  let out = '',
    a = 0,
    i;
  while ((i = lo.indexOf(k, a)) >= 0) {
    out += h(s.slice(a, i)) + '<mark>' + h(s.slice(i, i + k.length)) + '</mark>';
    a = i + k.length;
  }
  return out + h(s.slice(a));
}
function rich(s) {
  const expr =
    /(\x60[^\x60\n]*\x60|\*\*[^*\n]{1,200}\*\*|[@＠](?:Gemini|GPT|用户|你|我|所有人|全体))/gi;
  return s
    .split(expr)
    .map((x, i) => {
      if (i % 2 === 0) return highlight(x);
      if (x[0] === '\x60') return '<code>' + highlight(x.slice(1, -1)) + '</code>';
      if (x.startsWith('**')) return '<strong>' + highlight(x.slice(2, -2)) + '</strong>';
      return '<span class="at">' + highlight(x) + '</span>';
    })
    .join('');
}
function fileKind(f) {
  let type = f.name.split('.').pop().toUpperCase();
  if (type === f.name.toUpperCase() || type.length > 8) type = '文件';
  return type;
}
function fileIcon(f) {
  const code = ['JSON', 'JS', 'MJS', 'PY', 'HTML', 'SQL', 'XML', 'CSS', 'TS'].includes(fileKind(f));
  return '<span class="fileIcon ' + (code ? 'code' : '') + '">' + icon(code ? 'code' : 'file') + '</span>';
}
function fileButton(f) {
  return (
    '<button type="button" class="file" title="预览或下载 ' +
    h(f.name) +
    '" data-preview="' +
    h(f.id) +
    '">' +
    fileIcon(f) +
    '<span class="flex cut"><span class="name cut">' +
    highlight(f.name) +
    '</span><small>' +
    h(fileKind(f)) +
    ' · ' +
    bytes(f.size) +
    '</small></span>' +
    icon('arrow') +
    '</button>'
  );
}
function statusLine(m) {
  const a = [];
  if (m.via === 'codex-mention') a.push('来自主聊天');
  const words = {
    posted: '仅发给你',
    queued: '排队中',
    sending: '发送中',
    accepted: 'Gemini 已接收',
    failed: '发送失败',
    uncertain: '送达待核实',
    expired: '已过期',
    cancelled: '已取消',
    observed: '普通回复',
  };
  if (m.delivery === 'mirrored') a.push(m.mentions.includes('antigravity') ? '尚未转交 Gemini' : '已同步');
  else if (words[m.delivery]) a.push(words[m.delivery]);
  else if (m.who === 'human') a.push('已送到 GPT 收件箱');
  if (m.alert)
    a.push(
      {
        sending: m.combined ? '已合并，提醒发送中' : '提醒发送中',
        queued: m.combined ? '已合并提醒 GPT' : '已排队提醒 GPT',
        confirmed: 'GPT 已签收',
        failed: '提醒未发出',
        uncertain: '提醒状态待核实',
        disabled: '仅送达收件箱，紧急提醒未开启',
      }[m.alert] || '',
    );
  const ok = ['accepted', 'posted', 'mirrored', 'recorded'].includes(m.delivery);
  const bad =
    ['uncertain', 'expired', 'failed'].includes(m.delivery) ||
    ['uncertain', 'failed', 'disabled'].includes(m.alert);
  return (
    '<span class="sent ' +
    (bad ? 'flag' : '') +
    '">' +
    (a.length && ok && !bad ? icon('ok') : '') +
    h(a.join(' · ')) +
    '</span>'
  );
}
function message(m) {
  const cls = { progress: '进度', question: '提问', result: '交付', blocked: '待处理' }[m.kind] || '';
  const targets = m.to
    .filter((w) => names[w])
    .map((w) => names[w])
    .join('、');
  const me = m.who === 'human';
  const short = !expanded.has(m.seq) && !query && m.body.length > (me ? 420 : m.who === 'codex' ? 210 : 750);
  const body = short ? m.body.slice(0, m.who === 'codex' ? 182 : 380) + '…' : m.body;
  const q = m.reply && data.events.find((x) => x.seq === m.reply);
  const quote = q
    ? '<button class="quote" data-jump="' +
      q.seq +
      '">' +
      h(names[q.who]) +
      '　' +
      h(strip(q.body)) +
      '</button>'
    : '';
  const forward = me && m.delivery === 'mirrored' && m.mentions.includes('antigravity') && current().active;
  return (
    '<article class="msg" data-message="' +
    m.seq +
    '" id="m' +
    m.seq +
    '">' +
    avatar(m.who, true) +
    '<div class="bubble"><div class="who"><b>' +
    h(names[m.who]) +
    '</b>' +
    (targets ? icon('arrow') + '<span class="target">' + h(targets) + '</span>' : '') +
    (m.urgent ? '<span class="kind urgent" title="Gemini 标记了这条紧急回信">紧急</span>' : '') +
    (cls ? '<span class="kind ' + (m.kind === 'result' ? 'good' : '') + '">' + cls + '</span>' : '') +
    '<time title="' +
    h(new Date(m.ts).toLocaleString('zh-CN')) +
    '">' +
    formatTime(m.ts) +
    '</time></div>' +
    quote +
    '<div class="text">' +
    rich(body) +
    '</div>' +
    (short ? '<button class="expander" data-expand="' + m.seq + '">展开原文</button>' : '') +
    m.files.map(fileButton).join('') +
    '<div class="delivery">' +
    statusLine(m) +
    (forward ? '<button class="forward" data-relay="' + m.seq + '">转给 Gemini</button>' : '') +
    '<span class="spacer"></span><button data-copy="' +
    m.seq +
    '" title="复制原文" aria-label="复制原文">' +
    icon('copy') +
    '</button>' +
    (current().active
      ? '<button data-reply="' +
        m.seq +
        '" title="引用回复" aria-label="引用回复">' +
        icon('reply') +
        '</button>'
      : '') +
    '</div></div></article>'
  );
}
function filtered() {
  const q = query.toLocaleLowerCase();
  return data.events.filter((m) => {
    if (filter && m.who !== filter) return false;
    if (tab === 'mention' && !m.mentions.includes('human') && !m.to.includes('human')) return false;
    if (tab === 'files' && !m.files.length) return false;
    return (
      !q ||
      [m.body, names[m.who], ...m.files.map((f) => f.name)].some((t) => t?.toLocaleLowerCase().includes(q))
    );
  });
}
function toBottom() {
  const feed = $('feed');
  feed.scrollTop = feed.scrollHeight;
  $('latest').hidden = true;
}
function draw(position = 'keep', newer = false) {
  const el = $('feed');
  const before = el.scrollHeight,
    old = el.scrollTop,
    nearBottom = before - el.clientHeight - old < 60;
  document
    .querySelectorAll('[data-tab]')
    .forEach((b) => b.setAttribute('aria-pressed', String(tab === b.dataset.tab)));
  $('filterName').textContent = names[filter] || '全部成员';
  const list = filtered();
  let html = data.more
    ? '<div class="intro"><button class="secondary" id="earlier">' +
      (limit < 800 ? '加载更早的消息' : '当前显示最近 800 条') +
      '</button></div>'
    : '';
  let today;
  for (const m of tab === 'files' ? [...list].reverse() : list) {
    const d = day(m.ts);
    if (today !== d) {
      today = d;
      html += '<div class="date">' + h(d) + '</div>';
    }
    if (tab === 'files') {
      for (const f of m.files)
        html +=
          '<div class="fileRow">' +
          fileButton(f) +
          '<div class="bar"><span class="fileAuthor">' +
          avatar(m.who) +
          h(names[m.who]) +
          ' · ' +
          formatTime(m.ts) +
          '</span><button data-jump="' +
          m.seq +
          '">定位消息</button></div></div>';
    } else html += message(m);
  }
  if (!list.length) {
    const empty =
      query || filter
        ? ['找不到匹配的内容', '换一个关键词或清除筛选。']
        : tab === 'mention'
          ? ['还没有人 @ 你', 'GPT 和 Gemini 点名你的消息会出现在这里。']
          : tab === 'files'
            ? ['还没有文件', '发送或收到的群聊附件会出现在这里。']
            : ['这里还没有消息', '选择 GPT 或 Gemini，发送第一条消息。'];
    html +=
      '<div class="empty">' +
      icon(tab === 'files' ? 'folder' : tab === 'mention' ? 'at' : 'chat') +
      '<strong>' +
      empty[0] +
      '</strong>' +
      empty[1] +
      '</div>';
  }
  el.innerHTML = html;
  paintFaces(el);
  if (position === 'bottom' || (position === 'keep' && nearBottom && tab !== 'files')) toBottom();
  else if (position === 'top') el.scrollTop = 0;
  else if (position === 'prepend') el.scrollTop = old + el.scrollHeight - before;
  else el.scrollTop = old;
  if (newer && !nearBottom && tab === 'chat' && !filter && !query) {
    $('latest').hidden = false;
    $('latest').textContent = '有新消息 ↓';
  }
  if (highlighted > 0) {
    const n = $('m' + highlighted);
    if (n) {
      n.scrollIntoView({ block: 'center' });
      n.classList.add('highlight');
    }
    highlighted = -1;
  }
}
function clearSearch(redraw = true) {
  $('query').value = '';
  $('finder').hidden = true;
  query = '';
  if (redraw && data) draw('bottom');
}
function showMessage(n) {
  clearSearch(false);
  filter = '';
  tab = 'chat';
  expanded.add(n);
  highlighted = n;
  draw('keep');
}
$('latest').onclick = toBottom;
$('feed').onscroll = () => {
  const e = $('feed'),
    gap = e.scrollHeight - e.clientHeight - e.scrollTop;
  if (gap < 55 || tab !== 'chat' || filter || query) $('latest').hidden = true;
  else if (gap > 500 && $('latest').hidden) {
    $('latest').hidden = false;
    $('latest').textContent = '回到最新 ↓';
  }
};
document.querySelectorAll('[data-tab]').forEach(
  (b) =>
    (b.onclick = () => {
      tab = b.dataset.tab;
      $('latest').hidden = true;
      draw(tab === 'chat' ? 'bottom' : 'top');
    }),
);
$('searchBtn').onclick = () => {
  if (!$('finder').hidden) return clearSearch();
  $('finder').hidden = false;
  $('query').focus();
};
$('query').oninput = () => {
  query = $('query').value.trim();
  draw('top');
};
$('clear').onclick = () => clearSearch();
$('query').onkeydown = (e) => {
  if (e.key === 'Escape') clearSearch();
};

function dialog(title, type, html) {
  modalKey++;
  dialogType = type;
  $('dialogTitle').textContent = title;
  $('inner').innerHTML = html;
  paintFaces($('inner'));
  if (!$('panel').open) $('panel').showModal();
  return modalKey;
}
function closeDialog() {
  $('panel').close();
}
$('dismiss').onclick = closeDialog;
$('panel').addEventListener('close', () => {
  dialogType = '';
  modalKey++;
  releaseURL(objectURL);
  objectURL = '';
  $('inner').replaceChildren();
});
$('panel').addEventListener('click', (e) => {
  const b = $('panel').getBoundingClientRect();
  if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) closeDialog();
});
function copy(text) {
  if (!navigator.clipboard?.writeText) return warn('请选中文字复制。');
  return navigator.clipboard
    .writeText(text)
    .then(() => warn('已复制'))
    .catch(() => warn('无法访问剪贴板，请选中文字复制。'));
}
async function preview(id) {
  const m = data.events.find((e) => e.files.some((f) => f.id === id)),
    f = m?.files.find((f) => f.id === id);
  if (!f) return;
  const k = dialog('文件预览', 'file', '<p>正在核验附件…</p>'),
    dest = data.current;
  try {
    const b = await request('file', { room: dest, file: id }, true);
    if (k !== modalKey || !$('panel').open) return;
    const digest = await crypto.subtle.digest('SHA-256', b);
    const hash = [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, '0')).join('');
    if (hash !== f.sha256 || b.length !== f.size) throw new Error('附件校验失败');
    if (k !== modalKey) return;
    const isImg = /^image\/(png|jpeg|webp|gif)$/.test(f.mime);
    const text = f.mime === 'text/plain' ? new TextDecoder().decode(b) : null;
    const blob = new Blob([b], { type: isImg ? f.mime : 'application/octet-stream' });
    const previewURL = isImg && desktop ? await imageURL(blob) : null;
    if (k !== modalKey || !$('panel').open) return;
    const url = URL.createObjectURL(blob);
    objectURL = url;
    let previewHTML = '';
    if (text !== null)
      previewHTML =
        '<pre dir="auto">' +
        h(text.slice(0, 100000)) +
        '</pre>' +
        (text.length > 100000 ? '<p>仅预览前 10 万个字符。下载获取完整内容。</p>' : '');
    else if (isImg) previewHTML = '<img alt="附件预览">';
    else previewHTML = '<p>这个格式请在下载后用本机应用打开。</p>';
    $('inner').innerHTML =
      '<div class="previewName">' +
      fileIcon(f) +
      '<div><b>' +
      h(f.name) +
      '</b><small>' +
      h(names[m.who]) +
      ' · ' +
      bytes(f.size) +
      ' · ' +
      formatTime(m.ts) +
      '</small></div></div>' +
      previewHTML +
      '<details><summary>已验证 SHA-256</summary><div class="digest">' +
      hash +
      '</div></details><div class="bar">' +
      (text !== null ? '<button class="secondary" id="copyFile">复制内容</button>' : '') +
      '<a id="download" class="primary" href="' +
      url +
      '" download="' +
      h(f.name) +
      '">' +
      icon('download') +
      ' 下载原件</a></div>';
    if (isImg) $('inner').querySelector('img').src = previewURL || url;
    if ($('copyFile')) $('copyFile').onclick = () => copy(text);
  } catch (e) {
    if (k === modalKey) $('inner').textContent = e.message || '无法预览文件';
  }
}
const option = (r) =>
  '<button class="item" data-room="' +
  r.id +
  '"><span class="flex"><span class="label">' +
  h(r.title) +
  '</span><small>' +
  h(r.model) +
  ' · ' +
  h(summary(r)) +
  (r.default && data.sync.enabled ? ' · 接收点名' : '') +
  '</small></span>' +
  (r.id === data.current ? icon('ok') : '') +
  '</button>';
const hasRail = matchMedia('(min-width: 980px)'),
  hasContext = matchMedia('(min-width: 1200px)');
for (const mq of [hasRail, hasContext])
  mq.addEventListener('change', () => {
    if (data && !locked) wide();
  });
function wide() {
  for (const [mq, id] of [
    [hasRail, 'rail'],
    [hasContext, 'context'],
  ]) {
    if (!mq.matches && $(id).childElementCount) {
      $(id).replaceChildren();
      delete $(id).dataset.view;
    }
  }
  if (!hasRail.matches) return;
  const groups = data.rooms.filter((r) => !r.closed);
  const past = data.rooms.filter((r) => r.closed);
  const html =
    '<h2>协作会话</h2>' +
    groups.map(option).join('') +
    (past.length
      ? '<details ' +
        (current()?.closed ? 'open' : '') +
        '><summary>已归档（' +
        past.length +
        '）</summary>' +
        past.map(option).join('') +
        '</details>'
      : '');
  if ($('rail').dataset.view !== html) {
    $('rail').innerHTML = html;
    $('rail').dataset.view = html;
    bindRooms($('rail'));
  }
  if (!hasContext.matches) return;
  const files = data.events
    .slice()
    .reverse()
    .flatMap((e) => e.files)
    .slice(0, 4);
  const info =
    '<h2>群成员</h2>' +
    membersHTML() +
    '<h2>近期文件</h2>' +
    (files.map(fileButton).join('') || '<small>还没有文件</small>');
  if ($('context').dataset.view !== info) {
    $('context').innerHTML = info;
    paintFaces($('context'));
    $('context').dataset.view = info;
    $('context')
      .querySelectorAll('[data-preview]')
      .forEach((b) => (b.onclick = () => preview(b.dataset.preview)));
  }
}
$('switcher').onclick = () => {
  const active = data.rooms.filter((r) => !r.closed),
    closed = data.rooms.filter((r) => r.closed);
  dialog(
    '当前聊天的会话',
    'rooms',
    active.map(option).join('') + (closed.length ? '<h3>已归档</h3>' + closed.map(option).join('') : ''),
  );
  bindRooms($('inner'));
};
function bindRooms(root) {
  root.querySelectorAll('[data-room]').forEach(
    (btn) =>
      (btn.onclick = async () => {
        if (btn.dataset.room === roomId) {
          closeDialog();
          return;
        }
        if (sending) return;
        if (
          ($('draft').value.trim() || uploads.length || reply) &&
          !(await confirmAction('切换会话会清空未发送的内容。确定切换吗？', '切换会话'))
        )
          return;
        roomId = btn.dataset.room;
        limit = 100;
        revision = '';
        closeDialog();
        await refresh(true);
      }),
  );
}
$('filter').onclick = () => {
  dialog(
    '筛选发言人',
    'member',
    ['', 'human', 'codex', 'antigravity']
      .map(
        (w) =>
          '<button class="item" data-person="' +
          w +
          '">' +
          (w ? avatar(w) : '<span class="avatar">' + icon('chat') + '</span>') +
          '<span class="flex">' +
          (names[w] || '全部成员') +
          '</span>' +
          (filter === w ? icon('ok') : '') +
          '</button>',
      )
      .join(''),
  );
  document.querySelectorAll('[data-person]').forEach(
    (btn) =>
      (btn.onclick = () => {
        filter = btn.dataset.person;
        closeDialog();
        draw('top');
      }),
  );
};
function membersHTML() {
  return (
    '<div class="members">' +
    Object.entries(names)
      .map(
        ([k, v]) =>
          '<span class="member">' +
          avatar(k, true) +
          '<b>' +
          v +
          '</b><small>' +
          { human: '本机用户', codex: 'Codex', antigravity: 'Antigravity' }[k] +
          '</small></span>',
      )
      .join('') +
    '</div>'
  );
}
function profile(who) {
  if (!['codex', 'antigravity'].includes(who)) return;
  const name = names[who],
    r = current(),
    image = photos.get(who);
  const detail = who === 'codex' ? 'Codex' : 'Antigravity';
  const meta =
    who === 'codex'
      ? '消息进入 GPT 收件箱。需要时可勾选提醒一次。'
      : (r.model ? h(r.model) + '<br>' : '') + h(data.online || r.closed ? summary(r) : 'Gemini 离线');
  const markup =
    '<div class="profile">' +
    (image
      ? '<img class="identityPhoto" data-portrait="' + who + '" alt="' + name + ' 的头像">'
      : avatar(who)) +
    '<h2>' +
    name +
    '</h2><small>' +
    detail +
    '</small><p>' +
    meta +
    '</p>' +
    '<div class="bar"><button class="secondary" id="theirMessages">查看发言</button>' +
    (r.active
      ? '<button class="primary" id="mentionPerson" ' +
        (sending ? 'disabled' : '') +
        '>@' +
        name +
        '</button>'
      : '') +
    '</div></div>';
  if (dialogType === 'profile-' + who && $('inner').dataset.profile === markup && $('theirMessages')) return;
  $('inner').dataset.profile = markup;
  dialog('成员资料', 'profile-' + who, markup);
  $('theirMessages').onclick = () => {
    closeDialog();
    filter = who;
    tab = 'chat';
    clearSearch(false);
    draw('bottom');
  };
  if ($('mentionPerson'))
    $('mentionPerson').onclick = () => {
      closeDialog();
      if (!targets().includes(who)) toggleRecipient(who);
      field.focus();
    };
}
document.addEventListener('click', (e) => {
  const who = e.target.closest('[data-member]')?.dataset.member;
  if (who && !locked && data) profile(who);
});
let savingUrgent = false;
async function setUrgentPermission(e) {
  const box = e.currentTarget;
  const r = current(),
    enabled = box.checked;
  // Keep showing the saved value until the host confirms it. Never apply a
  // delayed confirmation to a different conversation or another dialog.
  box.checked = r.geminiUrgent;
  if (savingUrgent || !r.active || enabled === r.geminiUrgent) return;
  const opening = modalKey;
  savingUrgent = true;
  box.disabled = true;
  try {
    if (
      enabled &&
      !(await confirmAction(
        '允许「' +
          r.title +
          '」中的 Gemini 在紧急时提醒 GPT？每次会在原 Codex 聊天的用户侧排入一条固定提示，可能消耗一轮额度。可随时关闭。',
        '允许紧急提醒',
      ))
    )
      return;
    if (opening !== modalKey || dialogType !== 'settings' || current()?.id !== r.id || locked) return;
    const saved = await request('urgent', { room: r.id, enabled, confirm_queue: enabled });
    if (saved?.enabled !== enabled) throw Error('未能确认设置，请重新打开群聊查看。');
    if (current()?.id === r.id) {
      current().geminiUrgent = enabled;
      if (dialogType === 'settings') renderSettings();
    }
    await refresh(true);
  } catch (err) {
    if (dialogType === 'settings' && current()?.id === r.id && $('urgentError')) {
      $('urgentError').hidden = false;
      $('urgentError').textContent = err.message;
    } else warn(err.message);
  } finally {
    savingUrgent = false;
    const visible = $('geminiUrgent');
    if (visible && current()) {
      visible.checked = current().geminiUrgent;
      visible.disabled = !current().active;
    }
  }
}
function renderSettings() {
  const r = current();
  const stat =
    {
      ready: '已连接',
      connecting: '正在连接',
      limited: '仅获取到近期记录',
      paused: '等待可用会话',
      offline: '暂时无法读取主聊天',
      off: '已关闭',
    }[data.sync.state] || '';
  const target = data.rooms.find((x) => x.default);
  const syncLabel = r.default || !data.sync.enabled ? '同步主聊天的点名消息' : '改由此会话接收点名';
  const check = data.sync.enabled && r.default;
  const urgent =
    typeof r.geminiUrgent === 'boolean'
      ? '<label class="setting"><span>允许 Gemini 紧急提醒 GPT</span>' +
        '<input id="geminiUrgent" type="checkbox" aria-describedby="urgentHelp" ' +
        (r.geminiUrgent ? 'checked ' : '') +
        (r.active ? '' : 'disabled') +
        '></label><p id="urgentHelp">' +
        (r.active
          ? '仅限「' +
            h(r.title) +
            '」。Gemini 可在需要立即处理的回信上单独选择提醒。每次可能消耗一轮 Codex 额度，普通 @GPT 只进收件箱。'
          : '此会话未接通或已归档，无法开启提醒。') +
        '</p><p class="warning" id="urgentError" role="alert" hidden></p>'
      : '<p>紧急提醒需要本机协作桥 1.3，请更新后重新打开群聊。</p>';
  const html =
    membersHTML() +
    urgent +
    '<div class="setting"><span>' +
    h(syncLabel) +
    '</span><input id="sync" type="checkbox" aria-label="同步明确点名的主聊天消息" ' +
    (check ? 'checked ' : '') +
    (r.active ? '' : 'disabled') +
    '></div><p>只显示你在这条 Codex 聊天中明确 @GPT 或 @Gemini 的新消息。主聊天附件、普通私聊和工具输出不进入群聊。同步本身不会转发给 Gemini。</p><p>点名同步 · ' +
    h(stat) +
    (target && data.sync.enabled ? ' · ' + h(target.title) : '') +
    '</p><div class="setting">本群投递方式</div><p>@Gemini 直接发到当前 Antigravity 会话。@GPT 放入 GPT 收件箱。可单独勾选提醒一次，届时 Codex 用户侧会出现固定提示，可能消耗一轮额度。</p><p>在两个客户端保留协作记录。群聊页使用本机连接，附件以副本传递。页面不会自动互发消息。</p><div class="setting">Gemini 模型</div><p>' +
    h(r.model) +
    (r.modelStatus === 'pending' ? ' · 等待首条响应' : '') +
    '</p><p>当前状态 · ' +
    h(summary(r)) +
    '</p>' +
    (r.modelStatus === 'different'
      ? '<div class="warning">响应模型与请求不同。请求为 ' + h(r.modelRequested) + '</div>'
      : '') +
    (desktop
      ? '<div class="setting">本机插件 · ' +
        h(desktop.version) +
        '</div><p>只连接已绑定的群，切换 Codex 聊天不会改变绑定。提醒发送至绑定群的原聊天。</p>'
      : '<div class="setting">此浏览器</div><p>仅在信任的本机窗口使用。授权最长保留 14 天。</p><div class="bar"><button id="logout" class="secondary">退出本页</button></div>');
  if ($('inner').dataset.settings === html && $('sync')) return;
  $('inner').dataset.settings = html;
  $('inner').innerHTML = html;
  paintFaces($('inner'));
  if ($('geminiUrgent')) {
    if (savingUrgent) $('geminiUrgent').disabled = true;
    $('geminiUrgent').onchange = setUrgentPermission;
  }
  $('sync').onchange = async () => {
    const on = $('sync').checked;
    try {
      await request('sync', { room: data.current, enabled: on });
      await refresh(true);
      warn(on ? '仅同步明确点名的消息' : '已停止同步主聊天');
    } catch (e) {
      warn(e.message);
      $('sync').checked = !on;
    }
  };
  if ($('logout'))
    $('logout').onclick = async () => {
      try {
        await request('logout');
        localStorage.removeItem(key);
        access = '';
        disable('本页授权已结束。需要时，可以从原 Codex 聊天重新打开。');
      } catch (e) {
        warn(e.message);
      }
    };
}
$('settingsBtn').onclick = () => {
  dialog('成员与同步设置', 'settings', '');
  renderSettings();
};
async function relay(m) {
  const dest = data.current;
  dialog(
    '确认转交给 Gemini',
    'confirm',
    '<p>只转交这一条文字，不带主聊天历史或其他附件。</p><pre>' +
      h(m.body) +
      '</pre><div class="bar"><button class="secondary" id="no">取消</button><button class="primary" id="yes">转给 Gemini</button></div>',
  );
  $('no').onclick = closeDialog;
  $('yes').onclick = async () => {
    $('yes').disabled = true;
    try {
      const result = await request('relay', { room: dest, seq: m.seq });
      closeDialog();
      warn(result.repeated ? '这条消息已处理' : '已加入投递队列');
      await refresh(true);
    } catch (e) {
      if ($('yes')) $('yes').disabled = false;
      warn(e.message);
    }
  };
}
$('feed').onclick = async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const d = b.dataset;
  if (b.id === 'earlier') {
    if (limit < 800) {
      limit = Math.min(800, limit + 100);
      const feed = $('feed'),
        height = feed.scrollHeight,
        top = feed.scrollTop;
      await refresh(true);
      feed.scrollTop = top + feed.scrollHeight - height;
    }
    return;
  }
  if (d.expand) {
    const el = $('m' + d.expand),
      y = el.getBoundingClientRect().top;
    expanded.add(+d.expand);
    draw('keep');
    $('feed').scrollTop += $('m' + d.expand).getBoundingClientRect().top - y;
    return;
  }
  if (d.preview) {
    preview(d.preview);
    return;
  }
  if (d.jump) {
    showMessage(+d.jump);
    return;
  }
  const msg = data.events.find((m) => m.seq === +(d.copy || d.reply || d.relay));
  if (!msg) return;
  if (d.copy) copy(msg.body);
  if (d.relay) relay(msg);
  if (d.reply) {
    reply = msg;
    if (msg.who !== 'human' && !targets().includes(msg.who)) toggleRecipient(msg.who);
    composer();
    $('draft').focus();
  }
};

function targets() {
  const s = $('draft').value.replace(
    /\x60[^\x60\n]*\x60|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"|https?:\/\/\S+/gu,
    ' ',
  );
  const list = new Set();
  for (const m of s.matchAll(
    /(?:^|[\s，。！、？；：,:!?;）(（【\[])[@＠](Gemini|GPT|全体|所有人)(?=$|[\s，。！、？；：,:!?;）)】\]～~…]|请|能否|帮|你|麻烦)/giu,
  )) {
    const w = m[1].toLowerCase();
    if (w === 'gemini') list.add('antigravity');
    else if (w === 'gpt') list.add('codex');
    else {
      list.add('codex');
      list.add('antigravity');
    }
  }
  return [...list];
}
const field = $('draft');
function toggleRecipient(w) {
  if (sending) return;
  const re =
    w === 'codex'
      ? /[@＠]GPT(?=[\s，。！、？；：,:!?;）)】\]～~…]|请|能否|帮|你|麻烦|$)\s*/iu
      : /[@＠]Gemini(?=[\s，。！、？；：,:!?;）)】\]～~…]|请|能否|帮|你|麻烦|$)\s*/iu;
  let s = field.value;
  if (targets().includes(w)) {
    if (/[@＠](全体|所有人)/.test(s))
      s = s.replace(/[@＠](全体|所有人)/g, '@' + names[w === 'codex' ? 'antigravity' : 'codex']);
    else s = s.replace(re, '');
  } else if (s.length + names[w].length + 2 <= 5500) s = '@' + names[w] + ' ' + s;
  field.value = s;
  field.focus();
  field.setSelectionRange(s.length, s.length);
  changed();
}
document.querySelectorAll('[data-to]').forEach((b) => (b.onclick = () => toggleRecipient(b.dataset.to)));
function composer() {
  if (!data) return;
  const selected = targets(),
    gpt = selected.includes('codex'),
    cat = selected.includes('antigravity');
  const disabled = down || sending || !current()?.active;
  document.querySelectorAll('[data-to]').forEach((b) => {
    b.disabled = sending;
    b.setAttribute('aria-pressed', String(selected.includes(b.dataset.to)));
  });
  $('reference').hidden = !reply;
  if (reply) {
    $('reference').innerHTML =
      '<span class="cut">回复 ' +
      names[reply.who] +
      '　' +
      h(strip(reply.body)) +
      '</span><button class="iconBtn" id="removeQuote" aria-label="取消引用">' +
      icon('x') +
      '</button>';
    $('removeQuote').onclick = () => {
      reply = null;
      changed();
    };
  }
  $('uploads').hidden = !uploads.length;
  $('uploads').innerHTML = uploads
    .map(
      (f, i) =>
        '<div class="chip"><span class="cut">' +
        h(f.name) +
        '</span><button data-remove="' +
        i +
        '" aria-label="移除附件" class="iconBtn">' +
        icon('x') +
        '</button></div>',
    )
    .join('');
  $('bellBox').hidden = !gpt;
  if (!gpt) $('bell').checked = false;
  $('bell').disabled = sending;
  $('add').disabled = sending;
  field.disabled = sending;
  const bits = field.value.replace(/[@＠](Gemini|GPT|所有人|全体)/gi, '').trim();
  const missing = !bits && !uploads.length;
  $('send').disabled = disabled || missing || !selected.length || field.value.length > 5500;
  $('toInfo').textContent = down
    ? '连接断开，草稿保留'
    : sending
      ? '正在发送…'
      : !selected.length
        ? '选择收信人 · Ctrl + Enter 发送'
        : cat && gpt
          ? '发送给两位成员'
          : gpt
            ? '发送到 GPT 收件箱'
            : data.online
              ? '发送给 Gemini'
              : 'Gemini 离线，发送后排队 15 分钟';
  $('alertLine').hidden = !$('bell').checked;
  if ($('bell').checked)
    $('alertLine').textContent =
      '本条额外提醒一次。Codex 用户侧会出现“GPT × Gemini 协作群收到消息”，可能消耗一轮额度。';
}
function resize() {
  field.style.height = 'auto';
  field.style.height = Math.max(34, Math.min(field.scrollHeight, 144)) + 'px';
}
function changed() {
  composeRequest = null;
  composer();
  resize();
}
function picker() {
  const prefix = field.value.slice(0, field.selectionStart);
  const typed = prefix.match(/(?:^|\s)([@＠][a-z]{0,6})$/i);
  if (!typed || composing || sending) {
    $('picker').hidden = true;
    return;
  }
  const who = ['codex', 'antigravity'].filter((k) =>
    names[k].toLowerCase().startsWith(typed[1].slice(1).toLowerCase()),
  );
  if (!who.length) {
    $('picker').hidden = true;
    return;
  }
  pickerIndex = Math.max(0, Math.min(pickerIndex, who.length - 1));
  $('picker').hidden = false;
  $('picker').innerHTML = who
    .map(
      (k, i) =>
        '<button class="' +
        (i === pickerIndex ? 'active' : '') +
        '" data-put="' +
        k +
        '">' +
        avatar(k) +
        '@' +
        names[k] +
        '</button>',
    )
    .join('');
  paintFaces($('picker'));
  $('picker')
    .querySelectorAll('button')
    .forEach(
      (b) =>
        (b.onmousedown = (e) => {
          e.preventDefault();
          const end = field.selectionStart,
            start = end - typed[1].length;
          field.setRangeText('@' + names[b.dataset.put] + ' ', start, end, 'end');
          $('picker').hidden = true;
          field.focus();
          changed();
        }),
    );
}
field.oncompositionstart = () => {
  composing = true;
  $('picker').hidden = true;
};
field.oncompositionend = () => {
  composing = false;
  changed();
  picker();
};
field.oninput = () => {
  changed();
  pickerIndex = 0;
  picker();
};
field.onblur = () => {
  $('picker').hidden = true;
};
field.onpaste = (e) => {
  if (e.clipboardData.files.length) {
    e.preventDefault();
    addFiles(e.clipboardData.files);
  }
};
field.onkeydown = (e) => {
  if (e.isComposing || composing) return;
  if (!$('picker').hidden) {
    if (e.key === 'Escape') {
      $('picker').hidden = true;
      return;
    }
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault();
      pickerIndex += e.key === 'ArrowDown' ? 1 : -1;
      picker();
      return;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      $('picker')
        .querySelector('.active')
        ?.dispatchEvent(new MouseEvent('mousedown', { cancelable: true }));
      return;
    }
  }
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    $('send').click();
  }
};
function addFiles(newFiles) {
  if (sending || !current()?.active) return;
  const next = [...uploads, ...newFiles];
  if (
    next.length > 8 ||
    next.some((f) => f.size > 12582912) ||
    next.reduce((n, f) => n + f.size, 0) > 25165824
  )
    return warn('最多 8 个文件，每个不超过 12 MiB，合计 24 MiB。');
  uploads = next;
  changed();
}
$('bell').onchange = changed;
$('add').onclick = () => $('file').click();
$('file').onchange = () => {
  addFiles($('file').files);
  $('file').value = '';
};
$('uploads').onclick = (e) => {
  const btn = e.target.closest('[data-remove]');
  if (btn && !sending) {
    uploads.splice(+btn.dataset.remove, 1);
    changed();
  }
};
document.addEventListener('dragover', (e) => {
  if (e.dataTransfer.types.includes('Files')) e.preventDefault();
});
document.addEventListener('drop', (e) => {
  if (e.dataTransfer.files.length) {
    e.preventDefault();
    if (!locked && !$('panel').open) addFiles(e.dataTransfer.files);
  }
});
const b64 = async (f) => ({ name: f.name, base64: (await asDataURL(f)).split(',')[1] || '' });
$('confirmCancel').onclick = () => $('confirmBox').close('no');
$('confirmOK').onclick = () => $('confirmBox').close('yes');
function confirmAction(message, ok) {
  if (!desktop) return Promise.resolve(window.confirm(message));
  return new Promise((resolve) => {
    const confirmBox = $('confirmBox');
    $('confirmText').textContent = message;
    $('confirmOK').textContent = ok;
    confirmBox.returnValue = '';
    confirmBox.onclose = () => resolve(confirmBox.returnValue === 'yes');
    confirmBox.showModal();
  });
}
$('send').onclick = async () => {
  if ($('send').disabled || sending) return;
  const selected = targets(),
    dest = data.current;
  const text = field.value.trim(),
    notify = $('bell').checked;
  if (
    notify &&
    !(await confirmAction(
      '除群内投递外，再向绑定的 Codex 原聊天发送一次固定提示？提示显示在用户侧，可能消耗一轮额度。',
      '提醒并发送',
    ))
  )
    return;
  sending = true;
  composer();
  composeRequest ??= crypto.randomUUID();
  try {
    const files = await Promise.all(uploads.map(b64));
    const response = await request('send', {
      room: dest,
      data: {
        message: text,
        targets: selected,
        reply: reply?.seq || null,
        request_id: composeRequest,
        notify,
        files,
      },
    });
    if (response.notify === 'failed' || response.notify === 'uncertain')
      warn('群消息已保存。GPT 提醒尚未确认，请勿重复发送。');
    field.value = '';
    uploads = [];
    reply = null;
    composeRequest = null;
    $('bell').checked = false;
    resize();
    tab = 'chat';
    filter = '';
    clearSearch(false);
    await refresh(true);
    draw('bottom');
  } catch (e) {
    warn(e.code ? e.message : '尚未确认送达，保留了草稿。重试同一条不会重复投递。');
  } finally {
    sending = false;
    composer();
    field.focus();
  }
};
init();
