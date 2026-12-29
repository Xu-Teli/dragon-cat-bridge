import { str, check, get, put, event, now, utc } from './store.mjs';

const families = {
  neon: { base: 'gemini-4-neon', init: 'high', extra: true },
  hydrogen: { base: 'gemini-4-hydrogen', init: 'medium', extra: true },
  helium: { base: 'gemini-helium', init: 'high', extra: true },
  carbon: { base: 'gemini-4-carbon', init: 'medium', extra: false },
};
const tiers = new Set(['flash', 'flash_lite', 'pro']);
export const cleanModel = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/-tiered-(low|medium|high|xhigh|max)$/, '-$1');
const effortOf = (s) => cleanModel(s).match(/-(low|medium|high|xhigh|max)$/)?.[1] || null;
export function chooseModel(model, effort) {
  const raw = str(model ?? 'flash', 'model', 96);
  check(/^[a-zA-Z0-9][a-zA-Z0-9._/:-]*$/.test(raw), 'Invalid model');
  const lower = raw.toLowerCase(),
    level = effort === 'extra' ? 'xhigh' : effort;
  if (tiers.has(lower)) {
    check(!level, 'For effort, choose a model family such as neon or hydrogen instead of a tier');
    return lower;
  }
  const fam = Object.entries(families).find(([key, x]) => key === lower || x.base === lower)?.[1];
  if (fam) {
    const target = level || fam.init;
    check(
      ['low', 'medium', 'high'].includes(target) || (target === 'xhigh' && fam.extra),
      'Unsupported effort for this family',
    );
    return fam.base + '-' + target;
  }
  if (level) {
    const suf = effortOf(raw);
    check(suf && suf === level, 'Pass a supported family plus effort, or use the complete model ID alone.');
  }
  return raw;
}
export function describeModel(requested, value) {
  const actual = value?.id || null;
  const pinned = !tiers.has(requested);
  const match = !actual
    ? 'pending'
    : !pinned
      ? 'tier_resolved'
      : cleanModel(requested) === cleanModel(actual)
        ? 'matched'
        : 'different';
  return {
    requested,
    requested_effort: effortOf(requested),
    actual,
    actual_effort: effortOf(actual),
    match,
    observed_at: utc(value?.at),
    step: value?.step ?? null,
    warning:
      match === 'different'
        ? 'Recorded response model differs from requested ID. Check account availability or routing before continuing.'
        : null,
  };
}
export function modelStatus(db, p) {
  return describeModel(p.model, get(db, 'model:' + p.id));
}
export function recordModel(db, p, row, { historic = false } = {}) {
  if (
    row?.source !== 'MODEL' ||
    row?.type !== 'PLANNER_RESPONSE' ||
    row?.status !== 'DONE' ||
    typeof row.model !== 'string' ||
    !/^[a-z0-9][a-z\d\/._:@-]{0,160}$/i.test(row.model)
  )
    return;
  const prev = get(db, 'model:' + p.id);
  const value = { id: row.model, step: row.step_index, at: Date.parse(row.created_at) || now() };
  if (prev && (prev.at > value.at || (prev.at === value.at && prev.step >= value.step))) return;
  put(db, 'model:' + p.id, value);
  const result = describeModel(p.model, value);
  if (!historic && result.match === 'different' && prev?.id !== value.id)
    event(
      db,
      p.id,
      'bridge',
      'model_mismatch',
      'Requested ' + p.model + '; observed ' + value.id + '. Verify routing.',
    );
}
export const catalog = () =>
  Object.fromEntries(
    Object.entries(families).map(([name, x]) => [
      name,
      {
        base: x.base,
        default_effort: x.init,
        levels: x.extra ? ['low', 'medium', 'high', 'xhigh'] : ['low', 'medium', 'high'],
      },
    ]),
  );
