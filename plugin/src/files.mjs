import { resolve, join, relative, basename, isAbsolute, extname, sep } from 'node:path';
import {
  existsSync,
  realpathSync,
  readFileSync,
  writeFileSync,
  lstatSync,
  mkdirSync,
  openSync,
  fstatSync,
  closeSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { DATA, check, key, run, one, safeDir, num, now, str } from './store.mjs';

const MAX = 12 * 1024 * 1024,
  TOTAL = 24 * 1024 * 1024;
const TEXT = new Set([
  '.txt',
  '.md',
  '.csv',
  '.json',
  '.jsonl',
  '.html',
  '.xml',
  '.svg',
  '.ini',
  '.log',
  '.tsv',
  '.css',
  '.js',
  '.ts',
  '.py',
  '.yaml',
  '.yml',
  '.tex',
  '.toml',
  '.srt',
  '.c',
  '.h',
  '.cpp',
  '.rs',
  '.sql',
  '.jsx',
  '.tsx',
  '.mjs',
  '.java',
  '.go',
  '.vue',
  '.r',
]);
const IMAGE = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};
export const hash = (b) => createHash('sha256').update(b).digest('hex');
const within = (root, p) => {
  const d = relative(root, p);
  return d !== '' && !isAbsolute(d) && d !== '..' && !d.startsWith('..' + sep);
};
export function filename(name) {
  const n = str(name, 'file name', 118);
  check(
    !/[\/\\<>:"|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(n) &&
      !/^[. ]|[. ]$/.test(n) &&
      !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(n),
    'Unsafe file name',
  );
  check(
    !/^(id_rsa|id_dsa|id_ed25519|id_ecdsa|auth\.json|credentials(\..*)?|secrets?(\..*)?)$|\.(pem|p12|pfx|key|kdbx)$/i.test(
      n,
    ),
    'Sensitive files cannot be sent',
  );
  return n;
}
function source(root, rel) {
  check(isAbsolute(root) && !/^\\\\/.test(root), 'Use a local absolute workspace');
  const base = realpathSync(root);
  check(lstatSync(base).isDirectory(), 'Invalid workspace');
  check(
    !isAbsolute(rel) &&
      !rel.includes(':') &&
      !rel.split(/[\\/]/).some((p) => !p || p === '..' || p === '.' || p.startsWith('.')),
    'Use a visible relative file path under the workspace',
  );
  const p = resolve(base, rel);
  check(within(base, p) && !lstatSync(p).isSymbolicLink(), 'Source escapes workspace or is a link');
  const actual = realpathSync(p);
  check(within(base, actual), 'Source escapes workspace');
  const fd = openSync(actual, 'r');
  try {
    const s = fstatSync(fd);
    check(s.isFile() && s.nlink === 1 && s.size <= MAX, 'Single regular file required, maximum 12 MiB');
    return { name: filename(basename(actual)), bytes: readFileSync(fd) };
  } finally {
    closeSync(fd);
  }
}
export function dropFolder(id) {
  check(/^dc_[a-f0-9]{32}$/.test(id), 'Invalid link');
  return safeDir(join(safeDir(join(DATA, 'outbox')), id));
}
export function prepare(inputs = [], who, workspace, linkId) {
  check(Array.isArray(inputs) && inputs.length <= 8, 'Up to 8 files');
  let size = 0;
  return inputs.map((f) => {
    check(f && typeof f === 'object' && !Array.isArray(f), 'Invalid attachment');
    let b, n;
    const modes = ['path', 'text', 'base64', 'outbox'].filter((k) => Object.hasOwn(f, k));
    check(modes.length === 1, 'Each file needs exactly one content source');
    if (modes[0] === 'path' || modes[0] === 'outbox') {
      const out = modes[0] === 'outbox';
      check(out ? who === 'antigravity' : who === 'codex', 'Unsupported path source');
      const x = source(
        out ? dropFolder(linkId) : str(workspace, 'workspace', 1500),
        out ? filename(f.outbox) : str(f.path, 'file path', 1400),
      );
      n = x.name;
      b = x.bytes;
    } else {
      n = filename(f.name);
      if (modes[0] === 'text') {
        check(typeof f.text === 'string', 'text must be a string');
        b = Buffer.from(f.text, 'utf8');
      } else {
        check(
          typeof f.base64 === 'string' &&
            f.base64.length <= (MAX * 4) / 3 &&
            /^[A-Za-z\d+/]*={0,2}$/.test(f.base64),
          'Invalid base64',
        );
        b = Buffer.from(f.base64, 'base64');
        check(b.toString('base64') === f.base64, 'Use canonical base64');
      }
    }
    size += b.length;
    check(
      b.length <= MAX && size <= TOTAL,
      'Attachments limited to 12 MiB per file and 24 MiB per message',
    );
    const ext = extname(n).toLowerCase();
    const mime =
      IMAGE[ext] ||
      (TEXT.has(ext) ? 'text/plain' : ext === '.pdf' ? 'application/pdf' : 'application/octet-stream');
    return { id: 'f_' + key(12), name: n, size: b.length, sha256: hash(b), mime, bytes: b };
  });
}
function folder(id) {
  check(/^f_[a-f0-9]{24}$/.test(id), 'Invalid file ID');
  return join(safeDir(join(DATA, 'attachments')), id);
}
export function storeFiles(db, id, who, files) {
  return files.map(({ bytes, ...f }) => {
    const dir = folder(f.id);
    mkdirSync(dir, { mode: 0o700 });
    writeFileSync(join(dir, f.name), bytes, { flag: 'wx', mode: 0o600 });
    run(
      db,
      'INSERT INTO files(id,link,who,name,size,sha256,mime,created) VALUES(?,?,?,?,?,?,?,?)',
      f.id,
      id,
      who,
      f.name,
      f.size,
      f.sha256,
      f.mime,
      now(),
    );
    return f;
  });
}
export function loadFile(db, id, fileId, opts = {}) {
  const row = one(
    db,
    'SELECT id,who,name,size,sha256,mime FROM files WHERE link=? AND id=?',
    id,
    str(fileId, 'file_id', 40),
  );
  check(row, 'No such file in this conversation');
  const dir = folder(row.id),
    p = join(dir, filename(row.name));
  check(
    existsSync(p) &&
      !lstatSync(dir).isSymbolicLink() &&
      !lstatSync(p).isSymbolicLink() &&
      lstatSync(p).isFile() &&
      lstatSync(p).size === row.size,
    'Attachment is missing or changed',
  );
  const b = readFileSync(p);
  check(hash(b) === row.sha256, 'Attachment digest mismatch');
  const d = { ...row, local_path: p, verified: true };
  if (opts.raw === true) return { data: d, bytes: b };
  if (row.mime === 'text/plain' && !opts.binary) {
    const s = b.toString('utf8'),
      start = num(opts.offset, 0, s.length, 0),
      end = Math.min(s.length, start + num(opts.limit, 1, 120000, 48000));
    return { data: { ...d, text: s.slice(start, end), next_offset: end < s.length ? end : null } };
  }
  if (row.mime.startsWith('image/') && !opts.binary && b.length <= 4 * 1024 * 1024) {
    return { data: d, media: [{ type: 'image', mimeType: row.mime, data: b.toString('base64') }] };
  }
  const start = num(opts.offset, 0, b.length, 0),
    end = Math.min(b.length, start + num(opts.limit, 1, 120000, 48000));
  return {
    data: {
      ...d,
      base64: b.subarray(start, end).toString('base64'),
      next_offset: end < b.length ? end : null,
    },
  };
}
