import { fetchPlaylistFull, resolvePlaylistId } from './deezer.mjs';
import { getPlaylist, getPlaylistTracks, setPlaylistVerifiedUrl } from './db.mjs';
import { stripEditionNoise } from './musicbrainz.mjs';

function normKey(str) {
  return String(str || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function extractCoverHash(url) {
  const m = String(url || '').match(/\/cover\/([a-f0-9]{16,})\//i);
  return m ? m[1].toLowerCase() : '';
}

function artistsMatch(a, b) {
  const na = normKey(a);
  const nb = normKey(b);
  if (!na || !nb) return false;
  return na === nb || (na.length >= 3 && nb.includes(na)) || (nb.length >= 3 && na.includes(nb));
}

function titlesMatch(a, b) {
  const na = normKey(a);
  const nb = normKey(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const ba = stripEditionNoise(a || '');
  const bb = stripEditionNoise(b || '');
  if (!ba || !bb) return false;
  return (
    ba === bb ||
    (ba.length >= 4 && bb.startsWith(ba)) ||
    (bb.length >= 4 && ba.startsWith(bb))
  );
}

function isSameAlbumCover(expSelected, impTrack) {
  const expAlbId = String(expSelected?.album?.id || '');
  const impAlbId = String(impTrack?.album?.id || '');
  if (expAlbId && impAlbId && expAlbId === impAlbId) return true;

  const expHash = extractCoverHash(expSelected?.album?.coverMedium || expSelected?.album?.coverBig);
  const impHash =
    String(impTrack?.album?.md5_image || '').toLowerCase() ||
    extractCoverHash(impTrack?.album?.cover_medium || impTrack?.album?.cover_big);
  if (expHash && impHash && expHash === impHash) return true;

  const expTitle = normKey(expSelected?.album?.title);
  const impTitle = normKey(impTrack?.album?.title);
  if (expTitle && impTitle && expTitle === impTitle) return true;

  return false;
}

function formatExpectedItem(t) {
  const sel = t.selected || t.current || {};
  return {
    position: t.position,
    trackId: String(t.selectedTrackId),
    originalTrackId: String(t.originalTrackId),
    wasUpgraded: String(t.selectedTrackId) !== String(t.originalTrackId),
    artistName: t.artistName,
    trackTitle: sel.trackTitle || t.trackTitle,
    trackLink: sel.trackLink || `https://www.deezer.com/track/${t.selectedTrackId}`,
    readable: sel.readable !== false,
    album: {
      id: String(sel.album?.id || ''),
      title: sel.album?.title || 'Unknown Album',
      coverMedium: sel.album?.coverMedium || '',
      coverBig: sel.album?.coverBig || sel.album?.coverMedium || '',
      releaseDate: sel.mb?.firstReleaseDate || sel.album?.releaseDate || '',
    },
  };
}

function formatImportedItem(imp, importedPos) {
  return {
    position: importedPos,
    trackId: String(imp.id),
    artistName: imp.artist?.name || 'Unknown Artist',
    trackTitle: imp.title || 'Unknown Track',
    trackLink: imp.link || `https://www.deezer.com/track/${imp.id}`,
    readable: imp.readable !== false,
    album: {
      id: String(imp.album?.id || ''),
      title: imp.album?.title || 'Unknown Album',
      coverMedium: imp.album?.cover_medium || imp.album?.cover || '',
      coverBig: imp.album?.cover_big || imp.album?.cover_medium || '',
      releaseDate: '',
    },
  };
}

/**
 * Compare a scanned playlist's active exported tracks against a live imported Deezer playlist.
 */
export async function verifyImportedPlaylist(sourcePlaylistId, importedUrlOrId) {
  const sourcePlaylist = getPlaylist(sourcePlaylistId);
  if (!sourcePlaylist) throw new Error('Source playlist not found.');

  const importedPlaylistId = await resolvePlaylistId(importedUrlOrId);
  const importedData = await fetchPlaylistFull(importedPlaylistId);

  // Persist last verified URL for convenient 1-click re-verification later
  setPlaylistVerifiedUrl(sourcePlaylistId, importedData.link || String(importedUrlOrId).trim());

  const allTracks = getPlaylistTracks(sourcePlaylistId);
  const expectedTracks = allTracks.filter((t) => !t.excluded);
  const excludedCount = allTracks.length - expectedTracks.length;
  const importedTracks = importedData.tracks || [];

  const matchedExpIdx = new Set();
  const matchedImpIdx = new Set();

  const exactMatches = [];
  const sameCoverMatches = [];
  const albumMismatches = [];

  // Pass 1: Exact Track ID match (1-to-1)
  const impIndicesById = new Map();
  importedTracks.forEach((imp, idx) => {
    const id = String(imp.id);
    if (!impIndicesById.has(id)) impIndicesById.set(id, []);
    impIndicesById.get(id).push(idx);
  });

  expectedTracks.forEach((exp, eIdx) => {
    const id = String(exp.selectedTrackId);
    const bucket = impIndicesById.get(id);
    if (!bucket) return;
    const iIdx = bucket.find((idx) => !matchedImpIdx.has(idx));
    if (iIdx === undefined) return;

    matchedExpIdx.add(eIdx);
    matchedImpIdx.add(iIdx);
    exactMatches.push({
      expected: formatExpectedItem(exp),
      actual: formatImportedItem(importedTracks[iIdx], iIdx + 1),
    });
  });

  // Pass 2: Same Song + Same Album Cover (alternate/regional Deezer Track ID)
  expectedTracks.forEach((exp, eIdx) => {
    if (matchedExpIdx.has(eIdx)) return;
    const expSel = exp.selected || exp.current;

    const iIdx = importedTracks.findIndex(
      (imp, idx) =>
        !matchedImpIdx.has(idx) &&
        artistsMatch(exp.artistName, imp.artist?.name) &&
        titlesMatch(expSel?.trackTitle || exp.trackTitle, imp.title) &&
        isSameAlbumCover(expSel, imp)
    );
    if (iIdx === -1) return;

    matchedExpIdx.add(eIdx);
    matchedImpIdx.add(iIdx);
    sameCoverMatches.push({
      expected: formatExpectedItem(exp),
      actual: formatImportedItem(importedTracks[iIdx], iIdx + 1),
    });
  });

  // Pass 3: Same Song, Different Album / Cover Mismatch
  expectedTracks.forEach((exp, eIdx) => {
    if (matchedExpIdx.has(eIdx)) return;
    const expSel = exp.selected || exp.current;

    const iIdx = importedTracks.findIndex(
      (imp, idx) =>
        !matchedImpIdx.has(idx) &&
        artistsMatch(exp.artistName, imp.artist?.name) &&
        titlesMatch(expSel?.trackTitle || exp.trackTitle, imp.title)
    );
    if (iIdx === -1) return;

    matchedExpIdx.add(eIdx);
    matchedImpIdx.add(iIdx);
    albumMismatches.push({
      expected: formatExpectedItem(exp),
      actual: formatImportedItem(importedTracks[iIdx], iIdx + 1),
    });
  });

  // Build set of matched artist+title pairs to explain collapsed dual-version tracks
  const matchedSongKeys = new Set();
  for (const m of [...exactMatches, ...sameCoverMatches, ...albumMismatches]) {
    matchedSongKeys.add(`${normKey(m.expected.artistName)}|${normKey(m.expected.trackTitle)}`);
  }

  // Remaining unmatched expected tracks -> Missing / Dropped
  const missingTracks = [];
  expectedTracks.forEach((exp, eIdx) => {
    if (matchedExpIdx.has(eIdx)) return;
    const formatted = formatExpectedItem(exp);
    const songKey = `${normKey(formatted.artistName)}|${normKey(formatted.trackTitle)}`;

    let possibleReason = 'Not found in imported playlist (dropped or skipped during import).';
    if (!formatted.readable) {
      possibleReason =
        'Selected track ID is stale/unplayable in Deezer’s catalog and could not be imported.';
    } else if (matchedSongKeys.has(songKey)) {
      possibleReason =
        'Likely collapsed by Soundiiz/Deezer because another kept track shares the exact same Artist + Title.';
    }

    missingTracks.push({
      ...formatted,
      possibleReason,
    });
  });

  // Remaining unmatched imported tracks -> Extra
  const extraTracks = [];
  importedTracks.forEach((imp, iIdx) => {
    if (matchedImpIdx.has(iIdx)) return;
    extraTracks.push(formatImportedItem(imp, iIdx + 1));
  });

  const upgradesExpectedCount = expectedTracks.filter(
    (t) => String(t.selectedTrackId) !== String(t.originalTrackId)
  ).length;
  const upgradesLandedCount = [...exactMatches, ...sameCoverMatches].filter(
    (m) => m.expected.wasUpgraded
  ).length;

  return {
    verifiedAt: Date.now(),
    samePlaylistWarning: String(importedPlaylistId) === String(sourcePlaylistId),
    importedPlaylist: {
      id: importedData.id,
      title: importedData.title,
      creator: importedData.creator,
      picture_medium: importedData.picture_medium,
      link: importedData.link,
      total_tracks: importedTracks.length,
    },
    summary: {
      expectedCount: expectedTracks.length,
      excludedCount,
      importedCount: importedTracks.length,
      exactCount: exactMatches.length,
      sameCoverCount: sameCoverMatches.length,
      mismatchCount: albumMismatches.length,
      missingCount: missingTracks.length,
      extraCount: extraTracks.length,
      upgradesExpectedCount,
      upgradesLandedCount,
      allClean: albumMismatches.length === 0 && missingTracks.length === 0,
    },
    exactMatches,
    sameCoverMatches,
    albumMismatches,
    missingTracks,
    extraTracks,
  };
}
