// Local presentation only. No database rows, agent files, or generic file serving.
import { closeSync, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, DATA } from './store.mjs';

export function portrait(who) {
  check(who === 'codex' || who === 'antigravity', '未知成员');
  try {
    const folder = join(DATA, 'portraits');
    const dir = lstatSync(folder);
    if (!dir.isDirectory() || dir.isSymbolicLink()) return null;
    const file = join(folder, who + '.jpg');
    if (!lstatSync(file).isFile()) return null;
    const fd = openSync(file, 'r');
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 2 * 1024 * 1024) return null;
      const bytes = readFileSync(fd);
      return bytes.length === stat.size &&
        bytes[0] === 255 &&
        bytes[1] === 216 &&
        bytes[2] === 255 &&
        bytes.at(-2) === 255 &&
        bytes.at(-1) === 217
        ? bytes
        : null;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}
