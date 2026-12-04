import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {
  ROOT_DIR,
  bulkApplyAlbumChoice,
  bulkApplyBucket,
  bulkRepairStaleTracks,
  bulkSetExcluded,
  deletePlaylist,
  getAllSettings,
  getCacheStats,
  getPlaylist,
  getPlaylistBackup,
  getPlaylistTrack,
  getPlaylistTracks,
  listPlaylists,
  mergeTrackCandidates,
  selectTrackCandidate,
  setSetting,
  setTrackExcluded,
} from './db.mjs';
import {
  getActiveJobState,
  pauseScan,
  reapplyRulesToPlaylist,
  rerunAiOnPlaylist,
  scanEvents,
  startPlaylistScan,
} from './scanner.mjs';
import { fetchFreshTrackPreview, hydrateAlbum, hydrateTrack, resolveTrackId } from './deezer.mjs';
import { getArtistReleaseGroups } from './musicbrainz.mjs';
import {
  buildCandidateObject,
  enrichSingleCandidate,
  searchArtistDiscographyForTrack,
} from './matcher.mjs';
import { DEFAULT_MODELS, getActiveAiConfig } from './ai-resolver.mjs';
import { DEFAULT_RULES, getActiveRules, saveRules } from './rules.mjs';
import { verifyImportedPlaylist } from './verifier.mjs';
import { analyzeDuplicates } from '../shared/duplicates.mjs';

// Load optional .env file without extra dependencies
const envPath = path.join(ROOT_DIR, '.env');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (key && !(key in process.env)) process.env[key] = val;
  }
}

const PORT = Number(process.env.PORT || 3456);
const DIST_DIR = path.join(ROOT_DIR, 'client', 'dist');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 5_000_000) {
        reject(new Error('Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function csvEscape(val) {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function safeFilename(name) {
  return String(name || 'playlist')
    .replace(/[^a-z0-9\-_\s]/gi, '')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 60) || 'playlist';
}

function serveStatic(req, res, pathname) {
  if (!fs.existsSync(DIST_DIR)) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      '<h1>Deezer Canonicalizer API</h1><p>Frontend build not found yet. Run <code>npm run build</code> inside <code>client/</code>.</p>'
    );
    return;
  }

  let filePath = path.join(DIST_DIR, pathname === '/' ? 'index.html' : pathname);
  if (!filePath.startsWith(DIST_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST_DIR, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://localhost:${PORT}`);
    const pathname = urlObj.pathname;
    const method = req.method || 'GET';

    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }

    // ---- SSE Live Events ----
    if (method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });
      res.write(`data: ${JSON.stringify({ type: 'connected', ts: Date.now() })}\n\n`);

      const onProgress = (payload) => {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      };
      scanEvents.on('progress', onProgress);

      const keepAlive = setInterval(() => {
        res.write(': ping\n\n');
      }, 20000);

      req.on('close', () => {
        clearInterval(keepAlive);
        scanEvents.off('progress', onProgress);
      });
      return;
    }

    // ---- Health ----
    if (method === 'GET' && pathname === '/api/health') {
      const ai = getActiveAiConfig();
      return sendJson(res, 200, {
        ok: true,
        ai: { enabled: ai.enabled, provider: ai.provider, model: ai.model },
        rules: getActiveRules(),
        cacheStats: getCacheStats(),
      });
    }

    // ---- On-demand 30s Audio Preview ----
    const previewMatch = pathname.match(/^\/api\/tracks\/([^/]+)\/preview$/);
    if (method === 'GET' && previewMatch) {
      const trackId = decodeURIComponent(previewMatch[1]);
      const result = await fetchFreshTrackPreview(trackId);
      return sendJson(res, 200, { ok: true, trackId, ...result });
    }

    // ---- Settings ----
    if (method === 'GET' && pathname === '/api/settings') {
      const s = getAllSettings();
      const ai = getActiveAiConfig();
      const rules = getActiveRules();
      const masked = ai.apiKey
        ? `${ai.apiKey.slice(0, 4)}••••${ai.apiKey.slice(-4)}`
        : '';
      return sendJson(res, 200, {
        ai_provider: s.ai_provider || (ai.enabled ? ai.provider : 'none'),
        ai_model: s.ai_model || ai.model || '',
        has_api_key: Boolean(ai.apiKey),
        masked_api_key: masked,
        default_models: DEFAULT_MODELS,
        rules,
        default_rules: DEFAULT_RULES,
      });
    }

    if (method === 'PUT' && pathname === '/api/settings') {
      const body = await readJsonBody(req);
      if (body.ai_provider !== undefined) {
        setSetting('ai_provider', String(body.ai_provider).toLowerCase());
      }
      if (body.ai_model !== undefined) {
        setSetting('ai_model', String(body.ai_model).trim());
      }
      if (body.clear_api_key === true) {
        setSetting('ai_api_key', '');
      } else if (typeof body.ai_api_key === 'string' && body.ai_api_key.trim()) {
        setSetting('ai_api_key', body.ai_api_key.trim());
      }
      const rules = body.rules ? saveRules(body.rules) : getActiveRules();
      const ai = getActiveAiConfig();
      return sendJson(res, 200, {
        ok: true,
        ai: { enabled: ai.enabled, provider: ai.provider, model: ai.model },
        rules,
      });
    }

    // ---- Playlists List ----
    if (method === 'GET' && pathname === '/api/playlists') {
      const playlists = listPlaylists().map((p) => ({
        ...p,
        activeJob: getActiveJobState(p.id),
      }));
      return sendJson(res, 200, { playlists, cacheStats: getCacheStats() });
    }

    // ---- Start Scan ----
    if (method === 'POST' && pathname === '/api/playlists/scan') {
      const body = await readJsonBody(req);
      const limit = body.limit ? Number(body.limit) : null;
      const result = await startPlaylistScan({
        urlOrId: body.urlOrId,
        limit,
        resume: Boolean(body.resume),
      });
      return sendJson(res, 200, result);
    }

    // ---- Playlist-specific routes ----
    const playlistMatch = pathname.match(/^\/api\/playlists\/([^/]+)(?:\/(.*))?$/);
    if (playlistMatch) {
      const playlistId = decodeURIComponent(playlistMatch[1]);
      const subpath = playlistMatch[2] || '';

      if (method === 'GET' && subpath === '') {
        const playlist = getPlaylist(playlistId);
        if (!playlist) return sendJson(res, 404, { error: 'Playlist not found' });
        const tracks = getPlaylistTracks(playlistId);
        return sendJson(res, 200, {
          playlist,
          tracks,
          activeJob: getActiveJobState(playlistId),
        });
      }

      if (method === 'DELETE' && subpath === '') {
        pauseScan(playlistId);
        deletePlaylist(playlistId);
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'POST' && subpath === 'pause') {
        const paused = pauseScan(playlistId);
        return sendJson(res, 200, { ok: true, paused });
      }

      if (method === 'POST' && subpath === 'resume') {
        const playlist = getPlaylist(playlistId);
        if (!playlist) return sendJson(res, 404, { error: 'Playlist not found' });
        const body = await readJsonBody(req);
        const newLimit = body.limit !== undefined ? (body.limit ? Number(body.limit) : null) : playlist.scan_limit;
        const result = await startPlaylistScan({
          urlOrId: playlist.source_url || playlist.id,
          limit: newLimit,
          resume: true,
        });
        return sendJson(res, 200, result);
      }

      if (method === 'POST' && subpath === 'rerun-ai') {
        const result = await rerunAiOnPlaylist(playlistId);
        return sendJson(res, 200, result);
      }

      if (method === 'POST' && subpath === 'reapply-rules') {
        const result = reapplyRulesToPlaylist(playlistId);
        return sendJson(res, 200, result);
      }

      if (method === 'POST' && subpath === 'verify-import') {
        const body = await readJsonBody(req);
        const result = await verifyImportedPlaylist(playlistId, body.urlOrId);
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (method === 'POST' && subpath === 'bulk') {
        const body = await readJsonBody(req);
        const updated = bulkApplyBucket(
          playlistId,
          body.bucket || null,
          body.mode === 'original' ? 'original' : 'recommended'
        );
        return sendJson(res, 200, { ok: true, updated });
      }

      if (method === 'POST' && subpath === 'bulk-album') {
        const body = await readJsonBody(req);
        const result = bulkApplyAlbumChoice(playlistId, body);
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (method === 'POST' && subpath === 'bulk-exclude') {
        const body = await readJsonBody(req);
        const positions = Array.isArray(body.positions) ? body.positions : [];
        const updated = bulkSetExcluded(playlistId, positions, body.excluded !== false);
        return sendJson(res, 200, { ok: true, updated });
      }

      if (method === 'POST' && subpath === 'repair-stale') {
        const body = await readJsonBody(req);
        const mode = body.mode === 'best_playable' ? 'best_playable' : 'same_album';
        const updated = bulkRepairStaleTracks(playlistId, mode);
        return sendJson(res, 200, { ok: true, updated, mode });
      }

      const trackMatch = subpath.match(/^tracks\/(\d+)$/);
      if (method === 'PATCH' && trackMatch) {
        const position = Number(trackMatch[1]);
        const body = await readJsonBody(req);
        let chosen = null;
        let excludedResult = null;

        if (body.trackId !== undefined) {
          chosen = selectTrackCandidate(playlistId, position, body.trackId, true);
          if (!chosen) return sendJson(res, 404, { error: 'Track or candidate not found' });
        }
        if (typeof body.excluded === 'boolean') {
          excludedResult = setTrackExcluded(playlistId, position, body.excluded);
          if (!excludedResult) return sendJson(res, 404, { error: 'Track not found' });
        }
        if (!chosen && !excludedResult) {
          return sendJson(res, 400, { error: 'Provide trackId and/or excluded' });
        }
        return sendJson(res, 200, {
          ok: true,
          ...(chosen ? { selected: chosen } : {}),
          ...(excludedResult ? { excluded: excludedResult.excluded } : {}),
        });
      }

      const deepSearchMatch = subpath.match(/^tracks\/(\d+)\/deep-search$/);
      if (method === 'POST' && deepSearchMatch) {
        const position = Number(deepSearchMatch[1]);
        const track = getPlaylistTrack(playlistId, position);
        if (!track) return sendJson(res, 404, { error: 'Track not found' });

        let fullTrack = {
          id: track.originalTrackId,
          title: track.trackTitle,
          duration: track.current?.duration || 0,
          artist: { name: track.artistName },
        };
        try {
          const { data: hydrated } = await hydrateTrack(track.originalTrackId);
          if (hydrated?.id) fullTrack = hydrated;
        } catch {
          // fallback to minimal track object (searchArtistDiscographyForTrack will lookup artist by name)
        }

        const mbArtist = await getArtistReleaseGroups(track.artistName);
        const existingAlbumIds = new Set((track.candidates || []).map((c) => String(c.album?.id)));
        const { candidates: foundRaw } = await searchArtistDiscographyForTrack(
          fullTrack,
          existingAlbumIds,
          mbArtist,
          { maxAlbums: 28 }
        );

        const enrichedNew = foundRaw.map((c) => enrichSingleCandidate(c, fullTrack, mbArtist));
        const merged = mergeTrackCandidates(playlistId, position, enrichedNew);
        return sendJson(res, 200, {
          ok: true,
          added: merged.addedCount,
          candidates: merged.candidates,
        });
      }

      const customTrackMatch = subpath.match(/^tracks\/(\d+)\/custom-track$/);
      if (method === 'POST' && customTrackMatch) {
        const position = Number(customTrackMatch[1]);
        const track = getPlaylistTrack(playlistId, position);
        if (!track) return sendJson(res, 404, { error: 'Track not found' });

        const body = await readJsonBody(req);
        const targetTrackId = await resolveTrackId(body.urlOrId);
        const { data: customFull } = await hydrateTrack(targetTrackId);
        if (!customFull?.id || customFull?.error) {
          return sendJson(res, 400, {
            error: customFull?.error?.message || `Could not load Deezer track ${targetTrackId}`,
          });
        }
        const { data: customAlbum } = await hydrateAlbum(customFull.album?.id);
        const mbArtist = await getArtistReleaseGroups(customFull.artist?.name || track.artistName);
        const rawCand = buildCandidateObject(customFull, customAlbum, {
          isCurrent: String(customFull.id) === String(track.originalTrackId),
          fullTrack: customFull,
        });
        const enrichedCand = enrichSingleCandidate(
          rawCand,
          { title: track.trackTitle, duration: track.current?.duration || 0 },
          mbArtist
        );

        const merged = mergeTrackCandidates(playlistId, position, [enrichedCand], {
          selectTrackId: enrichedCand.trackId,
        });
        return sendJson(res, 200, {
          ok: true,
          selected: merged.selected,
          candidates: merged.candidates,
        });
      }

      const exportMatch = subpath.match(/^export\/([^/]+)$/);
      if (method === 'GET' && exportMatch) {
        const format = exportMatch[1];
        const playlist = getPlaylist(playlistId);
        if (!playlist) return sendJson(res, 404, { error: 'Playlist not found' });
        const tracks = getPlaylistTracks(playlistId);
        const exportTracks = tracks.filter((t) => !t.excluded);
        const baseName = safeFilename(playlist.title);

        if (format === 'soundiiz-txt') {
          const content = exportTracks
            .map((t) => t.selected?.trackLink || `https://www.deezer.com/track/${t.selectedTrackId}`)
            .join('\n') + '\n';
          res.writeHead(200, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Content-Disposition': `attachment; filename="${baseName}_soundiiz_urls.txt"`,
            'Access-Control-Allow-Origin': '*',
          });
          res.end(content);
          return;
        }

        if (format === 'csv') {
          const rows = [
            'Title,Artist,Album,ISRC,DeezerURL',
            ...exportTracks.map((t) =>
              [
                csvEscape(t.selected?.trackTitle || t.trackTitle),
                csvEscape(t.artistName),
                csvEscape(t.selected?.album?.title || ''),
                csvEscape(t.selected?.isrc || t.originalIsrc || ''),
                csvEscape(
                  t.selected?.trackLink || `https://www.deezer.com/track/${t.selectedTrackId}`
                ),
              ].join(',')
            ),
          ];
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="${baseName}_canonical.csv"`,
            'Access-Control-Allow-Origin': '*',
          });
          res.end(rows.join('\n') + '\n');
          return;
        }

        if (format === 'backup-json') {
          const backup = getPlaylistBackup(playlistId) || JSON.stringify({ playlist, tracks }, null, 2);
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': `attachment; filename="${baseName}_original_backup.json"`,
            'Access-Control-Allow-Origin': '*',
          });
          res.end(backup);
          return;
        }

        if (format === 'manual-md') {
          const changed = exportTracks.filter((t) => t.selectedTrackId !== t.originalTrackId);
          const excludedList = tracks.filter((t) => t.excluded);
          const { soundiizRiskPairs } = analyzeDuplicates(tracks);

          const lines = [
            `# Manual Swap Checklist: ${playlist.title}`,
            '',
            `Exported tracks: **${exportTracks.length}** of ${tracks.length} (${changed.length} upgraded, ${excludedList.length} excluded)`,
            '',
            ...changed.map(
              (t) =>
                `- [ ] **${t.artistName} — ${t.trackTitle}**  \n  Old: *${t.current.album.title}* → New: [**${t.selected.album.title}**](${t.selected.trackLink})`
            ),
            '',
          ];

          if (soundiizRiskPairs.length > 0) {
            lines.push(
              '## Dual-Version Tracks to Double-Check After Soundiiz Import',
              '',
              'These kept tracks share the exact same Artist + Title across different releases. Soundiiz or Deezer playlist merging may skip the second version—verify both made it in:',
              '',
              ...soundiizRiskPairs.flatMap((pair) => [
                `### ${pair.artistName} — ${pair.trackTitle}`,
                ...pair.tracks.map(
                  (t) =>
                    `- [ ] #${t.position}: [**${t.selected?.album?.title || t.current?.album?.title}**](${t.selected?.trackLink || `https://www.deezer.com/track/${t.selectedTrackId}`})`
                ),
                '',
              ])
            );
          }

          if (excludedList.length > 0) {
            lines.push(
              '## Excluded Tracks (Skipped from Export)',
              '',
              ...excludedList.map(
                (t) => `- #${t.position}: **${t.artistName} — ${t.trackTitle}** (*${t.selected?.album?.title || t.current?.album?.title}*)`
              ),
              ''
            );
          }

          res.writeHead(200, {
            'Content-Type': 'text/markdown; charset=utf-8',
            'Content-Disposition': `attachment; filename="${baseName}_swap_checklist.md"`,
            'Access-Control-Allow-Origin': '*',
          });
          res.end(lines.join('\n'));
          return;
        }

        return sendJson(res, 400, { error: `Unknown export format: ${format}` });
      }
    }

    if (pathname.startsWith('/api/')) {
      return sendJson(res, 404, { error: 'Not found' });
    }

    // ---- Static Frontend ----
    serveStatic(req, res, pathname);
  } catch (err) {
    console.error('[server error]', err);
    sendJson(res, 500, { error: err.message || 'Internal server error' });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`\nDeezer Canonicalizer running at http://localhost:${PORT}`);
  const ai = getActiveAiConfig();
  console.log(
    ai.enabled
      ? `AI Resolver: ENABLED (${ai.provider} / ${ai.model})`
      : 'AI Resolver: Off (using Deezer + MusicBrainz engine; configure a key anytime in Settings)'
  );
});
