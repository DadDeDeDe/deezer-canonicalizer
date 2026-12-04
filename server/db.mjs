import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');
export const DATA_DIR = path.join(ROOT_DIR, 'data');

fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'cache.db'));

// Performance & durability pragmas
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;

  CREATE TABLE IF NOT EXISTS http_cache (
    cache_key TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    payload TEXT NOT NULL,
    fetched_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS ai_cache (
    cache_key TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    payload TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS playlists (
    id TEXT PRIMARY KEY,
    source_url TEXT NOT NULL,
    title TEXT NOT NULL,
    creator TEXT,
    picture_medium TEXT,
    link TEXT,
    total_tracks INTEGER NOT NULL DEFAULT 0,
    scan_limit INTEGER,
    status TEXT NOT NULL DEFAULT 'idle',
    processed_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    raw_backup_json TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS playlist_tracks (
    playlist_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    original_track_id TEXT NOT NULL,
    artist_name TEXT NOT NULL,
    track_title TEXT NOT NULL,
    original_isrc TEXT,
    current_json TEXT NOT NULL,
    recommended_json TEXT NOT NULL,
    selected_track_id TEXT NOT NULL,
    selected_json TEXT NOT NULL,
    candidates_json TEXT NOT NULL,
    bucket TEXT NOT NULL,
    confidence TEXT NOT NULL,
    reason TEXT NOT NULL,
    resolver_source TEXT NOT NULL DEFAULT 'heuristic',
    user_overridden INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (playlist_id, position),
    FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_playlist_tracks_bucket
    ON playlist_tracks (playlist_id, bucket);
`);

// Safe additive migrations for existing databases
const trackCols = db.prepare('PRAGMA table_info(playlist_tracks)').all();
if (!trackCols.some((c) => c.name === 'excluded')) {
  db.exec('ALTER TABLE playlist_tracks ADD COLUMN excluded INTEGER NOT NULL DEFAULT 0');
}
const playlistCols = db.prepare('PRAGMA table_info(playlists)').all();
if (!playlistCols.some((c) => c.name === 'last_verified_url')) {
  db.exec('ALTER TABLE playlists ADD COLUMN last_verified_url TEXT');
}

// ---- HTTP Cache ----
const stmtGetHttp = db.prepare('SELECT payload FROM http_cache WHERE cache_key = ?');
const stmtSetHttp = db.prepare(
  'INSERT OR REPLACE INTO http_cache (cache_key, source, payload, fetched_at) VALUES (?, ?, ?, ?)'
);

export function getHttpCache(key) {
  const row = stmtGetHttp.get(key);
  if (!row) return null;
  try {
    return JSON.parse(row.payload);
  } catch {
    return null;
  }
}

export function setHttpCache(key, source, value) {
  stmtSetHttp.run(key, source, JSON.stringify(value), Date.now());
}

// ---- AI Cache ----
const stmtGetAi = db.prepare('SELECT payload FROM ai_cache WHERE cache_key = ?');
const stmtSetAi = db.prepare(
  'INSERT OR REPLACE INTO ai_cache (cache_key, provider, model, payload, created_at) VALUES (?, ?, ?, ?, ?)'
);

export function getAiCache(key) {
  const row = stmtGetAi.get(key);
  if (!row) return null;
  try {
    return JSON.parse(row.payload);
  } catch {
    return null;
  }
}

export function setAiCache(key, provider, model, value) {
  stmtSetAi.run(key, provider, model, JSON.stringify(value), Date.now());
}

// ---- Settings ----
const stmtGetSetting = db.prepare('SELECT value FROM settings WHERE key = ?');
const stmtSetSetting = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
const stmtAllSettings = db.prepare('SELECT key, value FROM settings');

export function getSetting(key, fallback = '') {
  const row = stmtGetSetting.get(key);
  return row ? row.value : fallback;
}

export function setSetting(key, value) {
  stmtSetSetting.run(key, String(value ?? ''));
}

export function getAllSettings() {
  const rows = stmtAllSettings.all();
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

// ---- Playlists ----
const stmtUpsertPlaylist = db.prepare(`
  INSERT INTO playlists (
    id, source_url, title, creator, picture_medium, link,
    total_tracks, scan_limit, status, processed_count, last_error,
    raw_backup_json, created_at, updated_at
  ) VALUES (
    @id, @source_url, @title, @creator, @picture_medium, @link,
    @total_tracks, @scan_limit, @status, @processed_count, @last_error,
    @raw_backup_json, @created_at, @updated_at
  )
  ON CONFLICT(id) DO UPDATE SET
    source_url = excluded.source_url,
    title = excluded.title,
    creator = excluded.creator,
    picture_medium = excluded.picture_medium,
    link = excluded.link,
    total_tracks = excluded.total_tracks,
    scan_limit = excluded.scan_limit,
    status = excluded.status,
    processed_count = excluded.processed_count,
    last_error = excluded.last_error,
    raw_backup_json = COALESCE(excluded.raw_backup_json, playlists.raw_backup_json),
    updated_at = excluded.updated_at
`);

export function upsertPlaylist(p) {
  const now = Date.now();
  stmtUpsertPlaylist.run({
    id: String(p.id),
    source_url: p.source_url || p.link || '',
    title: p.title || 'Untitled Playlist',
    creator: p.creator || 'Unknown',
    picture_medium: p.picture_medium || '',
    link: p.link || `https://www.deezer.com/playlist/${p.id}`,
    total_tracks: Number(p.total_tracks || 0),
    scan_limit: p.scan_limit ?? null,
    status: p.status || 'idle',
    processed_count: Number(p.processed_count || 0),
    last_error: p.last_error ?? null,
    raw_backup_json: p.raw_backup_json ?? null,
    created_at: p.created_at || now,
    updated_at: now,
  });
}

const stmtUpdatePlaylistProgress = db.prepare(`
  UPDATE playlists
  SET status = ?, processed_count = ?, last_error = ?, updated_at = ?
  WHERE id = ?
`);

export function updatePlaylistStatus(id, status, processedCount, lastError = null) {
  stmtUpdatePlaylistProgress.run(status, processedCount, lastError, Date.now(), String(id));
}

const stmtListPlaylists = db.prepare(`
  SELECT
    p.id, p.source_url, p.title, p.creator, p.picture_medium, p.link,
    p.total_tracks, p.scan_limit, p.status, p.processed_count, p.last_error,
    p.last_verified_url, p.created_at, p.updated_at,
    (SELECT COUNT(*) FROM playlist_tracks t WHERE t.playlist_id = p.id) AS scanned_tracks,
    (SELECT COUNT(*) FROM playlist_tracks t WHERE t.playlist_id = p.id AND t.bucket = 'auto_swap') AS auto_swap_count,
    (SELECT COUNT(*) FROM playlist_tracks t WHERE t.playlist_id = p.id AND t.bucket = 'needs_review') AS needs_review_count,
    (SELECT COUNT(*) FROM playlist_tracks t WHERE t.playlist_id = p.id AND t.bucket = 'already_canonical') AS canonical_count,
    (SELECT COUNT(*) FROM playlist_tracks t WHERE t.playlist_id = p.id AND t.bucket = 'no_match_found') AS no_match_count,
    (SELECT COUNT(*) FROM playlist_tracks t WHERE t.playlist_id = p.id AND t.excluded = 0 AND t.selected_track_id != t.original_track_id) AS changed_count,
    (SELECT COUNT(*) FROM playlist_tracks t WHERE t.playlist_id = p.id AND t.excluded = 1) AS excluded_count
  FROM playlists p
  ORDER BY p.updated_at DESC
`);

export function listPlaylists() {
  return stmtListPlaylists.all();
}

const stmtGetPlaylist = db.prepare(`
  SELECT
    id, source_url, title, creator, picture_medium, link,
    total_tracks, scan_limit, status, processed_count, last_error,
    last_verified_url, created_at, updated_at
  FROM playlists WHERE id = ?
`);

export function getPlaylist(id) {
  return stmtGetPlaylist.get(String(id)) || null;
}

const stmtSetVerifiedUrl = db.prepare(`
  UPDATE playlists
  SET last_verified_url = ?, updated_at = ?
  WHERE id = ?
`);

export function setPlaylistVerifiedUrl(id, url) {
  stmtSetVerifiedUrl.run(String(url || ''), Date.now(), String(id));
}

const stmtGetPlaylistBackup = db.prepare('SELECT raw_backup_json FROM playlists WHERE id = ?');
export function getPlaylistBackup(id) {
  const row = stmtGetPlaylistBackup.get(String(id));
  return row?.raw_backup_json || null;
}

const stmtDeletePlaylist = db.prepare('DELETE FROM playlists WHERE id = ?');
const stmtDeletePlaylistTracks = db.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ?');

export function deletePlaylist(id) {
  stmtDeletePlaylistTracks.run(String(id));
  stmtDeletePlaylist.run(String(id));
}

// ---- Playlist Tracks ----
const stmtUpsertTrack = db.prepare(`
  INSERT INTO playlist_tracks (
    playlist_id, position, original_track_id, artist_name, track_title, original_isrc,
    current_json, recommended_json, selected_track_id, selected_json, candidates_json,
    bucket, confidence, reason, resolver_source, user_overridden, updated_at
  ) VALUES (
    @playlist_id, @position, @original_track_id, @artist_name, @track_title, @original_isrc,
    @current_json, @recommended_json, @selected_track_id, @selected_json, @candidates_json,
    @bucket, @confidence, @reason, @resolver_source, @user_overridden, @updated_at
  )
  ON CONFLICT(playlist_id, position) DO UPDATE SET
    original_track_id = excluded.original_track_id,
    artist_name = excluded.artist_name,
    track_title = excluded.track_title,
    original_isrc = excluded.original_isrc,
    current_json = excluded.current_json,
    recommended_json = excluded.recommended_json,
    selected_track_id = CASE WHEN playlist_tracks.user_overridden = 1 THEN playlist_tracks.selected_track_id ELSE excluded.selected_track_id END,
    selected_json = CASE WHEN playlist_tracks.user_overridden = 1 THEN playlist_tracks.selected_json ELSE excluded.selected_json END,
    candidates_json = excluded.candidates_json,
    bucket = excluded.bucket,
    confidence = excluded.confidence,
    reason = excluded.reason,
    resolver_source = excluded.resolver_source,
    updated_at = excluded.updated_at
`);

export function upsertPlaylistTrack(row) {
  stmtUpsertTrack.run({
    ...row,
    updated_at: Date.now(),
  });
}

const stmtGetTracks = db.prepare(`
  SELECT * FROM playlist_tracks
  WHERE playlist_id = ?
  ORDER BY position ASC
`);

function enrichCandidatePlayability(cand, cacheMemo) {
  if (!cand || typeof cand !== 'object') return cand;
  if (cand.readable !== undefined && cand.isNegativeId !== undefined) return cand;

  const idStr = String(cand.trackId ?? '');
  const isNegativeId = Number(idStr) < 0;
  if (isNegativeId) {
    return { ...cand, readable: false, isNegativeId: true, availableCountriesCount: 0 };
  }

  let cachedTrack;
  if (cacheMemo.has(idStr)) {
    cachedTrack = cacheMemo.get(idStr);
  } else {
    cachedTrack = getHttpCache(`https://api.deezer.com/track/${idStr}`);
    cacheMemo.set(idStr, cachedTrack);
  }

  if (cachedTrack && typeof cachedTrack === 'object') {
    const readable = cachedTrack.readable !== false;
    const availableCountriesCount = Array.isArray(cachedTrack.available_countries)
      ? cachedTrack.available_countries.length
      : null;
    return {
      ...cand,
      readable,
      isNegativeId: false,
      availableCountriesCount: cand.availableCountriesCount ?? availableCountriesCount,
    };
  }

  // Non-current search candidates from Deezer Search are live/playable unless explicitly false
  return {
    ...cand,
    readable: cand.readable !== false,
    isNegativeId: false,
  };
}

export function getPlaylistTracks(playlistId) {
  const cacheMemo = new Map();
  return stmtGetTracks.all(String(playlistId)).map((r) => {
    const current = enrichCandidatePlayability(JSON.parse(r.current_json), cacheMemo);
    const recommended = enrichCandidatePlayability(JSON.parse(r.recommended_json), cacheMemo);
    const selected = enrichCandidatePlayability(JSON.parse(r.selected_json), cacheMemo);
    const candidates = JSON.parse(r.candidates_json).map((c) =>
      enrichCandidatePlayability(c, cacheMemo)
    );
    return {
      playlistId: r.playlist_id,
      position: r.position,
      originalTrackId: r.original_track_id,
      artistName: r.artist_name,
      trackTitle: r.track_title,
      originalIsrc: r.original_isrc,
      current,
      recommended,
      selectedTrackId: r.selected_track_id,
      selected,
      candidates,
      bucket: r.bucket,
      confidence: r.confidence,
      reason: r.reason,
      resolverSource: r.resolver_source,
      userOverridden: Boolean(r.user_overridden),
      excluded: Boolean(r.excluded),
      updatedAt: r.updated_at,
    };
  });
}

const stmtGetTrackAtPos = db.prepare(
  'SELECT * FROM playlist_tracks WHERE playlist_id = ? AND position = ?'
);

export function getPlaylistTrack(playlistId, position) {
  const r = stmtGetTrackAtPos.get(String(playlistId), Number(position));
  if (!r) return null;
  const cacheMemo = new Map();
  return {
    playlistId: r.playlist_id,
    position: r.position,
    originalTrackId: r.original_track_id,
    artistName: r.artist_name,
    trackTitle: r.track_title,
    originalIsrc: r.original_isrc,
    current: enrichCandidatePlayability(JSON.parse(r.current_json), cacheMemo),
    recommended: enrichCandidatePlayability(JSON.parse(r.recommended_json), cacheMemo),
    selectedTrackId: r.selected_track_id,
    selected: enrichCandidatePlayability(JSON.parse(r.selected_json), cacheMemo),
    candidates: JSON.parse(r.candidates_json).map((c) => enrichCandidatePlayability(c, cacheMemo)),
    bucket: r.bucket,
    confidence: r.confidence,
    reason: r.reason,
    resolverSource: r.resolver_source,
    userOverridden: Boolean(r.user_overridden),
    excluded: Boolean(r.excluded),
    updatedAt: r.updated_at,
  };
}

const stmtUpdateCandidates = db.prepare(`
  UPDATE playlist_tracks
  SET candidates_json = ?, updated_at = ?
  WHERE playlist_id = ? AND position = ?
`);

export function mergeTrackCandidates(playlistId, position, newCandidates = [], { selectTrackId = null } = {}) {
  const row = stmtGetTrackAtPos.get(String(playlistId), Number(position));
  if (!row) return null;

  const existing = JSON.parse(row.candidates_json);
  const byId = new Map(existing.map((c) => [String(c.trackId), c]));
  const added = [];

  for (const cand of newCandidates) {
    if (!cand?.trackId) continue;
    const key = String(cand.trackId);
    if (!byId.has(key)) {
      byId.set(key, cand);
      added.push(cand);
    }
  }

  // Place newly discovered candidates right at the front so the user sees them immediately
  const merged = [...added, ...existing];
  const now = Date.now();
  stmtUpdateCandidates.run(JSON.stringify(merged), now, String(playlistId), Number(position));

  let selected = JSON.parse(row.selected_json);
  if (selectTrackId !== null) {
    const chosen = merged.find((c) => String(c.trackId) === String(selectTrackId));
    if (chosen) {
      stmtSelectCandidate.run(
        String(chosen.trackId),
        JSON.stringify(chosen),
        1,
        now,
        String(playlistId),
        Number(position)
      );
      selected = chosen;
    }
  }

  return { addedCount: added.length, candidates: merged, selected };
}

const stmtSelectCandidate = db.prepare(`
  UPDATE playlist_tracks
  SET selected_track_id = ?, selected_json = ?, user_overridden = ?, updated_at = ?
  WHERE playlist_id = ? AND position = ?
`);

export function selectTrackCandidate(playlistId, position, trackId, userOverridden = true) {
  const row = stmtGetTrackAtPos.get(String(playlistId), Number(position));
  if (!row) return null;

  const candidates = JSON.parse(row.candidates_json);
  const current = JSON.parse(row.current_json);
  const chosen =
    candidates.find((c) => String(c.trackId) === String(trackId)) ||
    (String(current.trackId) === String(trackId) ? current : null);

  if (!chosen) return null;

  stmtSelectCandidate.run(
    String(chosen.trackId),
    JSON.stringify(chosen),
    userOverridden ? 1 : 0,
    Date.now(),
    String(playlistId),
    Number(position)
  );
  return chosen;
}

export function bulkApplyBucket(playlistId, bucket, mode) {
  const tracks = getPlaylistTracks(playlistId);
  let updated = 0;
  for (const t of tracks) {
    if (bucket && t.bucket !== bucket) continue;
    const target = mode === 'recommended' ? t.recommended : t.current;
    stmtSelectCandidate.run(
      String(target.trackId),
      JSON.stringify(target),
      1,
      Date.now(),
      String(playlistId),
      t.position
    );
    updated++;
  }
  return updated;
}

const stmtSetExcluded = db.prepare(`
  UPDATE playlist_tracks
  SET excluded = ?, updated_at = ?
  WHERE playlist_id = ? AND position = ?
`);

export function setTrackExcluded(playlistId, position, excluded) {
  const row = stmtGetTrackAtPos.get(String(playlistId), Number(position));
  if (!row) return null;
  stmtSetExcluded.run(excluded ? 1 : 0, Date.now(), String(playlistId), Number(position));
  return { position: Number(position), excluded: Boolean(excluded) };
}

export function bulkSetExcluded(playlistId, positions = [], excluded = true) {
  let updated = 0;
  const now = Date.now();
  for (const pos of positions) {
    const res = stmtSetExcluded.run(excluded ? 1 : 0, now, String(playlistId), Number(pos));
    if (res.changes > 0) updated++;
  }
  return updated;
}

function normAlbumKey(str) {
  return String(str || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function bulkRepairStaleTracks(playlistId, mode = 'same_album') {
  const tracks = getPlaylistTracks(playlistId);
  let updated = 0;
  const now = Date.now();

  for (const t of tracks) {
    if (t.excluded) continue;
    if (t.selected?.readable !== false) continue;

    const playableAlts = (t.candidates || []).filter(
      (c) =>
        String(c.trackId) !== String(t.selectedTrackId) &&
        c.readable !== false &&
        !c.isNegativeId &&
        !c.variantMismatch &&
        (c.durationDiff === undefined || c.durationDiff <= 15) &&
        !c.flags?.isCompilation
    );
    if (playableAlts.length === 0) continue;

    let target = null;
    if (mode === 'same_album') {
      const curKey = normAlbumKey(t.selected?.album?.title);
      const curRemaster = Boolean(t.selected?.flags?.isRemaster);
      const curDeluxe = Boolean(t.selected?.flags?.isDeluxe);
      target =
        playableAlts.find(
          (c) =>
            normAlbumKey(c.album?.title) === curKey &&
            Boolean(c.flags?.isRemaster) === curRemaster &&
            Boolean(c.flags?.isDeluxe) === curDeluxe
        ) || null;
    } else {
      target = playableAlts.find((c) => c.flags?.isStudioAlbum) || playableAlts[0];
    }

    if (!target) continue;
    stmtSelectCandidate.run(
      String(target.trackId),
      JSON.stringify(target),
      1,
      now,
      String(playlistId),
      t.position
    );
    updated++;
  }

  return updated;
}

export function bulkApplyAlbumChoice(playlistId, opts = {}) {
  const {
    sourceAlbumId = '',
    sourceAlbumTitle = '',
    artistName = '',
    targetMode = 'album',
    targetAlbumId = '',
    targetAlbumTitle = '',
    targetIsRemaster = false,
    targetIsDeluxe = false,
    excludePosition = null,
  } = opts;

  const srcIdStr = String(sourceAlbumId || '');
  const srcTitleKey = normAlbumKey(sourceAlbumTitle);
  const artistKey = normAlbumKey(artistName);
  const tgtIdStr = String(targetAlbumId || '');
  const tgtTitleKey = normAlbumKey(targetAlbumTitle);

  const tracks = getPlaylistTracks(playlistId);
  const now = Date.now();
  const positions = [];

  for (const t of tracks) {
    if (t.excluded) continue;
    if (excludePosition !== null && Number(t.position) === Number(excludePosition)) continue;

    const curAlbId = String(t.current?.album?.id || '');
    const curAlbKey = normAlbumKey(t.current?.album?.title);
    const trackArtistKey = normAlbumKey(t.artistName);

    const matchesSource =
      (srcIdStr && curAlbId === srcIdStr) ||
      (srcTitleKey &&
        curAlbKey === srcTitleKey &&
        (!artistKey || trackArtistKey === artistKey));
    if (!matchesSource) continue;

    let chosen = null;
    if (targetMode === 'original') {
      if (String(t.selectedTrackId) === String(t.originalTrackId)) continue;
      // Never accidentally downgrade a playable selection back to a stale/unplayable original in bulk
      if (t.selected?.readable !== false && t.current?.readable === false) continue;
      chosen = t.current;
    } else {
      const safePool = (t.candidates || []).filter(
        (c) =>
          c.readable !== false &&
          !c.isNegativeId &&
          !c.variantMismatch &&
          (c.durationDiff === undefined || c.durationDiff <= 15)
      );

      chosen =
        (tgtIdStr && safePool.find((c) => String(c.album?.id) === tgtIdStr)) ||
        (tgtTitleKey &&
          safePool.find(
            (c) =>
              normAlbumKey(c.album?.title) === tgtTitleKey &&
              Boolean(c.flags?.isRemaster) === Boolean(targetIsRemaster) &&
              Boolean(c.flags?.isDeluxe) === Boolean(targetIsDeluxe)
          )) ||
        null;

      if (!chosen) continue;
      if (String(chosen.trackId) === String(t.selectedTrackId)) continue;
    }

    stmtSelectCandidate.run(
      String(chosen.trackId),
      JSON.stringify(chosen),
      1,
      now,
      String(playlistId),
      t.position
    );
    positions.push(t.position);
  }

  return { updated: positions.length, positions };
}

export function getCacheStats() {
  const httpCount = db.prepare('SELECT COUNT(*) AS c FROM http_cache').get()?.c || 0;
  const aiCount = db.prepare('SELECT COUNT(*) AS c FROM ai_cache').get()?.c || 0;
  const mbArtists =
    db.prepare("SELECT COUNT(*) AS c FROM http_cache WHERE cache_key LIKE 'mb:artist_rgs:%'").get()?.c || 0;
  return { httpCount, aiCount, mbArtists };
}
