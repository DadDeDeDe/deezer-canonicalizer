import crypto from 'node:crypto';
import { getAiCache, getAllSettings, setAiCache } from './db.mjs';
import { effectiveDate } from './matcher.mjs';
import { areDefaultRules, getActiveRules, getRulesCacheSuffix, normalizeRules } from './rules.mjs';

export const DEFAULT_MODELS = {
  gemini: 'gemini-2.5-flash',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-haiku-4-5',
};

export function getActiveAiConfig() {
  const settings = getAllSettings();
  const provider = (settings.ai_provider || process.env.AI_PROVIDER || 'none').toLowerCase();
  const apiKey =
    settings.ai_api_key ||
    (provider === 'gemini' ? process.env.GEMINI_API_KEY : '') ||
    (provider === 'openai' ? process.env.OPENAI_API_KEY : '') ||
    (provider === 'anthropic' ? process.env.ANTHROPIC_API_KEY : '') ||
    '';
  const model = settings.ai_model || DEFAULT_MODELS[provider] || '';

  return {
    enabled: provider !== 'none' && Boolean(apiKey.trim()),
    provider,
    model,
    apiKey: apiKey.trim(),
  };
}

const SYSTEM_PROMPT = `You are a music discography expert helping clean up a user's Deezer playlists.
For each track in the JSON array, examine the current Deezer release and the available Deezer candidate releases (plus MusicBrainz discography context when present).

User rules (FOLLOW STRICTLY):
1. Goal: Restore songs linked to compilations ("Greatest Hits", "Best Of", Various Artists, magazine/label compilations like "Kerrang! Anthems" or "Punk-O-Rama", streaming-era themed compilations like "Artist for the Oregon Trail Generation", or career anthologies like Bob Marley's "Legend" or CCR's "Chronicle") OR pre-release singles back to their CANONICAL ORIGINAL STUDIO ALBUM available in the candidate list.
2. NEVER pick a streaming compilation, themed playlist-album, or "Best Of" as a canonical studio album.
3. NEVER pick a candidate that changes the actual recording version (e.g., do NOT swap a Studio track to Live/Acoustic/Remix/Karaoke, and preserve deliberate re-recordings like "Taylor's Version").
4. Playability rule: Each candidate has a "playable" boolean (true = live playable track in user's region, false = stale/delisted/region-locked catalog ID that may be greyed out in Deezer).
   - NEVER swap a playable track to an unplayable (playable: false) candidate.
   - If the current track is playable: false and a playable: true version exists on the EXACT SAME studio album edition, pick the playable candidate as "auto_swap".
   - If the current track is playable: false and the ONLY playable studio replacement is a Remaster, Deluxe, or different edition, pick the playable candidate as "needs_review" so the user can approve the cover/edition change.
5. Bucket rules:
   - "already_canonical": Use this when:
     (a) The current track is playable AND already on its original standard studio album (or original non-album single with no studio album in candidates), OR
     (b) The current track is playable AND ALREADY on the best available studio release on Deezer (even if it is a Remaster or Deluxe edition, when NO cleaner non-remaster/non-deluxe original studio album exists in the candidate list — e.g., if the only other candidates are compilations or duplicate remasters, choose the current track and mark "already_canonical"!).
   - "auto_swap": Use this when:
     (a) The current track is unmistakably on a compilation/Greatest Hits/anthology/themed collection AND a playable standard original studio album is in the candidate list with high confidence, OR
     (b) The current track is on a pre-release Single/EP AND a playable standard full studio album it belongs to is in the candidate list with high confidence, OR
     (c) The current track is playable: false AND a playable: true version exists on the exact same studio album edition.
   - "needs_review": Use this ONLY when a real user preference choice exists between two distinct valid studio/soundtrack releases in the candidate list, OR when repairing a playable: false track requires switching to a Remaster/Deluxe/different edition:
     (a) Currently on a compilation, and the ONLY available playable studio album in candidates is a Remaster or Deluxe/Anniversary edition (user prefers to approve remaster/deluxe cover art manually).
     (b) Currently on a Remaster or Deluxe edition, AND a distinct playable non-remaster/standard edition of the same album ALSO exists in candidates.
     (c) Movie/TV Soundtrack vs. studio album ambiguity.
     (d) Song appears on two different studio albums (e.g., an earlier recording vs. a later album re-recording like Green Day's "Welcome to Paradise" on "Kerplunk!" vs "Dookie").
     (e) Genuine low confidence or ambiguity.
   - "no_match_found": Current track is on a compilation (or is unplayable/delisted), and NO playable original studio release (not even a remaster/deluxe of it) exists in the candidate list.
6. You MUST set chosen_candidate_index to an integer index from that track's candidates array (never invent an album not in candidates). If bucket is "already_canonical" or "no_match_found", chosen_candidate_index MUST be the index where is_current is true.

Respond ONLY with valid JSON matching this exact structure:
{
  "decisions": [
    {
      "position": 1,
      "chosen_candidate_index": 0,
      "bucket": "auto_swap",
      "confidence": "high",
      "reason": "One clear concise sentence explaining the choice."
    }
  ]
}`;

function buildSystemPrompt(rawRules) {
  const rules = normalizeRules(rawRules);
  if (areDefaultRules(rules)) return SYSTEM_PROMPT;

  const overrides = [];
  if (!rules.auto_swap_singles) {
    overrides.push(
      '- Pre-release Singles override: Do NOT "auto_swap" tracks currently on a Single/EP to a studio album; route them to "needs_review" so the user can choose whether to keep the single cover art.'
    );
  }
  if (rules.edition_policy === 'prefer_original') {
    overrides.push(
      '- Remaster/Deluxe override (Strict Original): If the current track is on a Remaster or Deluxe edition AND a playable non-remaster standard original edition of the SAME studio album exists in candidates, pick that clean original edition and mark "auto_swap".'
    );
  } else if (rules.edition_policy === 'keep_remasters') {
    overrides.push(
      '- Remaster/Deluxe override (Allow Remasters/Deluxe): Treat playable Remaster or Deluxe editions of a studio album as "already_canonical" (do not flag them for switching to a non-remaster edition). Also, when moving a track off a compilation or single, you MAY "auto_swap" to a playable Remaster/Deluxe studio album if no plain standard edition exists.'
    );
  }
  if (rules.soundtracks === 'prefer_studio') {
    overrides.push(
      '- Soundtrack override (Prefer Studio Album): If the current track is on a Movie/TV Soundtrack AND a playable original studio album by the artist exists in candidates, pick the studio album and mark "auto_swap".'
    );
  } else if (rules.soundtracks === 'keep_soundtrack') {
    overrides.push(
      '- Soundtrack override (Keep Soundtracks): Treat playable Movie/TV Soundtrack releases as "already_canonical" (keep the current soundtrack track).'
    );
  }

  return `${SYSTEM_PROMPT}\n\nACTIVE USER SETTINGS OVERRIDES (these take precedence over conflicting clauses above):\n${overrides.join('\n')}`;
}

export function buildAiCacheKey(item, provider, model, rules = getActiveRules()) {
  const currentUnplayable = item.current.readable === false;
  const sig = {
    artist: item.artistName,
    title: item.trackTitle,
    currentId: item.current.trackId,
    ...(currentUnplayable ? { currentPlayable: false } : {}),
    candidates: item.candidates.slice(0, 8).map((c) => `${c.trackId}:${c.album.id}:${c.album.title}`),
  };
  const hash = crypto.createHash('sha1').update(JSON.stringify(sig)).digest('hex');
  return `ai:v2:${provider}:${model}:${hash}${getRulesCacheSuffix(rules)}`;
}

export function lookupCachedAiDecision(item, rules = getActiveRules()) {
  const cfg = getActiveAiConfig();
  if (!cfg.enabled) return null;
  const cacheKey = buildAiCacheKey(item, cfg.provider, cfg.model, rules);
  const cached = getAiCache(cacheKey);
  if (!cached) return null;
  const idx = cached.chosen_candidate_index;
  if (!Number.isInteger(idx) || !item.candidates[idx]) return null;
  return {
    recommended: item.candidates[idx],
    bucket: cached.bucket,
    confidence: cached.confidence,
    reason: cached.reason,
    resolverSource: `ai:${cfg.provider} (cached)`,
  };
}

function buildCompactItem(item) {
  return {
    position: item.position,
    artist: item.artistName,
    track: item.trackTitle,
    duration_sec: item.current.duration,
    current_album: item.current.album.title,
    current_playable: item.current.readable !== false,
    current_deezer_date: item.current.album.releaseDate,
    current_record_type: item.current.album.recordType,
    heuristic_guess: {
      bucket: item.bucket,
      recommended_album: item.recommended.album.title,
      reason: item.reason,
    },
    candidates: item.candidates.slice(0, 8).map((c, idx) => ({
      index: idx,
      is_current: c.isCurrent,
      playable: c.readable !== false,
      album_title: c.album.title,
      track_title: c.trackTitle,
      deezer_type: c.album.recordType,
      deezer_date: c.album.releaseDate,
      nb_tracks: c.album.nbTracks,
      mb_type: c.mb ? [c.mb.primaryType, ...(c.mb.secondaryTypes || [])].filter(Boolean).join('/') : null,
      mb_first_release: c.mb?.firstReleaseDate || null,
      effective_date: effectiveDate(c),
      duration_diff_sec: c.durationDiff,
      variant_mismatch: c.variantMismatch,
      flags: Object.entries(c.flags || {})
        .filter(([, v]) => v)
        .map(([k]) => k),
    })),
  };
}

function extractJsonObject(text) {
  const cleaned = String(text || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('AI response did not contain JSON.');
  return JSON.parse(cleaned.slice(start, end + 1));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function callGemini(apiKey, model, payloadText, systemPrompt) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: payloadText }] }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
        },
      }),
    });
    if ((res.status === 429 || res.status === 503) && attempt < 3) {
      await sleep(attempt * 4500);
      continue;
    }
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Gemini API ${res.status}: ${errText.slice(0, 300)}`);
    }
    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    return extractJsonObject(text);
  }
  throw new Error('Gemini API rate-limited after retries');
}

async function callOpenAI(apiKey, model, payloadText, systemPrompt) {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.1,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: payloadText },
      ],
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`OpenAI API ${res.status}: ${errText.slice(0, 300)}`);
  }
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content || '';
  return extractJsonObject(text);
}

async function callAnthropic(apiKey, model, payloadText, systemPrompt) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: 2048,
      temperature: 0.1,
      system: systemPrompt,
      messages: [{ role: 'user', content: payloadText }],
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Anthropic API ${res.status}: ${errText.slice(0, 300)}`);
  }
  const data = await res.json();
  const text = data?.content?.[0]?.text || '';
  return extractJsonObject(text);
}

const VALID_BUCKETS = new Set(['already_canonical', 'auto_swap', 'needs_review', 'no_match_found']);
const VALID_CONF = new Set(['high', 'medium', 'low']);

/**
 * Resolve a batch of tracks using the configured AI provider (with SQLite cache).
 * Returns a Map<position, { recommended, bucket, confidence, reason, resolverSource }>
 */
export async function resolveBatchWithAi(items, rawRules = null) {
  const cfg = getActiveAiConfig();
  const rules = rawRules ? normalizeRules(rawRules) : getActiveRules();
  const resolved = new Map();
  if (!cfg.enabled || !items.length) return resolved;

  const uncached = [];
  for (const item of items) {
    const cacheKey = buildAiCacheKey(item, cfg.provider, cfg.model, rules);
    const cached = getAiCache(cacheKey);
    if (cached) {
      const idx = cached.chosen_candidate_index;
      if (Number.isInteger(idx) && item.candidates[idx]) {
        resolved.set(item.position, {
          recommended: item.candidates[idx],
          bucket: cached.bucket,
          confidence: cached.confidence,
          reason: cached.reason,
          resolverSource: `ai:${cfg.provider} (cached)`,
        });
        continue;
      }
    }
    uncached.push({ item, cacheKey });
  }

  if (uncached.length === 0) return resolved;

  const systemPrompt = buildSystemPrompt(rules);
  const payloadText = JSON.stringify(
    { tracks: uncached.map(({ item }) => buildCompactItem(item)) },
    null,
    2
  );

  let parsed;
  if (cfg.provider === 'gemini') {
    parsed = await callGemini(cfg.apiKey, cfg.model, payloadText, systemPrompt);
  } else if (cfg.provider === 'openai') {
    parsed = await callOpenAI(cfg.apiKey, cfg.model, payloadText, systemPrompt);
  } else if (cfg.provider === 'anthropic') {
    parsed = await callAnthropic(cfg.apiKey, cfg.model, payloadText, systemPrompt);
  } else {
    return resolved;
  }

  const byPos = new Map(uncached.map((u) => [u.item.position, u]));
  for (const dec of parsed?.decisions || []) {
    const entry = byPos.get(Number(dec.position));
    if (!entry) continue;

    const { item, cacheKey } = entry;
    const idx = Number(dec.chosen_candidate_index);
    const chosen = Number.isInteger(idx) && item.candidates[idx] ? item.candidates[idx] : null;
    const bucket = VALID_BUCKETS.has(dec.bucket) ? dec.bucket : item.bucket;
    const confidence = VALID_CONF.has(dec.confidence) ? dec.confidence : 'medium';
    const reason = typeof dec.reason === 'string' && dec.reason.trim() ? dec.reason.trim() : item.reason;

    if (!chosen) continue;
    // Hard safety guardrail: never let AI downgrade a playable track into a stale/unplayable ID
    if (item.current.readable !== false && chosen.readable === false && !chosen.isCurrent) {
      continue;
    }

    setAiCache(cacheKey, cfg.provider, cfg.model, {
      chosen_candidate_index: idx,
      bucket,
      confidence,
      reason,
    });

    resolved.set(item.position, {
      recommended: chosen,
      bucket,
      confidence,
      reason,
      resolverSource: `ai:${cfg.provider}`,
    });
  }

  return resolved;
}
