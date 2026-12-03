import { getHttpCache, setHttpCache } from './db.mjs';

export const USER_AGENT =
  'DeezerCanonicalizer/1.0.0 ( toledo8904@gmail.com; https://github.com/DadDeDeDe/deezer-canonicalizer )';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let lastDeezerCall = 0;
const DEEZER_MIN_GAP_MS = 140;

export async function deezerGet(endpointPath, { bypassCache = false } = {}) {
  const url = endpointPath.startsWith('http')
    ? endpointPath
    : `https://api.deezer.com${endpointPath}`;

  if (!bypassCache) {
    const cached = getHttpCache(url);
    if (cached !== null) return { data: cached, fromCache: true };
  }

  const retries = 4;
  for (let attempt = 1; attempt <= retries; attempt++) {
    const now = Date.now();
    const waitMs = Math.max(0, DEEZER_MIN_GAP_MS - (now - lastDeezerCall));
    if (waitMs > 0) await sleep(waitMs);
    lastDeezerCall = Date.now();

    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
        },
      });

      if (res.status === 429 || res.status === 503) {
        await sleep(attempt * 1500);
        continue;
      }
      if (!res.ok) {
        throw new Error(`Deezer HTTP ${res.status} ${res.statusText}`);
      }

      const data = await res.json();
      if (data?.error?.code === 4) {
        await sleep(attempt * 1500);
        continue;
      }

      if (!data?.error && !bypassCache) {
        setHttpCache(url, 'deezer', data);
      }
      return { data, fromCache: false };
    } catch (err) {
      if (attempt === retries) throw err;
      await sleep(attempt * 1000);
    }
  }
  throw new Error(`Deezer request failed after retries: ${url}`);
}

export async function resolvePlaylistId(input) {
  const trimmed = String(input || '').trim();
  if (!trimmed) throw new Error('Please provide a Deezer playlist URL or ID.');
  if (/^\d+$/.test(trimmed)) return trimmed;

  const direct = trimmed.match(/playlist\/(\d+)/i);
  if (direct) return direct[1];

  if (/^https?:\/\//i.test(trimmed)) {
    const res = await fetch(trimmed, {
      redirect: 'follow',
      headers: { 'User-Agent': USER_AGENT },
    });
    const finalUrl = res.url || '';
    const redirectMatch = finalUrl.match(/playlist\/(\d+)/i);
    if (redirectMatch) return redirectMatch[1];
    throw new Error(`Could not find a Deezer playlist ID in link: ${finalUrl}`);
  }

  throw new Error(`Invalid Deezer playlist URL or ID: "${trimmed}"`);
}

export async function fetchPlaylistFull(playlistId, { limit = null } = {}) {
  const { data: playlist } = await deezerGet(`/playlist/${playlistId}`, { bypassCache: true });
  if (playlist?.error) {
    throw new Error(
      `Deezer API error (${playlist.error.code}): ${playlist.error.message}. Make sure the playlist is set to Public.`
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
    const { data: nextPage } = await deezerGet(nextUrl, { bypassCache: true });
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
    picture_medium: playlist.picture_medium || playlist.picture || '',
    nb_tracks: playlist.nb_tracks || tracks.length,
    link: playlist.link || `https://www.deezer.com/playlist/${playlist.id}`,
    tracks,
  };
}

export async function hydrateTrack(trackId) {
  return deezerGet(`/track/${trackId}`);
}

export async function hydrateAlbum(albumId) {
  return deezerGet(`/album/${albumId}`);
}

export async function searchDeezerTracks(query, limit = 25) {
  const q = encodeURIComponent(query);
  return deezerGet(`/search?q=${q}&limit=${limit}`);
}
