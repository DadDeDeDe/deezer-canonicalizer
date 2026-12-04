import { getHttpCache, setHttpCache } from './db.mjs';
import { USER_AGENT } from './deezer.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let lastMbCall = 0;
const MB_MIN_GAP_MS = 1250;

export function normalizeName(str) {
  if (!str) return '';
  return str
    .replace(/['’`]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function stripEditionNoise(str) {
  if (!str) return '';
  return str
    .replace(/\s*[\(\[].*?[\)\]]\s*/g, ' ')
    .replace(
      /\s*[-–—]\s*(remaster(ed)?|mono|stereo|single version|radio edit|album version|explicit|clean|\d{4}\s+remaster.*).*$/i,
      ''
    )
    .replace(/['’`]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

async function mbFetch(endpointPath) {
  const url = `https://musicbrainz.org/ws/2${endpointPath}`;
  const cached = getHttpCache(url);
  if (cached !== null) return { data: cached, fromCache: true };

  const retries = 4;
  for (let attempt = 1; attempt <= retries; attempt++) {
    const now = Date.now();
    const waitMs = Math.max(0, MB_MIN_GAP_MS - (now - lastMbCall));
    if (waitMs > 0) await sleep(waitMs);
    lastMbCall = Date.now();

    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
        },
      });

      if (res.status === 429 || res.status === 503) {
        await sleep(attempt * 1800);
        continue;
      }
      if (!res.ok) {
        throw new Error(`MusicBrainz HTTP ${res.status} ${res.statusText}`);
      }

      const data = await res.json();
      setHttpCache(url, 'musicbrainz', data);
      return { data, fromCache: false };
    } catch (err) {
      if (attempt === retries) throw err;
      await sleep(attempt * 1200);
    }
  }
  throw new Error(`MusicBrainz failed after retries: ${url}`);
}

export async function getArtistReleaseGroups(artistName) {
  const normArtist = normalizeName(artistName);
  if (!normArtist || normArtist === 'various artists') {
    return { mbid: null, releaseGroups: [], fromCache: true };
  }

  const cacheKey = `mb:artist_rgs:${normArtist}`;
  const cached = getHttpCache(cacheKey);
  if (cached !== null) {
    return { ...cached, fromCache: true };
  }

  try {
    const query = encodeURIComponent(`artist:"${artistName}"`);
    const { data: searchRes } = await mbFetch(`/artist?query=${query}&fmt=json&limit=5`);
    const artists = searchRes?.artists || [];

    let best = artists.find((a) => normalizeName(a.name) === normArtist);
    if (!best && artists.length > 0 && (artists[0].score || 0) >= 90) {
      best = artists[0];
    }
    if (!best) {
      const empty = { mbid: null, name: artistName, releaseGroups: [] };
      setHttpCache(cacheKey, 'musicbrainz', empty);
      return { ...empty, fromCache: false };
    }

    const rgs = [];
    let offset = 0;
    const pageSize = 100;
    while (offset < 200) {
      const { data: rgRes } = await mbFetch(
        `/release-group?artist=${best.id}&fmt=json&limit=${pageSize}&offset=${offset}`
      );
      const batch = rgRes?.['release-groups'] || [];
      for (const rg of batch) {
        rgs.push({
          id: rg.id,
          title: rg.title,
          normTitle: stripEditionNoise(rg.title),
          primaryType: rg['primary-type'] || null,
          secondaryTypes: rg['secondary-types'] || [],
          firstReleaseDate: rg['first-release-date'] || '',
        });
      }
      if (batch.length < pageSize) break;
      offset += pageSize;
    }

    const result = { mbid: best.id, name: best.name, releaseGroups: rgs };
    setHttpCache(cacheKey, 'musicbrainz', result);
    return { ...result, fromCache: false };
  } catch {
    return { mbid: null, name: artistName, releaseGroups: [], fromCache: false };
  }
}

export function matchReleaseGroup(albumTitle, releaseGroups, { recordType = '', nbTracks = null } = {}) {
  if (!releaseGroups?.length || !albumTitle) return null;
  const targetExact = normalizeName(albumTitle);
  const targetClean = stripEditionNoise(albumTitle);
  const rt = String(recordType || '').toLowerCase();
  const trackCount = Number(nbTracks || 0);
  const expectAlbum = rt === 'album' || (trackCount >= 6 && rt !== 'single' && rt !== 'ep');
  const expectSingleOrEp = rt === 'single' || rt === 'ep' || (trackCount > 0 && trackCount <= 3);

  function pickBest(matches) {
    if (!matches.length) return null;
    if (matches.length === 1) return matches[0];
    if (expectAlbum) {
      const studioAlb = matches.find(
        (rg) =>
          (rg.primaryType || '').toLowerCase() === 'album' &&
          !(rg.secondaryTypes || []).some((s) => /compilation|live/i.test(s))
      );
      if (studioAlb) return studioAlb;
      const anyAlb = matches.find((rg) => (rg.primaryType || '').toLowerCase() === 'album');
      if (anyAlb) return anyAlb;
    } else if (expectSingleOrEp) {
      const singleOrEp = matches.find((rg) => {
        const pt = (rg.primaryType || '').toLowerCase();
        return pt === 'single' || pt === 'ep';
      });
      if (singleOrEp) return singleOrEp;
    }
    return matches[0];
  }

  const exactMatches = releaseGroups.filter((rg) => normalizeName(rg.title) === targetExact);
  if (exactMatches.length) return pickBest(exactMatches);

  if (targetClean) {
    const cleanMatches = releaseGroups.filter((rg) => rg.normTitle === targetClean);
    if (cleanMatches.length) return pickBest(cleanMatches);
  }

  return null;
}
