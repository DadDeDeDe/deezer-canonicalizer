import { getAllSettings, setSetting } from './db.mjs';

export const DEFAULT_RULES = {
  auto_swap_singles: true,
  edition_policy: 'ask', // 'ask' | 'prefer_original' | 'keep_remasters'
  soundtracks: 'ask', // 'ask' | 'prefer_studio' | 'keep_soundtrack'
};

const VALID_EDITION_POLICIES = new Set(['ask', 'prefer_original', 'keep_remasters']);
const VALID_SOUNDTRACK_POLICIES = new Set(['ask', 'prefer_studio', 'keep_soundtrack']);

export function normalizeRules(raw = {}) {
  const autoSwapSingles =
    raw.auto_swap_singles === undefined
      ? DEFAULT_RULES.auto_swap_singles
      : raw.auto_swap_singles === true ||
        raw.auto_swap_singles === 'true' ||
        raw.auto_swap_singles === '1' ||
        raw.auto_swap_singles === 1;

  const editionPolicy = VALID_EDITION_POLICIES.has(raw.edition_policy)
    ? raw.edition_policy
    : DEFAULT_RULES.edition_policy;

  const soundtracks = VALID_SOUNDTRACK_POLICIES.has(raw.soundtracks)
    ? raw.soundtracks
    : DEFAULT_RULES.soundtracks;

  return {
    auto_swap_singles: autoSwapSingles,
    edition_policy: editionPolicy,
    soundtracks,
  };
}

export function getActiveRules() {
  const s = getAllSettings();
  return normalizeRules({
    auto_swap_singles: s.rule_auto_swap_singles !== undefined ? s.rule_auto_swap_singles : DEFAULT_RULES.auto_swap_singles,
    edition_policy: s.rule_edition_policy || DEFAULT_RULES.edition_policy,
    soundtracks: s.rule_soundtracks || DEFAULT_RULES.soundtracks,
  });
}

export function saveRules(raw = {}) {
  const current = getActiveRules();
  const next = normalizeRules({
    auto_swap_singles:
      raw.auto_swap_singles !== undefined ? raw.auto_swap_singles : current.auto_swap_singles,
    edition_policy:
      raw.edition_policy !== undefined ? raw.edition_policy : current.edition_policy,
    soundtracks:
      raw.soundtracks !== undefined ? raw.soundtracks : current.soundtracks,
  });

  setSetting('rule_auto_swap_singles', next.auto_swap_singles ? 'true' : 'false');
  setSetting('rule_edition_policy', next.edition_policy);
  setSetting('rule_soundtracks', next.soundtracks);
  return next;
}

export function areDefaultRules(rules) {
  const r = normalizeRules(rules);
  return (
    r.auto_swap_singles === DEFAULT_RULES.auto_swap_singles &&
    r.edition_policy === DEFAULT_RULES.edition_policy &&
    r.soundtracks === DEFAULT_RULES.soundtracks
  );
}

/**
 * Returns an empty string for default rules so existing cached AI decisions remain warm,
 * and a compact deterministic suffix whenever any custom rule toggle is active.
 */
export function getRulesCacheSuffix(rules) {
  const r = normalizeRules(rules);
  if (areDefaultRules(r)) return '';
  return `:r=s${r.auto_swap_singles ? 1 : 0}_e${r.edition_policy}_o${r.soundtracks}`;
}
