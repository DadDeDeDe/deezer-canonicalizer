import { hydrateAlbum, searchDeezerTracks } from './deezer.mjs';
import { matchReleaseGroup, normalizeName, stripEditionNoise } from './musicbrainz.mjs';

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

export async function findDeezerCandidates(fullTrack, fullAlbum) {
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

      const titleMatches =
        candBaseTitle === baseTitle ||
        (baseTitle.length >= 4 && candBaseTitle.startsWith(baseTitle)) ||
        (candBaseTitle.length >= 4 && baseTitle.startsWith(candBaseTitle));
      if (!titleMatches) continue;
    }

    const albumId = String(cand.album.id);
    if (!byAlbumId.has(albumId) || String(cand.id) === String(fullTrack.id)) {
      byAlbumId.set(albumId, cand);
    }
  }

  const hydratedCandidates = [];
  const entries = Array.from(byAlbumId.values()).slice(0, 14);

  for (const cand of entries) {
    let albumDetails = fullAlbum;
    if (String(cand.album.id) !== String(fullAlbum?.id)) {
      const res = await hydrateAlbum(cand.album.id);
      albumDetails = res.data;
      if (res.fromCache) cacheHits++;
      totalCalls++;
    }

    hydratedCandidates.push({
      trackId: String(cand.id),
      trackTitle: cand.title,
      trackLink: cand.link || `https://www.deezer.com/track/${cand.id}`,
      duration: cand.duration || 0,
      explicit: Boolean(cand.explicit_lyrics),
      isCurrent: String(cand.id) === String(fullTrack.id),
      isrc: String(cand.id) === String(fullTrack.id) ? fullTrack.isrc || '' : '',
      album: {
        id: String(cand.album.id),
        title: albumDetails?.title || cand.album.title || 'Unknown Album',
        recordType: albumDetails?.record_type || 'unknown',
        releaseDate: albumDetails?.release_date || '',
        nbTracks: albumDetails?.nb_tracks || null,
        label: albumDetails?.label || '',
        coverMedium: albumDetails?.cover_medium || cand.album.cover_medium || '',
        coverBig:
          albumDetails?.cover_big ||
          cand.album.cover_big ||
          albumDetails?.cover_medium ||
          cand.album.cover_medium ||
          '',
        artistName: albumDetails?.artist?.name || cand.artist?.name || '',
      },
    });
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

export function analyzeTrackHeuristic(fullTrack, candidates, mbArtist) {
  const currentVariants = detectVariants(fullTrack.title);
  const currentDuration = fullTrack.duration || 0;

  const enriched = candidates.map((cand) => {
    const rawMbRg = matchReleaseGroup(cand.album.title, mbArtist?.releaseGroups || []);
    const mb = readMbRg(rawMbRg);
    const flags = classifyAlbumFlags(cand.album, cand.trackTitle, mb);
    const candVariants = detectVariants(cand.trackTitle);
    const durationDiff = Math.abs((cand.duration || 0) - currentDuration);

    const variantMismatch =
      currentVariants.some((v) => !candVariants.includes(v)) ||
      candVariants.some((v) => !currentVariants.includes(v));

    return {
      ...cand,
      mb,
      flags,
      variants: candVariants,
      variantMismatch,
      durationDiff,
    };
  });

  const currentCand = enriched.find((c) => c.isCurrent) || enriched[0];
  const compatible = enriched.filter((c) => !c.variantMismatch && c.durationDiff <= 15);
  const pool = compatible.length > 0 ? compatible : [currentCand];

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
    const yr = effectiveYear(effectiveDate(c));
    score += Math.max(0, 2050 - yr) * 0.05;
    return score;
  }

  const sortedCompatible = [...pool].sort((a, b) => rankScore(b) - rankScore(a));
  // Keep incompatible candidates at the end so the user can still inspect/pick them manually if desired
  const incompatible = enriched.filter((c) => !pool.includes(c));
  const allSorted = [...sortedCompatible, ...incompatible];

  const best = sortedCompatible[0];
  const currentFlags = currentCand.flags;
  const bestFlags = best.flags;

  // Should AI review this track when an AI key is configured?
  // Skip AI only when the current album is unmistakably the single earliest clean studio album.
  const hasMultipleAlbums = sortedCompatible.length > 1;
  let needsAi = false;

  if (
    currentFlags.isStudioAlbum &&
    !currentFlags.isRemaster &&
    !currentFlags.isDeluxe &&
    !currentFlags.isSoundtrack
  ) {
    const olderStudio = sortedCompatible.find(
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

    if (bestFlags.isStudioAlbum && !bestFlags.isRemaster && !bestFlags.isDeluxe) {
      return {
        bucket: 'auto_swap',
        confidence: 'high',
        recommended: best,
        current: currentCand,
        reason: `Compilation "${currentCand.album.title}" → original studio album "${best.album.title}" (${effectiveDate(best)}).`,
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
    // Pre-release single -> clean original studio album = auto_swap per user rule!
    if (currentFlags.isSingleOrEp && !bestFlags.isRemaster && !bestFlags.isDeluxe) {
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
