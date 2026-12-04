import { EventEmitter } from 'node:events';
import {
  getPlaylist,
  getPlaylistBackup,
  getPlaylistTracks,
  updatePlaylistStatus,
  upsertPlaylist,
  upsertPlaylistTrack,
} from './db.mjs';
import {
  fetchPlaylistFull,
  hydrateAlbum,
  hydrateTrack,
  resolvePlaylistId,
} from './deezer.mjs';
import { getArtistReleaseGroups } from './musicbrainz.mjs';
import { analyzeTrackHeuristic, findDeezerCandidates, triageEnrichedCandidates } from './matcher.mjs';
import { getActiveAiConfig, lookupCachedAiDecision, resolveBatchWithAi } from './ai-resolver.mjs';
import { getActiveRules } from './rules.mjs';

export const scanEvents = new EventEmitter();
scanEvents.setMaxListeners(50);

// Tracks active scan jobs by playlistId
const activeJobs = new Map();

export function getActiveJobState(playlistId) {
  return activeJobs.get(String(playlistId)) || null;
}

export function pauseScan(playlistId) {
  const job = activeJobs.get(String(playlistId));
  if (job) {
    job.paused = true;
    return true;
  }
  return false;
}

function emitProgress(playlistId, payload) {
  scanEvents.emit('progress', { playlistId: String(playlistId), ...payload });
}

const AI_BATCH_SIZE = 10;

async function flushAiBatch(playlistId, batchQueue, jobState) {
  if (!batchQueue.length) return;
  const cfg = getActiveAiConfig();
  if (!cfg.enabled) {
    batchQueue.length = 0;
    return;
  }

  const batch = batchQueue.splice(0, batchQueue.length);
  emitProgress(playlistId, {
    type: 'ai_batch',
    status: 'scanning',
    message: `AI (${cfg.provider}) reviewing batch of ${batch.length} tracks...`,
    processed: jobState.processed,
    total: jobState.total,
    cacheHits: jobState.cacheHits,
  });

  try {
    const rules = getActiveRules();
    const aiResults = await resolveBatchWithAi(batch, rules);
    for (const item of batch) {
      const dec = aiResults.get(item.position);
      if (!dec) continue;

      let recTrack = dec.recommended;
      if (recTrack.trackId !== item.originalTrackId && !recTrack.isrc) {
        try {
          const { data: recFull } = await hydrateTrack(recTrack.trackId);
          recTrack = { ...recTrack, isrc: recFull?.isrc || '' };
        } catch {
          // ignore non-fatal ISRC hydration error
        }
      }

      // Default selection: auto_swap applies recommended; everything else starts on recommended if auto_swap, else current for needs_review?
      // Actually: pre-selecting recommended for auto_swap AND keeping current for needs_review?
      // Wait: user said "Auto-swap obvious compilations, but flag remasters, deluxe editions, and movie soundtracks for me to choose"
      // So auto_swap -> selected = recommended; needs_review -> selected = current (until user clicks their preferred cover!)
      const defaultSelected = dec.bucket === 'auto_swap' ? recTrack : item.current;

      upsertPlaylistTrack({
        playlist_id: String(playlistId),
        position: item.position,
        original_track_id: item.originalTrackId,
        artist_name: item.artistName,
        track_title: item.trackTitle,
        original_isrc: item.originalIsrc,
        current_json: JSON.stringify(item.current),
        recommended_json: JSON.stringify(recTrack),
        selected_track_id: String(defaultSelected.trackId),
        selected_json: JSON.stringify(defaultSelected),
        candidates_json: JSON.stringify(item.candidates),
        bucket: dec.bucket,
        confidence: dec.confidence,
        reason: dec.reason,
        resolver_source: dec.resolverSource,
        user_overridden: 0,
      });

      emitProgress(playlistId, {
        type: 'track_updated',
        position: item.position,
        bucket: dec.bucket,
        resolverSource: dec.resolverSource,
      });
    }
  } catch (err) {
    emitProgress(playlistId, {
      type: 'ai_warning',
      message: `AI batch skipped (${err.message}); kept MusicBrainz + heuristic match.`,
    });
  }
}

/**
 * Start or resume scanning a Deezer playlist.
 */
export async function startPlaylistScan({ urlOrId, limit = null, resume = false }) {
  const playlistId = await resolvePlaylistId(urlOrId);

  if (activeJobs.has(playlistId)) {
    return { playlistId, alreadyRunning: true };
  }

  let playlistData = null;
  if (resume) {
    const backup = getPlaylistBackup(playlistId);
    if (backup) {
      const parsed = JSON.parse(backup);
      // If an older backup was truncated (e.g. pre-pagination 400-track cap), re-fetch the full list
      const looksTruncated = !limit && parsed.nb_tracks && parsed.tracks.length < parsed.nb_tracks;
      if (!looksTruncated) {
        playlistData = parsed;
        if (limit && playlistData.tracks.length > limit) {
          playlistData.tracks = playlistData.tracks.slice(0, limit);
        }
      }
    }
  }

  if (!playlistData) {
    playlistData = await fetchPlaylistFull(playlistId, { limit: limit || null });
  }

  const existingTracks = getPlaylistTracks(playlistId);
  const donePositions = new Set(resume ? existingTracks.map((t) => t.position) : []);

  upsertPlaylist({
    id: playlistData.id,
    source_url: urlOrId,
    title: playlistData.title,
    creator: playlistData.creator,
    picture_medium: playlistData.picture_medium,
    link: playlistData.link,
    total_tracks: playlistData.nb_tracks,
    scan_limit: limit || null,
    status: 'scanning',
    processed_count: donePositions.size,
    last_error: null,
    raw_backup_json: JSON.stringify(playlistData),
  });

  const jobState = {
    playlistId: playlistData.id,
    paused: false,
    processed: donePositions.size,
    total: playlistData.tracks.length,
    cacheHits: 0,
    currentLabel: 'Starting...',
  };
  activeJobs.set(playlistData.id, jobState);

  // Fire-and-forget async loop so HTTP POST returns immediately
  runScanLoop(playlistData, donePositions, jobState).catch((err) => {
    updatePlaylistStatus(playlistData.id, 'error', jobState.processed, err.message);
    emitProgress(playlistData.id, {
      type: 'error',
      status: 'error',
      message: err.message,
      processed: jobState.processed,
      total: jobState.total,
    });
    activeJobs.delete(playlistData.id);
  });

  return { playlistId: playlistData.id, title: playlistData.title, total: playlistData.tracks.length };
}

async function runScanLoop(playlistData, donePositions, jobState) {
  const playlistId = playlistData.id;
  const aiQueue = [];
  const aiCfg = getActiveAiConfig();

  emitProgress(playlistId, {
    type: 'started',
    status: 'scanning',
    processed: jobState.processed,
    total: jobState.total,
    message: `Scanning "${playlistData.title}" (${playlistData.tracks.length} tracks)...`,
  });

  try {
    for (let i = 0; i < playlistData.tracks.length; i++) {
      if (jobState.paused) {
        await flushAiBatch(playlistId, aiQueue, jobState);
        updatePlaylistStatus(playlistId, 'paused', jobState.processed, null);
        emitProgress(playlistId, {
          type: 'paused',
          status: 'paused',
          processed: jobState.processed,
          total: jobState.total,
          cacheHits: jobState.cacheHits,
          message: `Paused at ${jobState.processed} / ${jobState.total} tracks.`,
        });
        activeJobs.delete(playlistId);
        return;
      }

      const position = i + 1;
      if (donePositions.has(position)) continue;

      const rawTrack = playlistData.tracks[i];
      const artistName = rawTrack.artist?.name || 'Unknown Artist';
      jobState.currentLabel = `${artistName} — ${rawTrack.title}`;

      emitProgress(playlistId, {
        type: 'scanning_track',
        status: 'scanning',
        position,
        processed: jobState.processed,
        total: jobState.total,
        cacheHits: jobState.cacheHits,
        currentLabel: jobState.currentLabel,
      });

      const { data: fullTrack, fromCache: tCache } = await hydrateTrack(rawTrack.id);
      if (tCache) jobState.cacheHits++;

      const { data: fullAlbum, fromCache: aCache } = await hydrateAlbum(rawTrack.album.id);
      if (aCache) jobState.cacheHits++;

      const mbArtist = await getArtistReleaseGroups(artistName);
      if (mbArtist.fromCache) jobState.cacheHits++;

      const { candidates, cacheHits: cHits } = await findDeezerCandidates(fullTrack, fullAlbum, mbArtist);
      jobState.cacheHits += cHits;

      const rules = getActiveRules();
      const analysis = analyzeTrackHeuristic(fullTrack, candidates, mbArtist, rules);

      let recTrack = analysis.recommended;
      if (recTrack.trackId !== String(fullTrack.id)) {
        try {
          const { data: recFull, fromCache: rCache } = await hydrateTrack(recTrack.trackId);
          if (rCache) jobState.cacheHits++;
          recTrack = { ...recTrack, isrc: recFull?.isrc || '' };
        } catch {
          // non-fatal
        }
      }

      const currentWithIsrc = { ...analysis.current, isrc: fullTrack.isrc || '' };
      // Default selection: auto_swap applies recommended automatically; needs_review waits for user's call (starts on current)
      const defaultSelected = analysis.bucket === 'auto_swap' ? recTrack : currentWithIsrc;

      upsertPlaylistTrack({
        playlist_id: playlistId,
        position,
        original_track_id: String(fullTrack.id),
        artist_name: artistName,
        track_title: fullTrack.title || rawTrack.title,
        original_isrc: fullTrack.isrc || '',
        current_json: JSON.stringify(currentWithIsrc),
        recommended_json: JSON.stringify(recTrack),
        selected_track_id: String(defaultSelected.trackId),
        selected_json: JSON.stringify(defaultSelected),
        candidates_json: JSON.stringify(analysis.candidates),
        bucket: analysis.bucket,
        confidence: analysis.confidence,
        reason: analysis.reason,
        resolver_source: 'heuristic+mb',
        user_overridden: 0,
      });

      jobState.processed++;
      updatePlaylistStatus(playlistId, 'scanning', jobState.processed, null);

      emitProgress(playlistId, {
        type: 'track_done',
        status: 'scanning',
        position,
        processed: jobState.processed,
        total: jobState.total,
        cacheHits: jobState.cacheHits,
        currentLabel: jobState.currentLabel,
        bucket: analysis.bucket,
      });

      if (aiCfg.enabled && analysis.needsAi) {
        aiQueue.push({
          position,
          originalTrackId: String(fullTrack.id),
          artistName,
          trackTitle: fullTrack.title || rawTrack.title,
          originalIsrc: fullTrack.isrc || '',
          current: currentWithIsrc,
          recommended: recTrack,
          candidates: analysis.candidates,
          bucket: analysis.bucket,
          reason: analysis.reason,
        });
        if (aiQueue.length >= AI_BATCH_SIZE) {
          await flushAiBatch(playlistId, aiQueue, jobState);
        }
      }
    }

    await flushAiBatch(playlistId, aiQueue, jobState);

    updatePlaylistStatus(playlistId, 'completed', jobState.processed, null);
    emitProgress(playlistId, {
      type: 'completed',
      status: 'completed',
      processed: jobState.processed,
      total: jobState.total,
      cacheHits: jobState.cacheHits,
      message: `Finished scanning all ${jobState.processed} tracks!`,
    });
  } finally {
    activeJobs.delete(playlistId);
  }
}

/**
 * Re-run AI resolution ONLY on an already-scanned playlist (zero Deezer/MusicBrainz calls).
 */
export async function rerunAiOnPlaylist(playlistId) {
  const cfg = getActiveAiConfig();
  if (!cfg.enabled) {
    throw new Error('Configure an AI provider & API key in Settings first.');
  }
  const playlist = getPlaylist(playlistId);
  if (!playlist) throw new Error('Playlist not found.');
  if (activeJobs.has(String(playlistId))) {
    throw new Error('A scan is already running for this playlist.');
  }

  const tracks = getPlaylistTracks(playlistId);
  const candidatesForAi = tracks.filter(
    (t) =>
      !t.userOverridden &&
      (t.bucket !== 'already_canonical' ||
        t.current?.readable === false ||
        t.current?.flags?.isRemaster ||
        t.current?.flags?.isDeluxe ||
        t.current?.flags?.isSoundtrack ||
        (!t.current?.mb && t.candidates.length > 1))
  );

  const jobState = {
    playlistId: String(playlistId),
    paused: false,
    processed: 0,
    total: candidatesForAi.length,
    cacheHits: 0,
    currentLabel: `AI (${cfg.provider}) reviewing ${candidatesForAi.length} tracks...`,
  };
  activeJobs.set(String(playlistId), jobState);
  updatePlaylistStatus(playlistId, 'scanning', tracks.length, null);

  emitProgress(playlistId, {
    type: 'started',
    status: 'scanning',
    processed: 0,
    total: candidatesForAi.length,
    message: `AI (${cfg.provider}) reviewing ${candidatesForAi.length} non-trivial tracks (preserving your manual edits)...`,
  });

  (async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    try {
      for (let i = 0; i < candidatesForAi.length; i += AI_BATCH_SIZE) {
        if (jobState.paused) break;
        const slice = candidatesForAi.slice(i, i + AI_BATCH_SIZE);
        await flushAiBatch(playlistId, [...slice], jobState);
        jobState.processed = Math.min(candidatesForAi.length, i + slice.length);
        emitProgress(playlistId, {
          type: 'ai_batch',
          status: 'scanning',
          processed: jobState.processed,
          total: candidatesForAi.length,
          message: `AI (${cfg.provider}) reviewed ${jobState.processed} / ${candidatesForAi.length} tracks...`,
        });
        if (i + AI_BATCH_SIZE < candidatesForAi.length) {
          await sleep(1200);
        }
      }
      updatePlaylistStatus(playlistId, 'completed', tracks.length, null);
      emitProgress(playlistId, {
        type: 'completed',
        status: 'completed',
        processed: tracks.length,
        total: tracks.length,
        message: `AI (${cfg.provider}) finished reviewing ${candidatesForAi.length} tracks!`,
      });
    } catch (err) {
      updatePlaylistStatus(playlistId, 'error', tracks.length, err.message);
      emitProgress(playlistId, {
        type: 'error',
        status: 'error',
        message: err.message,
      });
    } finally {
      activeJobs.delete(String(playlistId));
    }
  })();

  return { queued: candidatesForAi.length, provider: cfg.provider, model: cfg.model };
}

/**
 * Instantly re-apply current Settings rules to an already-scanned playlist (zero external API calls).
 * Preserves all manually overridden (userOverridden) and excluded tracks.
 */
export function reapplyRulesToPlaylist(playlistId) {
  const playlist = getPlaylist(playlistId);
  if (!playlist) throw new Error('Playlist not found.');
  if (activeJobs.has(String(playlistId))) {
    throw new Error('Wait for the active scan to finish before re-applying rules.');
  }

  const rules = getActiveRules();
  const tracks = getPlaylistTracks(playlistId);
  let updated = 0;
  let preservedOverrides = 0;
  let aiCacheReused = 0;

  for (const t of tracks) {
    if (t.userOverridden) {
      preservedOverrides++;
      continue;
    }

    const candidates = Array.isArray(t.candidates) && t.candidates.length > 0 ? t.candidates : [t.current];
    const analysis = triageEnrichedCandidates(candidates, rules);

    let bucket = analysis.bucket;
    let confidence = analysis.confidence;
    let reason = analysis.reason;
    let recommended = analysis.recommended;
    let resolverSource = 'heuristic+mb';

    // If an AI decision is already cached for these exact rules, reuse it for free
    const cachedAi = lookupCachedAiDecision(
      {
        artistName: t.artistName,
        trackTitle: t.trackTitle,
        current: analysis.current,
        candidates: analysis.candidates,
      },
      rules
    );
    if (cachedAi) {
      // Never downgrade playable track into stale candidate
      const safeAi = !(
        analysis.current?.readable !== false &&
        cachedAi.recommended?.readable === false &&
        !cachedAi.recommended?.isCurrent
      );
      if (safeAi) {
        bucket = cachedAi.bucket;
        confidence = cachedAi.confidence;
        reason = cachedAi.reason;
        recommended = cachedAi.recommended;
        resolverSource = cachedAi.resolverSource;
        aiCacheReused++;
      }
    }

    const defaultSelected = bucket === 'auto_swap' ? recommended : analysis.current;

    upsertPlaylistTrack({
      playlist_id: String(playlistId),
      position: t.position,
      original_track_id: t.originalTrackId,
      artist_name: t.artistName,
      track_title: t.trackTitle,
      original_isrc: t.originalIsrc || '',
      current_json: JSON.stringify(analysis.current),
      recommended_json: JSON.stringify(recommended),
      selected_track_id: String(defaultSelected.trackId),
      selected_json: JSON.stringify(defaultSelected),
      candidates_json: JSON.stringify(analysis.candidates),
      bucket,
      confidence,
      reason,
      resolver_source: resolverSource,
      user_overridden: 0,
    });
    updated++;
  }

  return { ok: true, updated, preservedOverrides, aiCacheReused, rules };
}
