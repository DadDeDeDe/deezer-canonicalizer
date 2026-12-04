async function apiFetch(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export const api = {
  getHealth: () => apiFetch('/api/health'),
  getSettings: () => apiFetch('/api/settings'),
  saveSettings: (payload) =>
    apiFetch('/api/settings', { method: 'PUT', body: JSON.stringify(payload) }),
  listPlaylists: () => apiFetch('/api/playlists'),
  getPlaylist: (id) => apiFetch(`/api/playlists/${encodeURIComponent(id)}`),
  startScan: (urlOrId, limit = null) =>
    apiFetch('/api/playlists/scan', {
      method: 'POST',
      body: JSON.stringify({ urlOrId, limit }),
    }),
  pauseScan: (id) =>
    apiFetch(`/api/playlists/${encodeURIComponent(id)}/pause`, { method: 'POST' }),
  resumeScan: (id, limit = undefined) =>
    apiFetch(`/api/playlists/${encodeURIComponent(id)}/resume`, {
      method: 'POST',
      body: JSON.stringify(limit !== undefined ? { limit } : {}),
    }),
  rerunAi: (id) =>
    apiFetch(`/api/playlists/${encodeURIComponent(id)}/rerun-ai`, { method: 'POST' }),
  reapplyRules: (id) =>
    apiFetch(`/api/playlists/${encodeURIComponent(id)}/reapply-rules`, { method: 'POST' }),
  verifyImport: (id, urlOrId) =>
    apiFetch(`/api/playlists/${encodeURIComponent(id)}/verify-import`, {
      method: 'POST',
      body: JSON.stringify({ urlOrId }),
    }),
  deletePlaylist: (id) =>
    apiFetch(`/api/playlists/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  selectCandidate: (playlistId, position, trackId) =>
    apiFetch(`/api/playlists/${encodeURIComponent(playlistId)}/tracks/${position}`, {
      method: 'PATCH',
      body: JSON.stringify({ trackId }),
    }),
  setTrackExcluded: (playlistId, position, excluded) =>
    apiFetch(`/api/playlists/${encodeURIComponent(playlistId)}/tracks/${position}`, {
      method: 'PATCH',
      body: JSON.stringify({ excluded }),
    }),
  bulkApply: (playlistId, bucket, mode) =>
    apiFetch(`/api/playlists/${encodeURIComponent(playlistId)}/bulk`, {
      method: 'POST',
      body: JSON.stringify({ bucket, mode }),
    }),
  bulkApplyAlbum: (playlistId, payload) =>
    apiFetch(`/api/playlists/${encodeURIComponent(playlistId)}/bulk-album`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getTrackPreview: (trackId) =>
    apiFetch(`/api/tracks/${encodeURIComponent(trackId)}/preview`),
  bulkExclude: (playlistId, positions, excluded = true) =>
    apiFetch(`/api/playlists/${encodeURIComponent(playlistId)}/bulk-exclude`, {
      method: 'POST',
      body: JSON.stringify({ positions, excluded }),
    }),
  repairStale: (playlistId, mode = 'same_album') =>
    apiFetch(`/api/playlists/${encodeURIComponent(playlistId)}/repair-stale`, {
      method: 'POST',
      body: JSON.stringify({ mode }),
    }),
  deepSearchTrack: (playlistId, position) =>
    apiFetch(`/api/playlists/${encodeURIComponent(playlistId)}/tracks/${position}/deep-search`, {
      method: 'POST',
    }),
  addCustomTrack: (playlistId, position, urlOrId) =>
    apiFetch(`/api/playlists/${encodeURIComponent(playlistId)}/tracks/${position}/custom-track`, {
      method: 'POST',
      body: JSON.stringify({ urlOrId }),
    }),
};
