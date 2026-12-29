import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const desktop = 'desktop/plugins/gpt-gemini-room/';
const read = (key) => readFileSync(new URL(key, root), 'utf8');
const json = (key) => JSON.parse(read(key));
const plugin = json('plugin/plugin.json');
const app = json(desktop + 'plugin.json');
const page = read(desktop + 'assets/room.html');

test('the published entry name, legacy IDs and release numbers agree across both clients', () => {
  const catalog = json('desktop/.agents/plugins/marketplace.json');
  assert.equal(plugin.name, 'dragon-cat-bridge');
  assert.equal(plugin.displayName, 'Dragon Cat Bridge');
  assert.equal(app.extensions['com.openai'].interface.displayName, plugin.displayName);
  assert.equal(app.name, 'gpt-gemini-room');
  assert.equal(catalog.name, 'local-collaboration');
  assert.equal(catalog.plugins[0].name, app.name);
  assert.equal(app.version, plugin.version);
  assert.equal(read('plugin/src/build.txt').trim().split('-')[0], app.version);
  assert.ok(page.includes("const version = '" + app.version + "'"));
  assert.ok(read('Upgrade.ps1').includes("if($v -eq '" + app.version + "')"));
  assert.match(read('codex-skill/agents/openai.yaml'), /display_name: "Dragon Cat Bridge"/);
});

test('both panels use the terminal and spark fallbacks with the same room title', () => {
  const web = read('plugin/panel/index.html');
  for (const markup of [page, web]) {
    assert.match(markup, /<h1>GPT × Gemini <span>协作群<\/span><\/h1>/);
    assert.match(markup, /<symbol id="s-gpt"[^>]*>\s*<path d="M4\.5 6\.2 10\.8 12l-6\.3 5\.8m8\.6-\.1h6\.4"/);
    assert.match(markup, /<symbol id="s-gem"[^>]*>\s*<path\s+fill="currentColor"/);
    assert.doesNotMatch(markup, /id="weave"/);
  }
});

test('bundled upgrade inventories cover both components and the hidden marketplace', () => {
  const sources = read('Upgrade.ps1') + read('Install-Desktop.ps1');
  const manifests = new Set([...sources.matchAll(/'((?:desktop|upgrade)-[\d.]+\.json)'/g)].map((m) => m[1]));
  assert.ok(manifests.has('desktop-1.3.0.json') && manifests.has('upgrade-1.3.0.json'));
  for (const filename of manifests) {
    const entries = json(filename);
    const keys = new Set(entries.map((e) => e.key));
    assert.equal(entries.length, keys.size);
    if (filename.startsWith('desktop-')) assert.ok(keys.has('desktop/.agents/plugins/marketplace.json'));
    else assert.ok(keys.has('plugin/plugin.json') && keys.has('codex-skill/SKILL.md'));
    for (const entry of entries) {
      assert.match(entry.key, /^(desktop|plugin|codex-skill)\//);
      assert.ok(!entry.key.split('/').includes('..'));
      assert.match(entry.sha256, /^[0-9a-f]{64}$/i);
    }
  }
});

test('the preview uses the bundled app, no runtime profile is distributed, and licenses are present', () => {
  const demo = read('docs/preview.html');
  assert.ok(demo.includes("frame.src = '../" + desktop + "assets/room.html'"));
  assert.ok(demo.includes("connect-src 'none'"));
  assert.doesNotMatch(demo, /(?:https?:\/\/|#connect=|\bfetch\s*\(|\bWebSocket\b)/);
  for (const path of ['LICENSE', 'plugin/vendor/ws/LICENSE']) {
    assert.match(read(path), /Permission is hereby granted/);
  }
  for (const path of ['docs/images/room-light.png', 'docs/images/room-dark.png']) {
    assert.ok(existsSync(new URL(path, root)), path);
  }
  for (const source of ['plugin/', 'desktop/', 'codex-skill/']) {
    const paths = readdirSync(new URL(source, root), { recursive: true });
    for (const path of paths) {
      assert.doesNotMatch(
        path,
        /(^|[\\/])(?:local-runtime\.json|auth\.json|portraits|backups|outbox|attachments|\.env[^\\/]*)$|\.(?:sqlite.*|log|jpe?g|jsonl)$/i,
      );
    }
  }
});
