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
  const pageSize = limit ? Math.min(100, limit) : 100;
  let nextUrl = `/playlist/${playlistId}/tracks?index=0&limit=${pageSize}`;
  const seenUrls = new Set();

  while (nextUrl && !seenUrls.has(nextUrl) && (!limit || tracks.length < limit)) {
    seenUrls.add(nextUrl);
    const { data: page } = await deezerGet(nextUrl, { bypassCache: true });
    if (page?.error) {
      throw new Error(`Deezer API error (${page.error.code}): ${page.error.message}`);
    }
    const items = page?.data || [];
    if (items.length === 0) break;

    for (const t of items) {
      tracks.push(t);
      if (limit && tracks.length >= limit) break;
    }
    nextUrl = page?.next || null;
  }

  // Defensive fallback if /tracks returned empty despite embedded tracks existing
  if (tracks.length === 0 && Array.isArray(playlist.tracks?.data)) {
    for (const t of playlist.tracks.data) {
      tracks.push(t);
      if (limit && tracks.length >= limit) break;
    }
  }

  return {
    id: String(playlist.id),
    title: playlist.title,
    creator: playlist.creator?.name || 'Unknown',
    picture_medium: playlist.picture_medium || playlist.picture || '',
    nb_tracks: Math.max(Number(playlist.nb_tracks || 0), tracks.length),
    link: playlist.link || `https://www.deezer.com/playlist/${playlist.id}`,
    tracks,
  };
}

export async function hydrateTrack(trackId) {
  return deezerGet(`/track/${trackId}`);
}

// Short-lived in-memory cache for signed Deezer 30s preview URLs (tokens expire ~15 min)
const previewUrlCache = new Map();
const PREVIEW_TTL_MS = 5 * 60 * 1000;
const PREVIEW_MISS_TTL_MS = 60 * 1000;

export async function fetchFreshTrackPreview(trackId) {
  const idStr = String(trackId || '').trim();
  const numId = Number(idStr);
  if (!idStr || !Number.isFinite(numId) || numId <= 0) {
    return { available: false, previewUrl: '', reason: 'Track ID is deleted or unavailable on Deezer.' };
  }

  const cached = previewUrlCache.get(idStr);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const { data } = await deezerGet(`/track/${idStr}`, { bypassCache: true });
  if (!data || data.error) {
    const val = {
      available: false,
      previewUrl: '',
      reason: data?.error?.message || 'Preview not available for this track.',
    };
    previewUrlCache.set(idStr, { value: val, expiresAt: Date.now() + PREVIEW_MISS_TTL_MS });
    return val;
  }

  const previewUrl = typeof data.preview === 'string' ? data.preview.trim() : '';
  const val = {
    available: Boolean(previewUrl),
    previewUrl,
    duration: data.duration || 0,
    title: data.title || '',
    albumTitle: data.album?.title || '',
    reason: previewUrl ? '' : 'Deezer does not provide a 30s preview for this release.',
  };

  previewUrlCache.set(idStr, {
    value: val,
    expiresAt: Date.now() + (previewUrl ? PREVIEW_TTL_MS : PREVIEW_MISS_TTL_MS),
  });
  return val;
}

export async function hydrateAlbum(albumId) {
  return deezerGet(`/album/${albumId}`);
}

export async function fetchArtistAlbums(artistId, limit = 100) {
  return deezerGet(`/artist/${artistId}/albums?limit=${limit}`);
}

export async function searchDeezerArtists(query, limit = 5) {
  const q = encodeURIComponent(query);
  return deezerGet(`/search/artist?q=${q}&limit=${limit}`);
}

export async function searchDeezerTracks(query, limit = 25) {
  const q = encodeURIComponent(query);
  return deezerGet(`/search?q=${q}&limit=${limit}`);
}

export async function resolveTrackId(input) {
  const trimmed = String(input || '').trim();
  if (!trimmed) throw new Error('Please provide a Deezer track URL or ID.');
  if (/^\d+$/.test(trimmed)) return trimmed;

  const direct = trimmed.match(/track\/(\d+)/i);
  if (direct) return direct[1];

  if (/^https?:\/\//i.test(trimmed)) {
    const res = await fetch(trimmed, {
      redirect: 'follow',
      headers: { 'User-Agent': USER_AGENT },
    });
    const finalUrl = res.url || '';
    const redirectMatch = finalUrl.match(/track\/(\d+)/i);
    if (redirectMatch) return redirectMatch[1];
    throw new Error(`Could not find a Deezer track ID in link: ${finalUrl}`);
  }

  throw new Error(`Invalid Deezer track URL or ID: "${trimmed}"`);
}
