#!/usr/bin/env node
/**
 * Phase 0 Feasibility Spike — Deezer Canonical Playlist Cleaner
 *
 * Usage:
 *   node scripts/phase0-spike.mjs <deezer-playlist-url-or-id> [--limit 25]
 *
 * Outputs in ./output/<playlistId>/:
 *   - backup_original.json   : Full snapshot of original playlist tracks
 *   - dossiers.json          : Structured track + candidate album dossiers for AI review
 *   - report.md              : Human-readable before/after classification report
 *   - soundiiz_urls.txt      : Exact Deezer track URLs (one per line) for Soundiiz import test
 *   - playlist_enriched.csv  : Title,Artist,Album,ISRC,DeezerURL for CSV import test
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const OUTPUT_ROOT = path.join(ROOT_DIR, 'output');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(OUTPUT_ROOT, { recursive: true });

const USER_AGENT = 'DeezerCanonicalizer/0.1.0 (personal-tool; https://github.com/DadDeDeDe/deezer-canonicalizer)';

// ---------------------------------------------------------------------------
// SQLite Cache (Node 24 built-in node:sqlite)
// ---------------------------------------------------------------------------
const db = new DatabaseSync(path.join(DATA_DIR, 'cache.db'));
db.exec(`
  CREATE TABLE IF NOT EXISTS http_cache (
    cache_key TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    payload TEXT NOT NULL,
    fetched_at INTEGER NOT NULL
  );
`);

const stmtGetCache = db.prepare('SELECT payload FROM http_cache WHERE cache_key = ?');
const stmtSetCache = db.prepare(
  'INSERT OR REPLACE INTO http_cache (cache_key, source, payload, fetched_at) VALUES (?, ?, ?, ?)'
);

function getCached(key) {
  const row = stmtGetCache.get(key);
  if (!row) return null;
  try {
    return JSON.parse(row.payload);
  } catch {
    return null;
  }
}

function setCached(key, source, value) {
  stmtSetCache.run(key, source, JSON.stringify(value), Date.now());
}

// ---------------------------------------------------------------------------
// Polite Rate Limiters & HTTP Fetchers
// ---------------------------------------------------------------------------
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let lastDeezerCall = 0;
let lastMbCall = 0;

async function fetchJsonWithRetry(url, { source, minGapMs, headers = {}, retries = 3 }) {
  const cached = getCached(url);
  if (cached !== null) return cached;

  for (let attempt = 1; attempt <= retries; attempt++) {
    const now = Date.now();
    const last = source === 'musicbrainz' ? lastMbCall : lastDeezerCall;
    const waitMs = Math.max(0, minGapMs - (now - last));
    if (waitMs > 0) await sleep(waitMs);

    if (source === 'musicbrainz') lastMbCall = Date.now();
    else lastDeezerCall = Date.now();

    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
          ...headers,
        },
      });

      if (res.status === 429 || res.status === 503) {
        const backoff = attempt * 1500;
        console.warn(`  [${source}] HTTP ${res.status} on attempt ${attempt}, backing off ${backoff}ms...`);
        await sleep(backoff);
        continue;
      }

      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText} for ${url}`);
      }

      const data = await res.json();

      // Deezer returns HTTP 200 with { error: { code: 4, message: "Quota limit exceeded" } }
      if (source === 'deezer' && data?.error?.code === 4) {
        const backoff = attempt * 1500;
        console.warn(`  [deezer] Quota limit hit on attempt ${attempt}, backing off ${backoff}ms...`);
        await sleep(backoff);
        continue;
      }

      // Only cache non-error responses
      if (!(source === 'deezer' && data?.error)) {
        setCached(url, source, data);
      }
      return data;
    } catch (err) {
      if (attempt === retries) throw err;
      await sleep(attempt * 1000);
    }
  }
  throw new Error(`Failed after ${retries} attempts: ${url}`);
}

async function deezerGet(endpointPath) {
  const url = endpointPath.startsWith('http')
    ? endpointPath
    : `https://api.deezer.com${endpointPath}`;
  return fetchJsonWithRetry(url, { source: 'deezer', minGapMs: 140 });
}

async function musicBrainzGet(endpointPath) {
  const url = endpointPath.startsWith('http')
    ? endpointPath
    : `https://musicbrainz.org/ws/2${endpointPath}`;
  return fetchJsonWithRetry(url, { source: 'musicbrainz', minGapMs: 1150 });
}

// ---------------------------------------------------------------------------
// Playlist URL / ID Parsing (including mobile share redirect links)
// ---------------------------------------------------------------------------
async function resolvePlaylistId(input) {
  const trimmed = input.trim();
  if (/^\d+$/.test(trimmed)) return trimmed;

  const directMatch = trimmed.match(/playlist\/(\d+)/i);
  if (directMatch) return directMatch[1];

  // Handle short share links like https://dzr.page.link/... or https://link.deezer.com/s/...
  if (/^https?:\/\//i.test(trimmed)) {
    const res = await fetch(trimmed, {
      redirect: 'follow',
      headers: { 'User-Agent': USER_AGENT },
    });
    const finalUrl = res.url || '';
    const redirectMatch = finalUrl.match(/playlist\/(\d+)/i);
    if (redirectMatch) return redirectMatch[1];
    throw new Error(`Could not extract Deezer playlist ID from redirected URL: ${finalUrl}`);
  }

  throw new Error(`Unrecognized Deezer playlist URL or ID: "${input}"`);
}

// ---------------------------------------------------------------------------
// Text Normalization & Heuristic Classification Helpers
// ---------------------------------------------------------------------------
const VARIANT_PATTERNS = [
  { tag: 'live', re: /\b(live|in concert|unplugged|mtv unplugged|bbc session|peel session)\b/i },
  { tag: 'acoustic', re: /\b(acoustic|stripped)\b/i },
  { tag: 'remix', re: /\b(remix|mix|dub|club mix|extended mix|mashup|edit)\b/i },
  { tag: 'demo', re: /\b(demo|rough mix|outtake|alternate take|early version)\b/i },
  { tag: 'instrumental', re: /\b(instrumental|karaoke)\b/i },
  { tag: 'taylors_version', re: /taylor['’]?s version/i },
  { tag: 'rerecorded', re: /\b(re-?recorded|re-?recording|\d{4}\s+version)\b/i },
  { tag: 'radio_edit', re: /\b(radio edit|single version|single edit|7"? edit)\b/i },
  { tag: 'orchestral', re: /\b(orchestral|symphonic|piano version)\b/i },
  { tag: 'sped_slowed', re: /\b(sped up|slowed|nightcore|reverb)\b/i },
];

const COMPILATION_TITLE_PATTERNS = [
  /\bgreatest hits\b/i,
  /\bbest of\b/i,
  /\bvery best\b/i,
  /\banthology\b/i,
  /\bessential\b/i,
  /\bultimate collection\b/i,
  /\bcollection\b/i,
  /\bdefinitive\b/i,
  /\bsingles\s*(collection|19\d\d|20\d\d|\d\d)?\b/i,
  /\bhits\s*(of|vol|volume|\d{4})?\b/i,
  /\bnow that['’]?s what i call\b/i,
  /\bplatinum\b/i,
  /\bgold\b/i,
  /\bicon\b/i,
  /\bretrospective\b/i,
  /\bcomplete studio recordings\b/i,
  /\b(19|20)\d{2}\s*[-–—]\s*(19|20)\d{2}\b/i,
  /\bclassic(s)?\b/i,
  /\b100%\b/i,
  /\btop \d+\b/i,
  /\bplaylist:\s*the very best\b/i,
];

const REMASTER_PATTERNS = [
  /\bremaster(ed)?\b/i,
  /\banniversary\b/i,
  /\breissue\b/i,
  /\blegacy edition\b/i,
  /\bexpanded( edition)?\b/i,
  /\b\d{4}\s+mix\b/i,
];

const DELUXE_PATTERNS = [
  /\bdeluxe\b/i,
  /\bsuper deluxe\b/i,
  /\bspecial edition\b/i,
  /\bcollector['’]?s edition\b/i,
  /\bbonus track/i,
  /\bcomplete edition\b/i,
  /\bextended edition\b/i,
];

const SOUNDTRACK_PATTERNS = [
  /\bsoundtrack\b/i,
  /\bmotion picture\b/i,
  /\boriginal score\b/i,
  /\bmusic from the (film|movie|series|motion picture)\b/i,
  /\bost\b/i,
];

const LIVE_ALBUM_PATTERNS = [
  /\blive\b/i,
  /\bin concert\b/i,
  /\bunplugged\b/i,
  /\bat (budokan|wembley|madison square|red rocks|the fillmore|carnegie)/i,
];

function stripEditionNoise(str) {
  if (!str) return '';
  return str
    .replace(/\s*[\(\[].*?[\)\]]\s*/g, ' ')
    .replace(/\s*[-–—]\s*(remaster(ed)?|mono|stereo|single version|radio edit|album version|explicit|clean|\d{4}\s+remaster.*).*$/i, '')
    .replace(/['’`]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function normalizeName(str) {
  if (!str) return '';
  return str
    .replace(/['’`]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function detectVariants(title) {
  const tags = [];
  for (const { tag, re } of VARIANT_PATTERNS) {
    if (re.test(title || '')) tags.push(tag);
  }
  return tags;
}

function classifyAlbumFlags(album, trackTitle, mbReleaseGroup) {
  const title = album?.title || '';
  const artistName = album?.artist?.name || '';
  const recordType = (album?.record_type || '').toLowerCase();
  const mbPrimary = (mbReleaseGroup?.['primary-type'] || '').toLowerCase();
  const mbSecondary = (mbReleaseGroup?.['secondary-types'] || []).map((s) => s.toLowerCase());

  const isVariousArtists = /^various artists?$/i.test(artistName.trim());
  const isCompilation =
    recordType === 'compile' ||
    isVariousArtists ||
    mbSecondary.includes('compilation') ||
    COMPILATION_TITLE_PATTERNS.some((re) => re.test(title));

  const isSoundtrack =
    mbSecondary.includes('soundtrack') ||
    SOUNDTRACK_PATTERNS.some((re) => re.test(title));

  const isLiveAlbum =
    mbSecondary.includes('live') ||
    LIVE_ALBUM_PATTERNS.some((re) => re.test(title));

  const isRemaster =
    REMASTER_PATTERNS.some((re) => re.test(title)) ||
    REMASTER_PATTERNS.some((re) => re.test(trackTitle || ''));

  const isDeluxe = DELUXE_PATTERNS.some((re) => re.test(title));

  const isSingleOrEp =
    recordType === 'single' ||
    recordType === 'ep' ||
    mbPrimary === 'single' ||
    mbPrimary === 'ep';

  const isStudioAlbum =
    !isCompilation &&
    !isSoundtrack &&
    !isLiveAlbum &&
    !isSingleOrEp &&
    (recordType === 'album' || mbPrimary === 'album');

  return {
    isVariousArtists,
    isCompilation,
    isSoundtrack,
    isLiveAlbum,
    isRemaster,
    isDeluxe,
    isSingleOrEp,
    isStudioAlbum,
  };
}

// ---------------------------------------------------------------------------
// MusicBrainz Artist Discography Lookup (1-2 calls per unique artist, cached!)
// ---------------------------------------------------------------------------
async function getMusicBrainzArtistReleaseGroups(artistName) {
  const normArtist = normalizeName(artistName);
  if (!normArtist || normArtist === 'various artists') return { mbid: null, releaseGroups: [] };

  const cacheKey = `mb:artist_rgs:${normArtist}`;
  const cached = getCached(cacheKey);
  if (cached !== null) return cached;

  try {
    const query = encodeURIComponent(`artist:"${artistName}"`);
    const searchRes = await musicBrainzGet(`/artist?query=${query}&fmt=json&limit=5`);
    const artists = searchRes?.artists || [];

    // Pick closest name match (prefer exact normalized match)
    let best = artists.find((a) => normalizeName(a.name) === normArtist);
    if (!best && artists.length > 0 && (artists[0].score || 0) >= 90) {
      best = artists[0];
    }
    if (!best) {
      const empty = { mbid: null, releaseGroups: [] };
      setCached(cacheKey, 'musicbrainz', empty);
      return empty;
    }

    const rgs = [];
    let offset = 0;
    const pageSize = 100;
    // Fetch up to 200 release groups per artist (plenty for studio albums + compilations)
    while (offset < 200) {
      const rgRes = await musicBrainzGet(
        `/release-group?artist=${best.id}&fmt=json&limit=${pageSize}&offset=${offset}`
      );
      const batch = rgRes?.['release-groups'] || [];
      for (const rg of batch) {
        rgs.push({
          id: rg.id,
          title: rg.title,
          normTitle: stripEditionNoise(rg.title),
          'primary-type': rg['primary-type'] || null,
          'secondary-types': rg['secondary-types'] || [],
          'first-release-date': rg['first-release-date'] || '',
        });
      }
      if (batch.length < pageSize) break;
      offset += pageSize;
    }

    const result = { mbid: best.id, name: best.name, releaseGroups: rgs };
    setCached(cacheKey, 'musicbrainz', result);
    return result;
  } catch (err) {
    console.warn(`  [musicbrainz] Skipping artist "${artistName}": ${err.message}`);
    return { mbid: null, releaseGroups: [] };
  }
}

function matchMusicBrainzReleaseGroup(albumTitle, releaseGroups) {
  if (!releaseGroups?.length || !albumTitle) return null;
  const targetExact = normalizeName(albumTitle);
  const targetClean = stripEditionNoise(albumTitle);

  // 1. Exact normalized match
  let match = releaseGroups.find((rg) => normalizeName(rg.title) === targetExact);
  if (match) return match;

  // 2. Edition-stripped exact match (e.g. "Rumours (Super Deluxe)" -> "Rumours")
  if (targetClean) {
    match = releaseGroups.find((rg) => rg.normTitle === targetClean);
    if (match) return match;
  }

  return null;
}

// ---------------------------------------------------------------------------
// Deezer Data Fetching & Candidate Discovery
// ---------------------------------------------------------------------------
async function fetchPlaylistTracks(playlistId, limit) {
  const playlist = await deezerGet(`/playlist/${playlistId}`);
  if (playlist?.error) {
    throw new Error(
      `Deezer API error (${playlist.error.code}): ${playlist.error.message}. Make sure the playlist is set to Public!`
    );
  }

  const tracks = [];
  let pageData = playlist.tracks?.data || [];
  let nextUrl = playlist.tracks?.next || null;

  for (const t of pageData) {
    tracks.push(t);
    if (limit && tracks.length >= limit) break;
  }

  while (nextUrl && (!limit || tracks.length < limit)) {
    const nextPage = await deezerGet(nextUrl);
    for (const t of nextPage?.data || []) {
      tracks.push(t);
      if (limit && tracks.length >= limit) break;
    }
    nextUrl = nextPage?.next || null;
  }

  return {
    id: String(playlist.id),
    title: playlist.title,
    creator: playlist.creator?.name || 'Unknown',
    nb_tracks: playlist.nb_tracks,
    link: playlist.link,
    tracks,
  };
}

async function hydrateTrack(trackId) {
  return deezerGet(`/track/${trackId}`);
}

async function hydrateAlbum(albumId) {
  return deezerGet(`/album/${albumId}`);
}

async function findDeezerCandidates(track, fullAlbum) {
  const artistName = track.artist?.name || '';
  const baseTitle = stripEditionNoise(track.title);
  const normArtist = normalizeName(artistName);

  // Search Deezer with strict artist + base title first
  const q1 = encodeURIComponent(`artist:"${artistName}" track:"${baseTitle || track.title}"`);
  const res1 = await deezerGet(`/search?q=${q1}&limit=25`);
  let rawCandidates = res1?.data || [];

  // Fallback broader search if strict quoted query returned very few matches
  if (rawCandidates.length < 2) {
    const q2 = encodeURIComponent(`${artistName} ${baseTitle || track.title}`);
    const res2 = await deezerGet(`/search?q=${q2}&limit=25`);
    rawCandidates = [...rawCandidates, ...(res2?.data || [])];
  }

  // Always include the current track itself in the candidate pool
  rawCandidates.unshift(track);

  // Deduplicate by album ID, keeping the closest matching track per album
  const byAlbumId = new Map();
  for (const cand of rawCandidates) {
    if (!cand?.id || !cand?.album?.id) continue;

    const candArtist = normalizeName(cand.artist?.name);
    const candBaseTitle = stripEditionNoise(cand.title);

    // Filter out unrelated artists (tribute bands, covers) unless it's the original track itself
    if (cand.id !== track.id) {
      const artistMatches =
        candArtist === normArtist ||
        candArtist.includes(normArtist) ||
        normArtist.includes(candArtist);
      if (!artistMatches) continue;

      const titleMatches =
        candBaseTitle === baseTitle ||
        (baseTitle.length >= 4 && candBaseTitle.startsWith(baseTitle)) ||
        (candBaseTitle.length >= 4 && baseTitle.startsWith(candBaseTitle));
      if (!titleMatches) continue;
    }

    const albumId = String(cand.album.id);
    if (!byAlbumId.has(albumId) || cand.id === track.id) {
      byAlbumId.set(albumId, cand);
    }
  }

  // Hydrate each candidate album (cached!) — cap at 12 albums per track for Phase 0 speed
  const hydratedCandidates = [];
  const entries = Array.from(byAlbumId.values()).slice(0, 12);

  for (const cand of entries) {
    const albumDetails =
      String(cand.album.id) === String(fullAlbum?.id)
        ? fullAlbum
        : await hydrateAlbum(cand.album.id);

    hydratedCandidates.push({
      trackId: String(cand.id),
      trackTitle: cand.title,
      trackLink: cand.link || `https://www.deezer.com/track/${cand.id}`,
      duration: cand.duration,
      explicit: Boolean(cand.explicit_lyrics),
      isCurrent: String(cand.id) === String(track.id),
      album: {
        id: String(cand.album.id),
        title: albumDetails?.title || cand.album.title,
        recordType: albumDetails?.record_type || 'unknown',
        releaseDate: albumDetails?.release_date || '',
        nbTracks: albumDetails?.nb_tracks || null,
        label: albumDetails?.label || '',
        coverMedium: albumDetails?.cover_medium || cand.album.cover_medium || '',
        artistName: albumDetails?.artist?.name || cand.artist?.name || '',
      },
    });
  }

  return hydratedCandidates;
}

// ---------------------------------------------------------------------------
// Heuristic Canonical Scorer (4-Bucket Triage)
// ---------------------------------------------------------------------------
function effectiveYear(dateStr) {
  const m = String(dateStr || '').match(/^(\d{4})/);
  return m ? Number(m[1]) : 9999;
}

function effectiveDate(cand) {
  return cand.mb?.firstReleaseDate || cand.album.releaseDate || '9999-99-99';
}

function analyzeTrack(currentTrack, candidates, mbArtist) {
  const currentVariants = detectVariants(currentTrack.title);
  const currentDuration = currentTrack.duration || 0;

  // Enrich each candidate with MusicBrainz info, flags, and compatibility checks
  const enriched = candidates.map((cand) => {
    const mbRg = matchMusicBrainzReleaseGroup(cand.album.title, mbArtist.releaseGroups);
    const flags = classifyAlbumFlags(
      {
        title: cand.album.title,
        record_type: cand.album.recordType,
        artist: { name: cand.album.artistName },
      },
      cand.trackTitle,
      mbRg
    );
    const candVariants = detectVariants(cand.trackTitle);
    const durationDiff = Math.abs((cand.duration || 0) - currentDuration);

    // Check if recording variants conflict (ignore 'remaster' since that's an edition flag, not a variant)
    const variantMismatch =
      currentVariants.some((v) => !candVariants.includes(v)) ||
      candVariants.some((v) => !currentVariants.includes(v));

    return {
      ...cand,
      mb: mbRg
        ? {
            title: mbRg.title,
            primaryType: mbRg['primary-type'],
            secondaryTypes: mbRg['secondary-types'],
            firstReleaseDate: mbRg['first-release-date'],
          }
        : null,
      flags,
      variants: candVariants,
      variantMismatch,
      durationDiff,
    };
  });

  const currentCand = enriched.find((c) => c.isCurrent) || enriched[0];

  // Filter compatible alternatives (matching variant + reasonable duration)
  const compatible = enriched.filter((c) => !c.variantMismatch && c.durationDiff <= 15);
  const pool = compatible.length > 0 ? compatible : [currentCand];

  // Rank candidates: clean original studio album > remaster/deluxe studio album > soundtrack/single > compilation
  function rankScore(c) {
    let score = 0;
    if (c.flags.isStudioAlbum) score += 100;
    if (!c.flags.isCompilation) score += 50;
    if (!c.flags.isLiveAlbum) score += 30;
    if (!c.flags.isSoundtrack) score += 15;
    if (!c.flags.isSingleOrEp) score += 10;
    if (!c.flags.isRemaster) score += 12;
    if (!c.flags.isDeluxe) score += 10;
    if (c.mb) score += 8;
    // Earlier true release year wins ties
    const yr = effectiveYear(effectiveDate(c));
    score += Math.max(0, 2050 - yr) * 0.05;
    return score;
  }

  const sorted = [...pool].sort((a, b) => rankScore(b) - rankScore(a));
  const best = sorted[0];

  // Determine 4-bucket classification per user rules:
  // "Auto-swap obvious compilations, but flag remasters, deluxe editions, and movie soundtracks for me to choose"
  const currentFlags = currentCand.flags;
  const bestFlags = best.flags;

  // Case 1: Current track is ALREADY a clean, non-compilation, non-remaster, non-deluxe studio album
  if (
    currentFlags.isStudioAlbum &&
    !currentFlags.isRemaster &&
    !currentFlags.isDeluxe &&
    !currentFlags.isSoundtrack
  ) {
    // Check if an older distinct studio album exists (could be a sneaky compilation missed by heuristics)
    const olderStudio = sorted.find(
      (c) =>
        !c.isCurrent &&
        c.flags.isStudioAlbum &&
        !c.flags.isRemaster &&
        !c.flags.isDeluxe &&
        effectiveYear(effectiveDate(c)) < effectiveYear(effectiveDate(currentCand)) - 1
    );
    if (olderStudio) {
      return {
        bucket: 'needs_review',
        confidence: 'medium',
        recommended: olderStudio,
        reason: `Current album "${currentCand.album.title}" (${effectiveDate(currentCand)}) may post-date earlier studio album "${olderStudio.album.title}" (${effectiveDate(olderStudio)}).`,
        candidates: sorted,
      };
    }
    return {
      bucket: 'already_canonical',
      confidence: 'high',
      recommended: currentCand,
      reason: `Already on original studio album "${currentCand.album.title}" (${effectiveDate(currentCand)}).`,
      candidates: sorted,
    };
  }

  // Case 2: Current track is on a Compilation / Greatest Hits / Various Artists
  if (currentFlags.isCompilation) {
    if (best.isCurrent || bestFlags.isCompilation) {
      return {
        bucket: 'no_match_found',
        confidence: 'medium',
        recommended: currentCand,
        reason: `Currently on compilation "${currentCand.album.title}", but no non-compilation original release was found on Deezer.`,
        candidates: sorted,
      };
    }

    // If the best alternative is a clean standard studio album -> AUTO SWAP!
    if (bestFlags.isStudioAlbum && !bestFlags.isRemaster && !bestFlags.isDeluxe) {
      return {
        bucket: 'auto_swap',
        confidence: 'high',
        recommended: best,
        reason: `Compilation "${currentCand.album.title}" → original studio album "${best.album.title}" (${effectiveDate(best)}).`,
        candidates: sorted,
      };
    }

    // Best alternative is a Remaster, Deluxe, Soundtrack, or Single/EP -> YOUR CALL!
    const nuance = [
      bestFlags.isRemaster ? 'remaster' : null,
      bestFlags.isDeluxe ? 'deluxe edition' : null,
      bestFlags.isSoundtrack ? 'soundtrack' : null,
      bestFlags.isSingleOrEp ? 'single/EP' : null,
    ]
      .filter(Boolean)
      .join(', ');

    return {
      bucket: 'needs_review',
      confidence: 'medium',
      recommended: best,
      reason: `Currently on compilation "${currentCand.album.title}". Best Deezer alternative "${best.album.title}" (${effectiveDate(best)}) is a ${nuance || 'special release'} — flagged for your call.`,
      candidates: sorted,
    };
  }

  // Case 3: Current track is on a Remaster, Deluxe, Soundtrack, or Single/EP
  const currentNuance = [
    currentFlags.isRemaster ? 'remaster' : null,
    currentFlags.isDeluxe ? 'deluxe edition' : null,
    currentFlags.isSoundtrack ? 'soundtrack' : null,
    currentFlags.isSingleOrEp ? 'single/EP' : null,
    currentFlags.isLiveAlbum ? 'live album' : null,
  ]
    .filter(Boolean)
    .join(', ');

  if (!best.isCurrent && bestFlags.isStudioAlbum) {
    return {
      bucket: 'needs_review',
      confidence: 'medium',
      recommended: best,
      reason: `Currently on ${currentNuance || 'alternate edition'} "${currentCand.album.title}"; studio album "${best.album.title}" (${effectiveDate(best)}) is also available — flagged for your call.`,
      candidates: sorted,
    };
  }

  // If it's a remaster/deluxe/soundtrack with no cleaner studio album found, still surface as needs_review if multiple editions exist, else keep
  if (sorted.length > 1 && (currentFlags.isRemaster || currentFlags.isDeluxe || currentFlags.isSoundtrack)) {
    return {
      bucket: 'needs_review',
      confidence: 'low',
      recommended: currentCand,
      reason: `Currently on ${currentNuance} "${currentCand.album.title}". Multiple Deezer releases exist — pick your preferred cover art.`,
      candidates: sorted,
    };
  }

  return {
    bucket: 'already_canonical',
    confidence: 'medium',
    recommended: currentCand,
    reason: `Keeping "${currentCand.album.title}" (${currentNuance || 'standard release'}, ${effectiveDate(currentCand)}); no cleaner original album found.`,
    candidates: sorted,
  };
}

// ---------------------------------------------------------------------------
// Export Formatters
// ---------------------------------------------------------------------------
function csvEscape(val) {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function buildMarkdownReport(playlist, results) {
  const counts = {
    auto_swap: results.filter((r) => r.bucket === 'auto_swap').length,
    needs_review: results.filter((r) => r.bucket === 'needs_review').length,
    already_canonical: results.filter((r) => r.bucket === 'already_canonical').length,
    no_match_found: results.filter((r) => r.bucket === 'no_match_found').length,
  };

  const lines = [
    `# Phase 0 Spike Report: ${playlist.title}`,
    '',
    `- **Playlist:** [${playlist.title}](${playlist.link}) by ${playlist.creator}`,
    `- **Tracks Analyzed:** ${results.length} (of ${playlist.nb_tracks} total)`,
    `- **Auto-Swap (Compilations → Original):** ${counts.auto_swap}`,
    `- **Needs Your Call (Remasters / Deluxe / Soundtracks / Edge Cases):** ${counts.needs_review}`,
    `- **Already Canonical:** ${counts.already_canonical}`,
    `- **No Original Match Found on Deezer:** ${counts.no_match_found}`,
    '',
    '## Track-by-Track Results',
    '',
    '| # | Bucket | Track | Artist | Current Album | Proposed Album | Reason |',
    '| :-: | :--- | :--- | :--- | :--- | :--- | :--- |',
  ];

  const badge = {
    auto_swap: '🔵 Auto-Swap',
    needs_review: '🟡 Your Call',
    already_canonical: '🟢 Canonical',
    no_match_found: '⚪ No Match',
  };

  results.forEach((r, idx) => {
    const cur = r.current;
    const rec = r.recommended;
    const changed = rec.trackId !== cur.trackId;
    const curCol = `${cur.album.title} (${cur.album.releaseDate || '?'})`;
    const recCol = changed
      ? `[**${rec.album.title}**](${rec.trackLink}) (${rec.album.releaseDate || '?'})`
      : '*(keep current)*';
    lines.push(
      `| ${idx + 1} | ${badge[r.bucket]} | ${cur.trackTitle.replace(/\|/g, '\\|')} | ${r.artistName.replace(/\|/g, '\\|')} | ${curCol.replace(/\|/g, '\\|')} | ${recCol.replace(/\|/g, '\\|')} | ${r.reason.replace(/\|/g, '\\|')} |`
    );
  });

  lines.push(
    '',
    '## Next Step: Import Fidelity Test',
    '',
    '1. Open **Soundiiz** → **Playlists** → **Import Playlist** → **From Plain Text** and paste `soundiiz_urls.txt` (exact Deezer track URLs).',
    '2. Optionally also test `playlist_enriched.csv` via Soundiiz or TuneMyMusic CSV import.',
    '3. Open the newly created test playlist in Deezer and check whether the swapped tracks display the **exact canonical album cover art**!'
  );

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Main CLI Entrypoint
// ---------------------------------------------------------------------------
async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    console.log('Usage: node scripts/phase0-spike.mjs <deezer-playlist-url-or-id> [--limit 25]');
    process.exit(0);
  }

  const input = args[0];
  const limitIdx = args.indexOf('--limit');
  const limit = limitIdx !== -1 && args[limitIdx + 1] ? Number(args[limitIdx + 1]) : 25;

  console.log(`Resolving playlist from: ${input}`);
  const playlistId = await resolvePlaylistId(input);
  console.log(`Playlist ID: ${playlistId} (analyzing up to ${limit} tracks)\n`);

  const playlist = await fetchPlaylistTracks(playlistId, limit);
  console.log(`Loaded "${playlist.title}" by ${playlist.creator} — fetched ${playlist.tracks.length} of ${playlist.nb_tracks} tracks.\n`);

  const outDir = path.join(OUTPUT_ROOT, playlistId);
  fs.mkdirSync(outDir, { recursive: true });

  // Always save original backup first
  fs.writeFileSync(
    path.join(outDir, 'backup_original.json'),
    JSON.stringify(playlist, null, 2),
    'utf8'
  );

  const results = [];

  for (let i = 0; i < playlist.tracks.length; i++) {
    const rawTrack = playlist.tracks[i];
    const artistName = rawTrack.artist?.name || 'Unknown';
    console.log(`[${i + 1}/${playlist.tracks.length}] ${artistName} — ${rawTrack.title}`);

    const fullTrack = await hydrateTrack(rawTrack.id);
    const fullAlbum = await hydrateAlbum(rawTrack.album.id);
    const mbArtist = await getMusicBrainzArtistReleaseGroups(artistName);
    const candidates = await findDeezerCandidates(fullTrack, fullAlbum);

    const analysis = analyzeTrack(fullTrack, candidates, mbArtist);
    const currentCand = analysis.candidates.find((c) => c.isCurrent) || analysis.candidates[0];

    // Hydrate recommended track to guarantee ISRC for CSV export
    let recIsrc = fullTrack.isrc || '';
    if (analysis.recommended.trackId !== String(fullTrack.id)) {
      const recFull = await hydrateTrack(analysis.recommended.trackId);
      recIsrc = recFull?.isrc || '';
    }

    console.log(
      `   -> [${analysis.bucket.toUpperCase()}] ${analysis.reason}`
    );

    results.push({
      index: i + 1,
      artistName,
      current: {
        ...currentCand,
        isrc: fullTrack.isrc || '',
      },
      recommended: {
        ...analysis.recommended,
        isrc: recIsrc,
      },
      bucket: analysis.bucket,
      confidence: analysis.confidence,
      reason: analysis.reason,
      candidates: analysis.candidates,
    });
  }

  // Write outputs
  fs.writeFileSync(
    path.join(outDir, 'dossiers.json'),
    JSON.stringify({ playlist: { id: playlist.id, title: playlist.title, link: playlist.link }, results }, null, 2),
    'utf8'
  );

  fs.writeFileSync(
    path.join(outDir, 'report.md'),
    buildMarkdownReport(playlist, results),
    'utf8'
  );

  const urlLines = results.map((r) => r.recommended.trackLink);
  fs.writeFileSync(path.join(outDir, 'soundiiz_urls.txt'), urlLines.join('\n') + '\n', 'utf8');

  const csvRows = [
    'Title,Artist,Album,ISRC,DeezerURL',
    ...results.map((r) =>
      [
        csvEscape(r.recommended.trackTitle),
        csvEscape(r.artistName),
        csvEscape(r.recommended.album.title),
        csvEscape(r.recommended.isrc),
        csvEscape(r.recommended.trackLink),
      ].join(',')
    ),
  ];
  fs.writeFileSync(path.join(outDir, 'playlist_enriched.csv'), csvRows.join('\n') + '\n', 'utf8');

  console.log(`\nDone! Output files written to:\n  ${outDir}`);
  console.log('  - report.md');
  console.log('  - soundiiz_urls.txt');
  console.log('  - playlist_enriched.csv');
  console.log('  - dossiers.json');
  console.log('  - backup_original.json');
}

main().catch((err) => {
  console.error('\nERROR:', err.message);
  process.exit(1);
});
