// No real home, group sessions or network traffic are needed to check the UI contract.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { roomClearance } from '../desktop-build/layout.mjs';

const root = new URL('../desktop/plugins/gpt-gemini-room/', import.meta.url);
const read = (name) => readFileSync(new URL(name, root), 'utf8');
const manifest = JSON.parse(read('plugin.json'));
const html = read('assets/room.html');
const surfaces = ['global', 'thread'];
const versions = ['1.2.0', '1.2.1', '1.2.2'];
const uri = (s, v) => 'ui://' + manifest.name + '/' + s + '-v' + v.replaceAll('.', '-');

const centerColumn = { top: 0, bottom: 934, left: 274, right: 1124 };
const minimized = { x: 1396, y: 885, width: 36, height: 36 };
const expanded = { x: 443.33, y: 877.33, width: 561.33, height: 45.33 };
test('a minimized host bubble in the side rail never lifts the center conversation', () => {
  assert.deepEqual(roomClearance(centerColumn, [minimized], 0, true), { bottom: 0, left: 0, right: 0 });
  assert.equal(roomClearance({ ...centerColumn, left: 1124, right: 1440 }, [minimized]).bottom, 49);
  assert.equal(roomClearance(centerColumn, [minimized], 9, true).bottom, 9);
});
test('expanded host input reserves only its own footprint and does not double-count safe insets', () => {
  assert.equal(roomClearance(centerColumn, [expanded], 8, true).bottom, 57);
  assert.equal(roomClearance(centerColumn, [expanded, minimized], 62, true).bottom, 62);
  assert.equal(roomClearance({ ...centerColumn, left: 0, right: 274 }, [expanded], 0).bottom, 0);
  assert.equal(roomClearance(centerColumn, [], 0, true).bottom, 0);
});
test('narrow layouts clear the corner on the affected side and protect the button row', () => {
  const pane = { ...centerColumn, left: 0, right: 375 };
  assert.deepEqual(roomClearance(pane, [{ ...minimized, x: 331 }], 0, true), {
    bottom: 0,
    left: 0,
    right: 52,
  });
  assert.deepEqual(roomClearance(pane, [{ ...minimized, x: 8 }], 0, true), { bottom: 0, left: 52, right: 0 });
  assert.deepEqual(roomClearance({ ...pane, right: 290 }, [{ ...minimized, x: 246 }], 0, true), {
    bottom: 49,
    left: 0,
    right: 0,
  });
  assert.deepEqual(roomClearance(pane, [{ ...minimized, x: 160 }], 0, true), {
    bottom: 49,
    left: 0,
    right: 0,
  });
});
test('stale, out-of-view or invalid bounds cannot push the group out of the viewport', () => {
  const invalid = [
    null,
    {},
    { ...expanded, x: NaN },
    { ...expanded, width: -1 },
    { ...expanded, x: 1124 },
    { ...expanded, y: -1 },
    { ...expanded, y: 935 },
  ];
  assert.deepEqual(roomClearance(centerColumn, invalid, 4, true), { bottom: 4, left: 0, right: 0 });
  assert.deepEqual(roomClearance(centerColumn, null, 0, true), { bottom: 0, left: 0, right: 0 });
  assert.ok(html.includes(read('../../../desktop-build/layout.mjs')));
  assert.ok(html.includes(read('../../../desktop-build/layout.css')));
  assert.doesNotMatch(html, /document\.body\.style\.padding\s*=/);
});
function exchange(calls) {
  const input =
    calls
      .map(([method, params = {}], id) => JSON.stringify({ jsonrpc: '2.0', id, method, params }))
      .join('\n') + '\n';
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('server.mjs', root))], {
    input,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
    timeout: 12000,
    windowsHide: true,
  });
  assert.equal(child.status, 0, child.stderr);
  const lines = child.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .sort((a, b) => a.id - b.id);
  assert.deepEqual(
    lines.map((line) => line.id),
    calls.map((_, i) => i),
  );
  return lines;
}
test('app manifest, both entrypoints and server share the two outlined navigation icons', () => {
  const [discovery, listing] = exchange([['server/discover'], ['tools/list']]);
  const icons = discovery.result._meta['io.modelcontextprotocol/serverInfo'].icons;
  const ui = manifest.extensions['com.openai'].interface;
  const entries = listing.result.tools.filter((t) => t._meta['openai/ui']?.entrypoints);
  assert.equal(entries.length, 2);
  assert.deepEqual(
    icons.map((i) => i.theme),
    ['light', 'dark'],
  );
  for (const tool of entries) {
    assert.deepEqual(tool.icons, icons);
    assert.equal(tool._meta['openai/iconStyle'], 'monochrome');
    assert.equal(tool._meta.ui.resourceUri, uri(tool._meta['openai/ui'].entrypoints[0].type, '1.2.2'));
    assert.deepEqual(tool._meta.ui.visibility, ['app']);
  }
  for (const icon of icons) {
    const suffix = icon.theme === 'dark' ? 'Dark' : '';
    const svg = read(ui['logo' + suffix]);
    assert.equal(read(ui['composerIcon' + suffix]), svg);
    assert.equal('data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'), icon.src);
    assert.match(svg, /viewBox="0 0 20 20"/);
    assert.match(svg, /fill="none"/);
    assert.match(svg, /stroke-width="1\.33"/);
    assert.doesNotMatch(svg, /<(rect|image|script)\b/);
  }
  assert.notEqual(icons[0].src, icons[1].src);
  assert.doesNotMatch(html, /<link[^>]+rel="icon"|__ROOM_VERSION__/);
});
test('header and loading view share the native transparent navigation paths and follow the active theme', () => {
  const extract = (s) => Array.from(s.matchAll(/<path d="([^"]+)"/g), (p) => p[1]);
  const expected = extract(read('assets/mark.svg'));
  assert.equal(expected.length, 2);
  assert.deepEqual(extract(read('assets/mark-dark.svg')), expected);
  const marks = [...html.matchAll(/<svg [^>]*class="roomMark"[^>]*>[\s\S]*?<\/svg>/g)];
  assert.equal(marks.length, 2);
  for (const [i, m] of marks.entries()) {
    const svg = m[0];
    assert.deepEqual(extract(svg), expected);
    assert.match(svg, /aria-hidden="true"/);
    assert.match(svg, /fill="none" stroke="currentColor" stroke-width="1\.33"/);
    assert.doesNotMatch(svg, /<(rect|image|script)\b/);
    const size = i === 0 ? 36 : 48;
    assert.ok(svg.includes('width="' + size + '" height="' + size + '"'));
  }
  assert.match(html, /\.roomMark\s*\{[^}]*color:\s*var\(--ink\)/);
  assert.match(html, /\.top \.roomMark\s*\{[^}]*width:\s*31px/);
  assert.doesNotMatch(html, /data:image\/svg\+xml;base64|\/mark\.svg/);
});
test('cached global and thread addresses resolve to the same current app without adding network access', () => {
  const valid = surfaces.flatMap((s) => versions.map((v) => uri(s, v)));
  const invalid = [uri('wrong', '1.2.0'), uri('global', '9.9.9'), valid[0] + '?x=1', 'file:///unrelated'];
  const calls = [...valid, ...invalid].map((uri) => ['resources/read', { uri }]);
  for (const { id, result, error } of exchange(calls)) {
    if (id >= valid.length) {
      assert.equal(error.code, -32002);
      continue;
    }
    const page = result.contents[0];
    assert.equal(page.uri, valid[id]);
    assert.ok(page.text === html, 'stale app HTML');
    assert.ok(page.text.includes("const version = '" + manifest.version + "'"));
    assert.deepEqual(page._meta.ui.csp, { connectDomains: [], resourceDomains: [] });
  }
});
test('authenticated native images use inline bytes, web images retain revocable blob URLs', async () => {
  const source = read('../../../plugin/panel/app.js');
  const a = source.indexOf('function asDataURL('),
    b = source.indexOf('function paintFaces(');
  assert.ok(a > 0 && b > a && html.includes(source), 'build the desktop app before testing');
  const fixture = new Blob([Uint8Array.from([255, 216, 255, 217])], { type: 'image/jpeg' });
  class FileReader {
    async readAsDataURL(blob) {
      this.result =
        'data:' + blob.type + ';base64,' + Buffer.from(await blob.arrayBuffer()).toString('base64');
      this.onload();
    }
  }
  const released = [];
  const URL = { createObjectURL: () => 'blob:preview', revokeObjectURL: (u) => released.push(u) };
  for (const desktop of [true, false]) {
    const api = runInNewContext(source.slice(a, b) + '\n({imageURL,releaseURL})', {
      FileReader,
      desktop,
      URL,
    });
    const value = await api.imageURL(fixture);
    assert.equal(value, desktop ? 'data:image/jpeg;base64,/9j/2Q==' : 'blob:preview');
    api.releaseURL(value);
  }
  assert.deepEqual(released, ['blob:preview']);
});
