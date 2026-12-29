import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const src = (rel) => new URL(rel, import.meta.url);
const read = (rel) => readFileSync(src(rel), 'utf8');
const out = '../desktop/plugins/gpt-gemini-room/assets/';
mkdirSync(src(out), { recursive: true });
const manifest = JSON.parse(read('../desktop/plugins/gpt-gemini-room/plugin.json'));
// Use one outline for navigation, the header and the opening state. The two
// in-page copies inherit the live host theme without an external image request.
const glyph = read('./mark.svg').trim();
if (!glyph.includes('stroke="currentColor"')) throw Error('missing monochrome icon');
for (const [name, color] of [
  ['mark.svg', '#141619'],
  ['mark-dark.svg', '#F2F3F5'],
]) {
  writeFileSync(src(out + name), glyph.replace('currentColor', color));
}
function roomMark(_, size) {
  return glyph.replace(
    'width="100" height="100"',
    'class="roomMark" aria-hidden="true" focusable="false" width="' + size + '" height="' + size + '"',
  );
}
const baseCSS =
  read('../plugin/panel/style.css').replaceAll('.top img', '.top .roomMark') +
  '\n.roomMark { display: block; flex: none; color: var(--ink); }\n' +
  read('./layout.css');
const vars = baseCSS.match(/@media \(prefers-color-scheme: dark\)\s*\{\s*:root\s*\{([^}]+)\}\s*\}/);
if (!vars) throw Error('missing dark palette');
const css = baseCSS.replace(
  vars[0],
  '@media (prefers-color-scheme: dark){:root:not([data-theme=light]){' +
    vars[1] +
    '}}:root[data-theme=dark]{' +
    vars[1] +
    '}',
);
const js =
  read('./layout.mjs') +
  '\n' +
  read('./client.js').replace('__ROOM_VERSION__', manifest.version) +
  '\n' +
  read('../plugin/panel/app.js');
if (/<\/script/i.test(js)) throw Error('unsafe inline script');
const html = read('../plugin/panel/index.html')
  .replace(/\s*<link rel="icon" href="\/mark.svg"\s*\/>/, '')
  .replace('协作群 · 网页版</title>', '协作群</title>')
  .replace(/<img src="\/mark\.svg" width="(\d+)" height="\1" alt=""\s*\/>/g, roomMark)
  .replace(/<link href="\/style.css" rel="stylesheet"\s*\/>/, () => '<style>' + css + '</style>')
  .replace(
    /<script type="module" src="\/app.js"><\/script>/,
    () => '<script type="module">' + js + '</script>',
  );
if ((html.match(/class="roomMark"/g) || []).length !== 2) throw Error('missing native room mark');
if (/(src|href)="\//.test(html) || !html.includes('window.roomDesktop ='))
  throw Error('unresolved app dependency');
writeFileSync(src(out + 'room.html'), html);
