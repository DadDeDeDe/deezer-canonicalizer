/**
 * Pure ESM duplicate detection & classification shared by both backend (Node) and frontend (Vite/React).
 * Protects intentional dual-version tracks (e.g., Green Day's "Welcome to Paradise" on Kerplunk! vs Dookie,
 * or Studio vs Live/Acoustic/Taylor's Version) while cleanly identifying exact & same-recording duplicates.
 */

const VARIANT_RULES = [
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

export function normalizeText(str) {
  return String(str || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function stripTrackEditionNoise(title) {
  return normalizeText(
    String(title || '')
      .replace(
        /\s*[\(\[]\s*(?:(?:\d{4}\s+)?remaster(?:ed)?|album version|explicit|clean|bonus track|deluxe(?:\s+edition)?|special edition|anniversary(?:\s+edition)?|expanded(?:\s+edition)?|reissue|original(?:\s+mix)?|stereo|mono)\s*[\)\]]/gi,
        ''
      )
      .replace(/\s*[-–—]\s*(?:\d{4}\s+)?remaster(?:ed)?\b.*$/i, '')
      .replace(/\s*\balbum version\b\s*$/i, '')
      .replace(/\s*[\(\[]\s*(?:feat\.?|ft\.?|featuring)\s+[^\)\]]+[\)\]]/gi, '')
      .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.*$/i, '')
  );
}

export function stripAlbumEditionNoise(albumTitle) {
  return normalizeText(
    String(albumTitle || '')
      .replace(
        /\s*[\(\[]\s*(?:(?:\d{4}\s+)?remaster(?:ed)?|deluxe(?:\s+(?:edition|version|box set))?|super deluxe(?:\s+edition)?|bonus(?:\s+(?:track|tracks|edition|version))?|special edition|expanded(?:\s+edition)?|collector['’]?s edition|complete edition|extended edition|legacy edition|(?:\d+(?:st|nd|rd|th)\s+)?anniversary(?:\s+(?:edition|deluxe))?|reissue|int['’]?l|international(?:\s+version)?|explicit|clean|us version|uk version|japan(?:ese)? edition|standard edition)\s*[\)\]]/gi,
        ''
      )
      .replace(
        /\s*[-–—]\s*(?:(?:\d{4}\s+)?remaster(?:ed)?|deluxe(?:\s+edition)?|bonus(?:\s+edition)?|special edition|expanded(?:\s+edition)?|anniversary(?:\s+edition)?)\b.*$/i,
        ''
      )
  );
}

export function extractVariants(title) {
  const tags = [];
  for (const { tag, re } of VARIANT_RULES) {
    if (re.test(title || '')) tags.push(tag);
  }
  return tags;
}

function sameVariants(v1, v2) {
  if (v1.length !== v2.length) return false;
  return v1.every((t) => v2.includes(t));
}

function getEffectiveTitle(track) {
  return track.selected?.trackTitle || track.trackTitle || '';
}

function getEffectiveAlbum(track) {
  return track.selected?.album?.title || track.current?.album?.title || '';
}

function getEffectiveDuration(track) {
  return Number(track.selected?.duration || track.current?.duration || 0);
}

function getEffectiveIsrc(track) {
  return String(track.selected?.isrc || track.originalIsrc || '').trim().toUpperCase();
}

function isPlayable(track) {
  const sel = track.selected || track.current;
  if (!sel) return true;
  if (Number(sel.trackId) < 0) return false;
  return sel.readable !== false;
}

function getEffectiveFlags(track) {
  return track.selected?.flags || track.current?.flags || {};
}

function getYear(track) {
  const cand = track.selected || track.current;
  const raw = cand?.mb?.firstReleaseDate || cand?.album?.releaseDate || '';
  const m = String(raw).match(/^(\d{4})/);
  return m ? m[1] : '';
}

/**
 * Determine the relationship between two tracks in the same duplicate group.
 * Returns: 'exact_id' | 'same_recording' | 'different_version'
 */
export function classifyTrackPair(a, b) {
  if (String(a.selectedTrackId) === String(b.selectedTrackId)) {
    return 'exact_id';
  }

  const varA = extractVariants(getEffectiveTitle(a));
  const varB = extractVariants(getEffectiveTitle(b));
  if (!sameVariants(varA, varB)) {
    return 'different_version';
  }

  const isrcA = getEffectiveIsrc(a);
  const isrcB = getEffectiveIsrc(b);
  if (isrcA && isrcB && isrcA === isrcB) {
    return 'same_recording';
  }

  const baseAlbumA = stripAlbumEditionNoise(getEffectiveAlbum(a));
  const baseAlbumB = stripAlbumEditionNoise(getEffectiveAlbum(b));
  if (baseAlbumA && baseAlbumB && baseAlbumA === baseAlbumB) {
    return 'same_recording';
  }

  const flagsA = getEffectiveFlags(a);
  const flagsB = getEffectiveFlags(b);
  const durA = getEffectiveDuration(a);
  const durB = getEffectiveDuration(b);
  const durDiff = durA > 0 && durB > 0 ? Math.abs(durA - durB) : 0;

  // Both are distinct studio albums (not compilations/singles) -> protect as different_version!
  // Example: Green Day "Welcome to Paradise" on "Kerplunk!" vs "Dookie"
  const aIsDistinctStudio = flagsA.isStudioAlbum && !flagsA.isCompilation && !flagsA.isSingleOrEp;
  const bIsDistinctStudio = flagsB.isStudioAlbum && !flagsB.isCompilation && !flagsB.isSingleOrEp;
  if (aIsDistinctStudio && bIsDistinctStudio && baseAlbumA !== baseAlbumB) {
    return 'different_version';
  }

  // Distinct live/soundtrack vs studio album or large duration difference -> different_version
  if (Boolean(flagsA.isLiveAlbum) !== Boolean(flagsB.isLiveAlbum)) {
    return 'different_version';
  }
  if (durDiff > 12) {
    return 'different_version';
  }

  // Otherwise (e.g., compilation/single paired with studio album of same recording)
  return 'same_recording';
}

function qualityScore(track) {
  const f = getEffectiveFlags(track);
  let score = 0;
  if (!track.excluded) score += 200;
  if (isPlayable(track)) score += 100;
  if (f.isStudioAlbum) score += 40;
  if (!f.isCompilation) score += 25;
  if (!f.isSingleOrEp) score += 10;
  if (!f.isRemaster) score += 6;
  if (!f.isDeluxe) score += 4;
  // Earlier position wins ties
  score -= (track.position || 0) * 0.0001;
  return score;
}

/**
 * Analyze all tracks in a playlist for duplicates and dual-version Soundiiz risks.
 *
 * Returns:
 * - groups: Array of DuplicateGroup objects
 * - byPosition: Map<position, { groupId, kind, role, label, partnerPositions, safeToAutoExclude, isDifferentVersion }>
 * - exactExtraPositions: number[] (non-excluded extra copies sharing an EXACT selectedTrackId — safe for 1-click dedupe)
 * - soundiizRiskPairs: Array<{ artistName, trackTitle, tracks }> (kept pairs with different IDs but identical Artist+Title)
 * - summary: { totalGroups, exactGroups, sameRecordingGroups, differentVersionGroups, exactExtraCount, activeDuplicateTrackCount }
 */
export function analyzeDuplicates(tracks = []) {
  const n = tracks.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const firstByTrackId = new Map();
  const firstBySongKey = new Map();

  for (let i = 0; i < n; i++) {
    const t = tracks[i];
    const tid = String(t.selectedTrackId || t.originalTrackId || '');
    if (tid) {
      if (firstByTrackId.has(tid)) union(firstByTrackId.get(tid), i);
      else firstByTrackId.set(tid, i);
    }

    const normArtist = normalizeText(t.artistName);
    const baseTitle = stripTrackEditionNoise(getEffectiveTitle(t));
    if (normArtist && baseTitle) {
      const songKey = `${normArtist}|||${baseTitle}`;
      if (firstBySongKey.has(songKey)) union(firstBySongKey.get(songKey), i);
      else firstBySongKey.set(songKey, i);
    }
  }

  const buckets = new Map();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    if (!buckets.has(root)) buckets.set(root, []);
    buckets.get(root).push(tracks[i]);
  }

  const groups = [];
  const byPosition = new Map();
  const exactExtraPositions = [];

  for (const members of buckets.values()) {
    if (members.length < 2) continue;

    // Sort members by playlist position
    const sorted = [...members].sort((a, b) => a.position - b.position);

    // Pairwise classification
    let hasExactId = false;
    let hasSameRecording = false;
    let hasDifferentVersion = false;

    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const rel = classifyTrackPair(sorted[i], sorted[j]);
        if (rel === 'exact_id') hasExactId = true;
        else if (rel === 'same_recording') hasSameRecording = true;
        else hasDifferentVersion = true;
      }
    }

    // Group-level primary kind
    let kind = 'same_recording';
    if (hasExactId && !hasDifferentVersion) kind = 'exact_id';
    else if (hasDifferentVersion && !hasExactId && !hasSameRecording) kind = 'different_version';
    else if (hasExactId) kind = 'exact_id';

    // Identify exact-ID extras (safe for 1-click auto-dedupe; NEVER touches different_version!)
    const byExactId = new Map();
    for (const t of sorted) {
      const tid = String(t.selectedTrackId);
      if (!byExactId.has(tid)) byExactId.set(tid, []);
      byExactId.get(tid).push(t);
    }

    const exactExtrasSet = new Set();
    for (const idGroup of byExactId.values()) {
      if (idGroup.length < 2) continue;
      const ranked = [...idGroup].sort((a, b) => qualityScore(b) - qualityScore(a));
      // Keep ranked[0]; mark remaining active ones as safe exact extras
      for (let k = 1; k < ranked.length; k++) {
        exactExtrasSet.add(ranked[k].position);
        if (!ranked[k].excluded) {
          exactExtraPositions.push(ranked[k].position);
        }
      }
    }

    // Pick best overall keeper for display hint in same_recording / exact_id groups
    const bestKeeper = [...sorted].sort((a, b) => qualityScore(b) - qualityScore(a))[0];
    const activeCount = sorted.filter((t) => !t.excluded).length;

    let label = '';
    let explanation = '';
    if (kind === 'exact_id') {
      label = 'Exact Duplicate';
      const converged = sorted.some((t) => String(t.originalTrackId) !== String(t.selectedTrackId));
      explanation = converged
        ? 'These tracks now point to the exact same Deezer track ID after canonicalization. Safe to exclude the extra copy.'
        : 'Identical Deezer track ID appears multiple times in this playlist. Safe to exclude the extra copy.';
    } else if (kind === 'different_version') {
      label = 'Different Version — Kept';
      const albums = [...new Set(sorted.map((t) => {
        const yr = getYear(t);
        const alb = getEffectiveAlbum(t);
        return yr ? `"${alb}" (${yr})` : `"${alb}"`;
      }))];
      explanation = `Same song title across different releases (${albums.join(' vs. ')}). Both are kept by default so intentional re-recordings or alternate versions aren't lost.`;
    } else {
      label = 'Same Song / Edition';
      explanation =
        'Different Deezer IDs for what looks like the same recording (e.g., standard vs. deluxe/remaster, or stale + live copy). Review and exclude the extra if unwanted.';
    }

    const groupId = `dup-${sorted[0].position}`;
    const groupObj = {
      id: groupId,
      kind,
      label,
      explanation,
      artistName: sorted[0].artistName,
      trackTitle: sorted[0].trackTitle,
      activeCount,
      bestKeeperPosition: bestKeeper.position,
      tracks: sorted,
      hasSoundiizRisk: false,
    };

    // Check if >= 2 active (non-excluded) tracks have different IDs but identical exact Artist + Full Title
    const activeTracks = sorted.filter((t) => !t.excluded);
    const activeExactTitleMap = new Map();
    for (const t of activeTracks) {
      const exactKey = `${normalizeText(t.artistName)}|||${normalizeText(getEffectiveTitle(t))}`;
      if (!activeExactTitleMap.has(exactKey)) activeExactTitleMap.set(exactKey, []);
      activeExactTitleMap.get(exactKey).push(t);
    }
    for (const sameTitleList of activeExactTitleMap.values()) {
      const distinctIds = new Set(sameTitleList.map((t) => String(t.selectedTrackId)));
      if (sameTitleList.length >= 2 && distinctIds.size >= 2) {
        groupObj.hasSoundiizRisk = true;
      }
    }

    groups.push(groupObj);

    for (const t of sorted) {
      const isExactExtra = exactExtrasSet.has(t.position);
      byPosition.set(t.position, {
        groupId,
        kind,
        label: kind === 'different_version' ? 'Dual Version' : kind === 'exact_id' ? 'Exact Dupe' : 'Duplicate',
        isDifferentVersion: kind === 'different_version',
        isExactExtra,
        isBestKeeper: t.position === bestKeeper.position,
        hasSoundiizRisk: groupObj.hasSoundiizRisk,
        partnerPositions: sorted.filter((x) => x.position !== t.position).map((x) => x.position),
      });
    }
  }

  // Sort groups: exact_id first, then same_recording, then different_version
  const kindOrder = { exact_id: 0, same_recording: 1, different_version: 2 };
  groups.sort((a, b) => {
    const ka = kindOrder[a.kind] ?? 9;
    const kb = kindOrder[b.kind] ?? 9;
    if (ka !== kb) return ka - kb;
    return a.tracks[0].position - b.tracks[0].position;
  });

  // Build explicit Soundiiz dual-version warning list (only active non-excluded pairs with distinct IDs & same Artist+Title)
  const soundiizRiskPairs = [];
  for (const g of groups) {
    if (!g.hasSoundiizRisk) continue;
    const active = g.tracks.filter((t) => !t.excluded);
    if (active.length < 2) continue;
    soundiizRiskPairs.push({
      groupId: g.id,
      kind: g.kind,
      artistName: g.artistName,
      trackTitle: g.trackTitle,
      tracks: active,
    });
  }

  const exactGroups = groups.filter((g) => g.kind === 'exact_id').length;
  const sameRecordingGroups = groups.filter((g) => g.kind === 'same_recording').length;
  const differentVersionGroups = groups.filter((g) => g.kind === 'different_version').length;
  const unresolvedGroups = groups.filter((g) => g.activeCount >= 2).length;

  return {
    groups,
    byPosition,
    exactExtraPositions,
    soundiizRiskPairs,
    summary: {
      totalGroups: groups.length,
      unresolvedGroups,
      exactGroups,
      sameRecordingGroups,
      differentVersionGroups,
      exactExtraCount: exactExtraPositions.length,
    },
  };
}
