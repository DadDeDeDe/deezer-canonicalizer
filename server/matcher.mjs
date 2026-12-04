import {
  fetchArtistAlbums,
  hydrateAlbum,
  hydrateTrack,
  searchDeezerArtists,
  searchDeezerTracks,
} from './deezer.mjs';
import { matchReleaseGroup, normalizeName, stripEditionNoise } from './musicbrainz.mjs';
import { DEFAULT_RULES, normalizeRules } from './rules.mjs';

const VARIANT_PATTERNS = [
  { tag: 'live', re: /\b(live|in concert|unplugged|mtv unplugged|bbc session|peel session)\b/i },
  { tag: 'acoustic', re: /\b(acoustic|stripped)\b/i },
  { tag: 'remix', re: /\b(remix|mix|dub|club mix|extended mix|mashup)\b/i },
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
  /\bpunk-?o-?rama\b/i,
  /\bwarped tour\b/i,
  /\bnow \d+\b/i,
  /\bvol\.\s*\d+\b/i,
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

export function detectVariants(title) {
  const tags = [];
  for (const { tag, re } of VARIANT_PATTERNS) {
    if (re.test(title || '')) tags.push(tag);
  }
  return tags;
}

function readMbRg(mbRg) {
  if (!mbRg) return null;
  return {
    title: mbRg.title,
    primaryType: mbRg.primaryType ?? mbRg['primary-type'] ?? null,
    secondaryTypes: mbRg.secondaryTypes ?? mbRg['secondary-types'] ?? [],
    firstReleaseDate: mbRg.firstReleaseDate ?? mbRg['first-release-date'] ?? '',
  };
}

export function classifyAlbumFlags(album, trackTitle, rawMbRg) {
  const mb = readMbRg(rawMbRg);
  const title = album?.title || '';
  const artistName = album?.artistName || album?.artist?.name || '';
  const recordType = (album?.recordType || album?.record_type || '').toLowerCase();
  const mbPrimary = (mb?.primaryType || '').toLowerCase();
  const mbSecondary = (mb?.secondaryTypes || []).map((s) => s.toLowerCase());

  const isVariousArtists = /^various artists?$/i.test(artistName.trim());
  const isCompilation =
    recordType === 'compile' ||
    isVariousArtists ||
    mbSecondary.includes('compilation') ||
    COMPILATION_TITLE_PATTERNS.some((re) => re.test(title));

  const isSoundtrack =
    mbSecondary.includes('soundtrack') || SOUNDTRACK_PATTERNS.some((re) => re.test(title));

  const isLiveAlbum =
    mbSecondary.includes('live') || LIVE_ALBUM_PATTERNS.some((re) => re.test(title));

  const isRemaster =
    REMASTER_PATTERNS.some((re) => re.test(title)) ||
    REMASTER_PATTERNS.some((re) => re.test(trackTitle || ''));

  const isDeluxe = DELUXE_PATTERNS.some((re) => re.test(title));

  const nbTracks = Number(album?.nbTracks ?? album?.nb_tracks ?? 0);
  const isFullLengthDeezerAlbum = recordType === 'album' && nbTracks >= 6;
  const isSingleOrEp =
    recordType === 'single' ||
    recordType === 'ep' ||
    (!isFullLengthDeezerAlbum && (mbPrimary === 'single' || mbPrimary === 'ep'));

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

function titlesMatchLoose(candBaseTitle, baseTitle) {
  if (!candBaseTitle || !baseTitle) return false;
  return (
    candBaseTitle === baseTitle ||
    (baseTitle.length >= 4 && candBaseTitle.startsWith(baseTitle)) ||
    (candBaseTitle.length >= 4 && baseTitle.startsWith(candBaseTitle))
  );
}

export function buildCandidateObject(cand, albumDetails, { isCurrent = false, fullTrack = null } = {}) {
  const isNegativeId = Number(cand.id) < 0;
  const readable = !isNegativeId && cand.readable !== false;
  const countries =
    isCurrent && Array.isArray(fullTrack?.available_countries)
      ? fullTrack.available_countries.length
      : Array.isArray(cand.available_countries)
      ? cand.available_countries.length
      : null;

  return {
    trackId: String(cand.id),
    trackTitle: cand.title,
    trackLink: cand.link || `https://www.deezer.com/track/${cand.id}`,
    duration: cand.duration || 0,
    explicit: Boolean(cand.explicit_lyrics),
    readable,
    isNegativeId,
    availableCountriesCount: countries,
    isCurrent,
    isrc: (isCurrent ? fullTrack?.isrc : cand.isrc) || '',
    album: {
      id: String(albumDetails?.id || cand.album?.id || ''),
      title: albumDetails?.title || cand.album?.title || 'Unknown Album',
      recordType: albumDetails?.record_type || cand.album?.record_type || 'unknown',
      releaseDate: albumDetails?.release_date || cand.album?.release_date || '',
      nbTracks: albumDetails?.nb_tracks || cand.album?.nb_tracks || null,
      label: albumDetails?.label || '',
      coverMedium: albumDetails?.cover_medium || cand.album?.cover_medium || '',
      coverBig:
        albumDetails?.cover_big ||
        cand.album?.cover_big ||
        albumDetails?.cover_medium ||
        cand.album?.cover_medium ||
        '',
      artistName: albumDetails?.artist?.name || cand.artist?.name || '',
    },
  };
}

export function enrichSingleCandidate(cand, referenceTrack, mbArtist) {
  const currentVariants = detectVariants(referenceTrack.title || referenceTrack.trackTitle || '');
  const currentDuration = referenceTrack.duration || 0;
  const rawMbRg = matchReleaseGroup(cand.album?.title, mbArtist?.releaseGroups || [], {
    recordType: cand.album?.recordType,
    nbTracks: cand.album?.nbTracks,
  });
  const mb = readMbRg(rawMbRg);
  const flags = classifyAlbumFlags(cand.album, cand.trackTitle, mb);
  const candVariants = detectVariants(cand.trackTitle);
  const durationDiff = Math.abs((cand.duration || 0) - currentDuration);
  const variantMismatch =
    currentVariants.some((v) => !candVariants.includes(v)) ||
    candVariants.some((v) => !currentVariants.includes(v));
  const isNegativeId = Boolean(cand.isNegativeId) || Number(cand.trackId) < 0;
  const readable = !isNegativeId && cand.readable !== false;

  return {
    ...cand,
    readable,
    isNegativeId,
    mb,
    flags,
    variants: candVariants,
    variantMismatch,
    durationDiff,
  };
}

/**
 * Fallback discovery: inspect the artist's Deezer studio albums directly when track search
 * omits an album cut (e.g., Linkin Park "Waiting for the End" on "A Thousand Suns").
 */
export async function searchArtistDiscographyForTrack(
  fullTrack,
  existingAlbumIds = new Set(),
  mbArtist = null,
  { maxAlbums = 18 } = {}
) {
  const artistName = fullTrack.artist?.name || '';
  const normArtist = normalizeName(artistName);
  const baseTitle = stripEditionNoise(fullTrack.title);
  if (!baseTitle) return { candidates: [], cacheHits: 0, totalCalls: 0 };

  let cacheHits = 0;
  let totalCalls = 0;

  let artistId = fullTrack.artist?.id ? String(fullTrack.artist.id) : null;
  if (!artistId && artistName) {
    try {
      const { data: aSearch, fromCache } = await searchDeezerArtists(artistName, 5);
      if (fromCache) cacheHits++;
      totalCalls++;
      const exact = (aSearch?.data || []).find((a) => normalizeName(a.name) === normArtist);
      artistId = exact?.id ? String(exact.id) : aSearch?.data?.[0]?.id ? String(aSearch.data[0].id) : null;
    } catch {
      return { candidates: [], cacheHits, totalCalls };
    }
  }
  if (!artistId) return { candidates: [], cacheHits, totalCalls };

  let albumsList = [];
  try {
    const { data: albRes, fromCache } = await fetchArtistAlbums(artistId, 100);
    if (fromCache) cacheHits++;
    totalCalls++;
    albumsList = albRes?.data || [];
  } catch {
    return { candidates: [], cacheHits, totalCalls };
  }

  // Filter to full studio albums not already present in candidates
  const mbStudioSet = new Set(
    (mbArtist?.releaseGroups || [])
      .filter(
        (rg) =>
          (rg.primaryType || '').toLowerCase() === 'album' &&
          !(rg.secondaryTypes || []).some((s) => /compilation|live/i.test(s))
      )
      .map((rg) => rg.normTitle)
  );

  const eligible = albumsList
    .filter((a) => {
      if (!a?.id || existingAlbumIds.has(String(a.id))) return false;
      const rt = (a.record_type || '').toLowerCase();
      if (rt && rt !== 'album') return false;
      if (COMPILATION_TITLE_PATTERNS.some((re) => re.test(a.title || ''))) return false;
      if (LIVE_ALBUM_PATTERNS.some((re) => re.test(a.title || ''))) return false;
      return true;
    })
    .map((a) => {
      const normTitle = stripEditionNoise(a.title || '');
      const isMbStudio = mbStudioSet.has(normTitle);
      const isDeluxeOrRemaster =
        REMASTER_PATTERNS.some((re) => re.test(a.title || '')) ||
        DELUXE_PATTERNS.some((re) => re.test(a.title || ''));
      return { album: a, priority: (isMbStudio ? 10 : 0) + (isDeluxeOrRemaster ? 0 : 3) };
    })
    .sort((a, b) => b.priority - a.priority)
    .slice(0, maxAlbums);

  const found = [];
  const seenTrackIds = new Set([String(fullTrack.id)]);

  for (const { album } of eligible) {
    try {
      const { data: fullAlb, fromCache: aCache } = await hydrateAlbum(album.id);
      if (aCache) cacheHits++;
      totalCalls++;
      const albTracks = fullAlb?.tracks?.data || [];
      const match = albTracks.find((t) => titlesMatchLoose(stripEditionNoise(t.title), baseTitle));
      if (!match || seenTrackIds.has(String(match.id))) continue;
      seenTrackIds.add(String(match.id));

      let hydrated = match;
      try {
        const { data: tFull, fromCache: tCache } = await hydrateTrack(match.id);
        if (tCache) cacheHits++;
        totalCalls++;
        if (tFull?.id) hydrated = tFull;
      } catch {
        // non-fatal, fall back to album track item
      }

      found.push(buildCandidateObject(hydrated, fullAlb, { isCurrent: false }));
    } catch {
      // skip individual album fetch failures
    }
  }

  return { candidates: found, cacheHits, totalCalls };
}

export async function findDeezerCandidates(fullTrack, fullAlbum, mbArtist = null) {
  const artistName = fullTrack.artist?.name || '';
  const baseTitle = stripEditionNoise(fullTrack.title);
  const normArtist = normalizeName(artistName);

  const searchTitle = baseTitle || fullTrack.title || '';
  const { data: res1, fromCache: c1 } = await searchDeezerTracks(
    `artist:"${artistName}" track:"${searchTitle}"`,
    25
  );
  let rawCandidates = res1?.data || [];
  let cacheHits = c1 ? 1 : 0;
  let totalCalls = 1;

  if (rawCandidates.length < 2) {
    const { data: res2, fromCache: c2 } = await searchDeezerTracks(
      `${artistName} ${searchTitle}`,
      25
    );
    rawCandidates = [...rawCandidates, ...(res2?.data || [])];
    if (c2) cacheHits++;
    totalCalls++;
  }

  rawCandidates.unshift(fullTrack);

  const byAlbumId = new Map();
  for (const cand of rawCandidates) {
    if (!cand?.id || !cand?.album?.id) continue;

    const candArtist = normalizeName(cand.artist?.name);
    const candBaseTitle = stripEditionNoise(cand.title);

    if (String(cand.id) !== String(fullTrack.id)) {
      const artistMatches =
        candArtist === normArtist ||
        (normArtist.length >= 3 && candArtist.includes(normArtist)) ||
        (candArtist.length >= 3 && normArtist.includes(candArtist));
      if (!artistMatches) continue;

      if (!titlesMatchLoose(candBaseTitle, baseTitle)) continue;
    }

    const albumId = String(cand.album.id);
    const isCurrent = String(cand.id) === String(fullTrack.id);
    const candReadable = cand.readable !== false && Number(cand.id) > 0;
    const dedupeKey = `${albumId}:${candReadable ? 'live' : 'stale'}`;
    if (!byAlbumId.has(dedupeKey) || isCurrent) {
      byAlbumId.set(dedupeKey, cand);
    }
  }

  const hydratedCandidates = [];
  const entries = Array.from(byAlbumId.values()).slice(0, 16);

  for (const cand of entries) {
    let albumDetails = fullAlbum;
    if (String(cand.album.id) !== String(fullAlbum?.id)) {
      const res = await hydrateAlbum(cand.album.id);
      albumDetails = res.data;
      if (res.fromCache) cacheHits++;
      totalCalls++;
    }

    const isCurrent = String(cand.id) === String(fullTrack.id);
    hydratedCandidates.push(buildCandidateObject(cand, albumDetails, { isCurrent, fullTrack }));
  }

  // Automatic Artist Discography Fallback:
  // If track search returned NO playable clean studio album (e.g., only singles/compilations/live),
  // inspect the artist's studio albums directly so hidden cuts like "Waiting for the End" on "A Thousand Suns" are found!
  const hasPlayableStudioAlbum = hydratedCandidates.some((c) => {
    if (c.readable === false) return false;
    const rawMb = matchReleaseGroup(c.album?.title, mbArtist?.releaseGroups || [], {
      recordType: c.album?.recordType,
      nbTracks: c.album?.nbTracks,
    });
    const flags = classifyAlbumFlags(c.album, c.trackTitle, rawMb);
    return flags.isStudioAlbum && !flags.isCompilation && !flags.isLiveAlbum && !flags.isSingleOrEp;
  });

  if (!hasPlayableStudioAlbum && fullTrack.artist?.id) {
    const existingAlbumIds = new Set(hydratedCandidates.map((c) => String(c.album?.id)));
    const discog = await searchArtistDiscographyForTrack(fullTrack, existingAlbumIds, mbArtist, {
      maxAlbums: 18,
    });
    cacheHits += discog.cacheHits;
    totalCalls += discog.totalCalls;
    for (const extra of discog.candidates) {
      if (!hydratedCandidates.some((c) => String(c.trackId) === String(extra.trackId))) {
        hydratedCandidates.push(extra);
      }
    }
  }

  return { candidates: hydratedCandidates, cacheHits, totalCalls };
}

export function effectiveYear(dateStr) {
  const m = String(dateStr || '').match(/^(\d{4})/);
  return m ? Number(m[1]) : 9999;
}

export function effectiveDate(cand) {
  return cand.mb?.firstReleaseDate || cand.album?.releaseDate || '9999-99-99';
}

export function triageEnrichedCandidates(enriched, rawRules = DEFAULT_RULES) {
  const rules = normalizeRules(rawRules);
  const currentCand = enriched.find((c) => c.isCurrent) || enriched[0];
  const compatible = enriched.filter((c) => !c.variantMismatch && (c.durationDiff === undefined || c.durationDiff <= 15));
  const pool = compatible.length > 0 ? compatible : [currentCand];

  function rankScore(c) {
    let score = 0;
    if (c.readable !== false) score += 45;
    if (c.flags.isStudioAlbum) score += 100;
    if (!c.flags.isCompilation) score += 50;
    if (!c.flags.isLiveAlbum) score += 30;
    if (!c.flags.isSoundtrack) score += 15;
    if (!c.flags.isSingleOrEp) score += 10;
    if (!c.flags.isRemaster) score += 12;
    if (!c.flags.isDeluxe) score += 10;
    if (c.mb) score += 8;
    const yr = effectiveYear(effectiveDate(c));
    score += Math.max(0, 2050 - yr) * 0.05;
    return score;
  }

  const sortedCompatible = [...pool].sort((a, b) => rankScore(b) - rankScore(a));
  // Keep incompatible candidates at the end so the user can still inspect/pick them manually if desired
  const incompatible = enriched.filter((c) => !pool.includes(c));
  const allSorted = [...sortedCompatible, ...incompatible];

  // Never recommend downgrading a playable track into a stale/unplayable candidate
  const playableCompatible = sortedCompatible.filter((c) => c.readable !== false);
  const best =
    currentCand.readable !== false
      ? playableCompatible[0] || currentCand
      : sortedCompatible[0];
  const currentFlags = currentCand.flags;
  const bestFlags = best.flags;

  const hasMultipleAlbums = sortedCompatible.length > 1;
  let needsAi = false;

  const sameExactEdition = (a, b) =>
    normalizeName(a.album?.title) === normalizeName(b.album?.title) &&
    Boolean(a.flags?.isRemaster) === Boolean(b.flags?.isRemaster) &&
    Boolean(a.flags?.isDeluxe) === Boolean(b.flags?.isDeluxe);

  const sameBaseAlbum = (a, b) => {
    const ka = stripEditionNoise(a.album?.title || '');
    const kb = stripEditionNoise(b.album?.title || '');
    return Boolean(ka && kb && ka === kb);
  };

  const isCleanStudio = (f) => f.isStudioAlbum && !f.isRemaster && !f.isDeluxe;
  const isAcceptableAutoStudio = (f) =>
    isCleanStudio(f) || (f.isStudioAlbum && rules.edition_policy === 'keep_remasters');

  // ---- Stale / Unplayable Track Repair ----
  if (currentCand.readable === false) {
    const playableAlts = playableCompatible.filter((c) => !c.isCurrent);
    if (playableAlts.length === 0) {
      return {
        bucket: 'no_match_found',
        confidence: 'medium',
        recommended: currentCand,
        current: currentCand,
        reason: currentCand.isNegativeId
          ? `Track uses a deleted/local placeholder ID (${currentCand.trackId}) and no playable replacement was found on Deezer.`
          : `Current track ID on "${currentCand.album.title}" is delisted/unplayable on Deezer, and no playable replacement was found.`,
        candidates: allSorted,
        needsAi: false,
      };
    }

    const bestPlayable = playableAlts[0];
    const bpFlags = bestPlayable.flags;

    // 1. Same exact studio album edition -> safe auto-repair to live playable ID (same cover art)
    if (currentFlags.isStudioAlbum && sameExactEdition(currentCand, bestPlayable)) {
      return {
        bucket: 'auto_swap',
        confidence: 'high',
        recommended: bestPlayable,
        current: currentCand,
        reason: `Current track ID is stale/unplayable on Deezer — auto-repairing to live playable ID on "${bestPlayable.album.title}".`,
        candidates: allSorted,
        needsAi: false,
      };
    }

    // 2. Stale compilation or single -> playable studio album = auto_swap (respecting single & edition rules)
    if (
      (currentFlags.isCompilation || (currentFlags.isSingleOrEp && rules.auto_swap_singles)) &&
      isAcceptableAutoStudio(bpFlags)
    ) {
      return {
        bucket: 'auto_swap',
        confidence: 'high',
        recommended: bestPlayable,
        current: currentCand,
        reason: `Stale/unplayable ${currentFlags.isCompilation ? 'compilation' : 'single'} "${currentCand.album.title}" → live playable studio album "${bestPlayable.album.title}" (${effectiveDate(bestPlayable)}).`,
        candidates: allSorted,
        needsAi: playableAlts.length > 2,
      };
    }

    // 3. Stale studio album -> only playable match is remaster/deluxe or different album = needs_review
    return {
      bucket: 'needs_review',
      confidence: 'medium',
      recommended: bestPlayable,
      current: currentCand,
      reason: `Current track ID on "${currentCand.album.title}" is stale/unplayable on Deezer (may be greyed out); playable replacement available on "${bestPlayable.album.title}" (${effectiveDate(bestPlayable)}).`,
      candidates: allSorted,
      needsAi: true,
    };
  }

  // ---- Already on Clean Original Studio Album ----
  if (
    currentFlags.isStudioAlbum &&
    !currentFlags.isRemaster &&
    !currentFlags.isDeluxe &&
    !currentFlags.isSoundtrack
  ) {
    const olderStudio = playableCompatible.find(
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
        current: currentCand,
        reason: `Current album "${currentCand.album.title}" (${effectiveDate(currentCand)}) may post-date earlier studio album "${olderStudio.album.title}" (${effectiveDate(olderStudio)}).`,
        candidates: allSorted,
        needsAi: true,
      };
    }
    // If MusicBrainz didn't recognize the album title and other candidates exist, AI can spot sneaky compilations
    needsAi = !currentCand.mb && hasMultipleAlbums;
    return {
      bucket: 'already_canonical',
      confidence: currentCand.mb ? 'high' : 'medium',
      recommended: currentCand,
      current: currentCand,
      reason: `Already on original studio album "${currentCand.album.title}" (${effectiveDate(currentCand)}).`,
      candidates: allSorted,
      needsAi,
    };
  }

  // ---- Compilation ----
  if (currentFlags.isCompilation) {
    if (best.isCurrent || bestFlags.isCompilation) {
      return {
        bucket: 'no_match_found',
        confidence: 'medium',
        recommended: currentCand,
        current: currentCand,
        reason: `Currently on compilation "${currentCand.album.title}", and no original studio release was found on Deezer.`,
        candidates: allSorted,
        needsAi: hasMultipleAlbums,
      };
    }

    if (isAcceptableAutoStudio(bestFlags)) {
      const editionNote =
        bestFlags.isRemaster || bestFlags.isDeluxe ? ' (remaster/deluxe allowed by Settings)' : '';
      return {
        bucket: 'auto_swap',
        confidence: 'high',
        recommended: best,
        current: currentCand,
        reason: `Compilation "${currentCand.album.title}" → studio album "${best.album.title}" (${effectiveDate(best)})${editionNote}.`,
        candidates: allSorted,
        needsAi: sortedCompatible.length > 2,
      };
    }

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
      current: currentCand,
      reason: `Currently on compilation "${currentCand.album.title}". Best Deezer alternative "${best.album.title}" (${effectiveDate(best)}) is a ${nuance || 'special release'} — flagged for your call.`,
      candidates: allSorted,
      needsAi: true,
    };
  }

  // ---- Movie / TV Soundtrack ----
  if (currentFlags.isSoundtrack) {
    if (rules.soundtracks === 'keep_soundtrack') {
      return {
        bucket: 'already_canonical',
        confidence: 'high',
        recommended: currentCand,
        current: currentCand,
        reason: `Keeping soundtrack release "${currentCand.album.title}" (${effectiveDate(currentCand)}) per your Settings.`,
        candidates: allSorted,
        needsAi: false,
      };
    }
    if (rules.soundtracks === 'prefer_studio' && !best.isCurrent && isAcceptableAutoStudio(bestFlags)) {
      return {
        bucket: 'auto_swap',
        confidence: 'high',
        recommended: best,
        current: currentCand,
        reason: `Soundtrack "${currentCand.album.title}" → studio album "${best.album.title}" (${effectiveDate(best)}) per your Settings.`,
        candidates: allSorted,
        needsAi: sortedCompatible.length > 2,
      };
    }
  }

  // ---- Remaster / Deluxe Studio Edition Rules ----
  if (currentFlags.isStudioAlbum && (currentFlags.isRemaster || currentFlags.isDeluxe)) {
    if (rules.edition_policy === 'keep_remasters') {
      const olderDistinctStudio = playableCompatible.find(
        (c) =>
          !c.isCurrent &&
          c.flags.isStudioAlbum &&
          !sameBaseAlbum(c, currentCand) &&
          effectiveYear(effectiveDate(c)) < effectiveYear(effectiveDate(currentCand)) - 1
      );
      if (olderDistinctStudio) {
        return {
          bucket: 'needs_review',
          confidence: 'medium',
          recommended: olderDistinctStudio,
          current: currentCand,
          reason: `Currently on "${currentCand.album.title}", while earlier studio album "${olderDistinctStudio.album.title}" (${effectiveDate(olderDistinctStudio)}) also exists.`,
          candidates: allSorted,
          needsAi: true,
        };
      }
      return {
        bucket: 'already_canonical',
        confidence: 'high',
        recommended: currentCand,
        current: currentCand,
        reason: `Keeping "${currentCand.album.title}" (${effectiveDate(currentCand)}) — remasters & deluxe editions allowed in Settings.`,
        candidates: allSorted,
        needsAi: false,
      };
    }

    if (
      rules.edition_policy === 'prefer_original' &&
      !best.isCurrent &&
      isCleanStudio(bestFlags) &&
      sameBaseAlbum(best, currentCand)
    ) {
      return {
        bucket: 'auto_swap',
        confidence: 'high',
        recommended: best,
        current: currentCand,
        reason: `Strict original rule: "${currentCand.album.title}" → clean original studio album "${best.album.title}" (${effectiveDate(best)}).`,
        candidates: allSorted,
        needsAi: sortedCompatible.length > 2,
      };
    }
  }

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
    // Pre-release single -> full studio album (controlled by auto_swap_singles rule)
    if (currentFlags.isSingleOrEp && rules.auto_swap_singles && isAcceptableAutoStudio(bestFlags)) {
      return {
        bucket: 'auto_swap',
        confidence: 'high',
        recommended: best,
        current: currentCand,
        reason: `Pre-release single "${currentCand.album.title}" → full studio album "${best.album.title}" (${effectiveDate(best)}).`,
        candidates: allSorted,
        needsAi: sortedCompatible.length > 2,
      };
    }

    return {
      bucket: 'needs_review',
      confidence: 'medium',
      recommended: best,
      current: currentCand,
      reason: `Currently on ${currentNuance || 'alternate edition'} "${currentCand.album.title}"; studio album "${best.album.title}" (${effectiveDate(best)}) is also available — flagged for your call.`,
      candidates: allSorted,
      needsAi: true,
    };
  }

  // Only flag for review if another distinct non-compilation studio/soundtrack album exists to choose from!
  const otherStudioAlternatives = sortedCompatible.filter(
    (c) =>
      !c.isCurrent &&
      c.album.id !== currentCand.album.id &&
      (c.flags.isStudioAlbum || c.flags.isSoundtrack) &&
      normalizeName(c.album.title) !== normalizeName(currentCand.album.title)
  );

  if (
    otherStudioAlternatives.length > 0 &&
    (currentFlags.isRemaster || currentFlags.isDeluxe || currentFlags.isSoundtrack)
  ) {
    return {
      bucket: 'needs_review',
      confidence: 'low',
      recommended: currentCand,
      current: currentCand,
      reason: `Currently on ${currentNuance} "${currentCand.album.title}". Other studio editions exist — pick your preferred cover art.`,
      candidates: allSorted,
      needsAi: true,
    };
  }

  return {
    bucket: 'already_canonical',
    confidence: 'medium',
    recommended: currentCand,
    current: currentCand,
    reason: `Keeping "${currentCand.album.title}" (${currentNuance || 'best available studio release'}, ${effectiveDate(currentCand)}); no cleaner original album on Deezer.`,
    candidates: allSorted,
    needsAi: false,
  };
}

export function analyzeTrackHeuristic(fullTrack, candidates, mbArtist, rules = DEFAULT_RULES) {
  const enriched = candidates.map((cand) => enrichSingleCandidate(cand, fullTrack, mbArtist));
  return triageEnrichedCandidates(enriched, rules);
}
