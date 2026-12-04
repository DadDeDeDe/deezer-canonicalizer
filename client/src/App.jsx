import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCheck,
  Copy,
  Database,
  Disc3,
  Download,
  ExternalLink,
  EyeOff,
  Layers,
  Pause,
  Play,
  RotateCcw,
  Search,
  SearchCheck,
  Settings,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { api } from './api.js';
import { analyzeDuplicates, normalizeText } from '../../shared/duplicates.mjs';
import TrackRow from './components/TrackRow.jsx';
import ExportModal from './components/ExportModal.jsx';
import SettingsModal from './components/SettingsModal.jsx';
import CoverLightbox from './components/CoverLightbox.jsx';
import VerifyImportModal from './components/VerifyImportModal.jsx';

export default function App() {
  const [playlists, setPlaylists] = useState([]);
  const [cacheStats, setCacheStats] = useState({ httpCount: 0, aiCount: 0, mbArtists: 0 });
  const [aiStatus, setAiStatus] = useState({ enabled: false, provider: 'none', model: '' });

  const [selectedId, setSelectedId] = useState(null);
  const [activePlaylist, setActivePlaylist] = useState(null);
  const [tracks, setTracks] = useState([]);
  const [liveProgress, setLiveProgress] = useState(null);

  const [urlInput, setUrlInput] = useState('');
  const [scanMode, setScanMode] = useState('full'); // 'full' | 'sample25'
  const [scanError, setScanError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [activeTab, setActiveTab] = useState('needs_review');
  const [searchQuery, setSearchQuery] = useState('');
  const [showExport, setShowExport] = useState(false);
  const [showVerify, setShowVerify] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [lightbox, setLightbox] = useState(null);

  // Album-level bulk prompt & toast notifications
  const [albumPrompt, setAlbumPrompt] = useState(null);
  const [applyingAlbum, setApplyingAlbum] = useState(false);
  const [toastMsg, setToastMsg] = useState('');
  const toastTimerRef = useRef(null);

  // Single global 30s audio preview player
  const audioRef = useRef(null);
  const audioReqIdRef = useRef(0);
  const audioErrTimerRef = useRef(null);
  const [audioState, setAudioState] = useState({
    trackId: null,
    status: 'idle', // 'idle' | 'loading' | 'playing' | 'error'
    progress: 0,
    error: '',
  });

  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;

  const showToast = useCallback((msg) => {
    clearTimeout(toastTimerRef.current);
    setToastMsg(msg);
    toastTimerRef.current = setTimeout(() => setToastMsg(''), 4200);
  }, []);

  const stopPreview = useCallback(() => {
    audioReqIdRef.current += 1;
    clearTimeout(audioErrTimerRef.current);
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
    }
    setAudioState({ trackId: null, status: 'idle', progress: 0, error: '' });
  }, []);

  useEffect(() => {
    return () => {
      clearTimeout(toastTimerRef.current);
      clearTimeout(audioErrTimerRef.current);
      if (audioRef.current) {
        audioRef.current.pause();
      }
    };
  }, []);

  const handleTogglePreview = useCallback(
    async (trackId) => {
      const idStr = String(trackId || '');
      if (!idStr) return;

      // Clicking the active playing/loading track stops it
      if (
        audioState.trackId === idStr &&
        (audioState.status === 'playing' || audioState.status === 'loading')
      ) {
        stopPreview();
        return;
      }

      stopPreview();
      const reqId = ++audioReqIdRef.current;
      setAudioState({ trackId: idStr, status: 'loading', progress: 0, error: '' });

      try {
        const res = await api.getTrackPreview(idStr);
        if (reqId !== audioReqIdRef.current) return;

        if (!res?.available || !res?.previewUrl) {
          setAudioState({
            trackId: idStr,
            status: 'error',
            progress: 0,
            error: res?.reason || 'No 30s preview available',
          });
          audioErrTimerRef.current = setTimeout(() => {
            setAudioState((prev) =>
              prev.trackId === idStr && prev.status === 'error'
                ? { trackId: null, status: 'idle', progress: 0, error: '' }
                : prev
            );
          }, 2600);
          return;
        }

        if (!audioRef.current) {
          audioRef.current = new Audio();
        }
        const audio = audioRef.current;
        audio.onended = () => {
          if (reqId === audioReqIdRef.current) {
            setAudioState({ trackId: null, status: 'idle', progress: 0, error: '' });
          }
        };
        audio.ontimeupdate = () => {
          if (reqId === audioReqIdRef.current && audio.duration > 0) {
            setAudioState((prev) => ({
              ...prev,
              progress: Math.min(1, audio.currentTime / audio.duration),
            }));
          }
        };
        audio.onerror = () => {
          if (reqId === audioReqIdRef.current) {
            setAudioState({
              trackId: idStr,
              status: 'error',
              progress: 0,
              error: 'Could not play preview clip',
            });
          }
        };

        audio.src = res.previewUrl;
        await audio.play();
        if (reqId === audioReqIdRef.current) {
          setAudioState({ trackId: idStr, status: 'playing', progress: 0, error: '' });
        }
      } catch (err) {
        if (reqId !== audioReqIdRef.current) return;
        setAudioState({
          trackId: idStr,
          status: 'error',
          progress: 0,
          error: err.message || 'Preview failed',
        });
      }
    },
    [audioState.trackId, audioState.status, stopPreview]
  );

  const refreshPlaylists = useCallback(async () => {
    const data = await api.listPlaylists();
    setPlaylists(data.playlists || []);
    if (data.cacheStats) setCacheStats(data.cacheStats);
  }, []);

  const loadPlaylistDetail = useCallback(async (id, autoPickTab = false) => {
    if (!id) return;
    const data = await api.getPlaylist(id);
    setActivePlaylist(data.playlist);
    setTracks(data.tracks || []);
    if (data.activeJob) {
      setLiveProgress({
        playlistId: id,
        status: 'scanning',
        processed: data.activeJob.processed,
        total: data.activeJob.total,
        cacheHits: data.activeJob.cacheHits,
        currentLabel: data.activeJob.currentLabel,
      });
    }
    if (autoPickTab) {
      const list = data.tracks || [];
      const hasReview = list.some((t) => t.bucket === 'needs_review');
      const hasSwap = list.some((t) => t.bucket === 'auto_swap');
      if (hasReview) setActiveTab('needs_review');
      else if (hasSwap) setActiveTab('auto_swap');
      else setActiveTab('all');
    }
  }, []);

  // Initial load
  useEffect(() => {
    api.getHealth().then((h) => {
      if (h.ai) setAiStatus(h.ai);
      if (h.cacheStats) setCacheStats(h.cacheStats);
    });
    refreshPlaylists().then(() => {});
  }, [refreshPlaylists]);

  // Auto-select first playlist if none selected
  useEffect(() => {
    if (!selectedId && playlists.length > 0) {
      setSelectedId(playlists[0].id);
      loadPlaylistDetail(playlists[0].id, true);
    }
  }, [playlists, selectedId, loadPlaylistDetail]);

  // SSE live updates
  useEffect(() => {
    const es = new EventSource('/api/events');
    let reloadTimer = null;

    es.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (!msg.playlistId) return;

        if (msg.playlistId === selectedIdRef.current) {
          if (msg.type === 'completed' || msg.type === 'paused' || msg.type === 'error') {
            setLiveProgress(msg.type === 'completed' ? null : msg);
            loadPlaylistDetail(msg.playlistId, false);
            refreshPlaylists();
          } else {
            setLiveProgress((prev) => ({ ...(prev || {}), ...msg }));
            if (msg.type === 'track_done' || msg.type === 'track_updated') {
              clearTimeout(reloadTimer);
              reloadTimer = setTimeout(() => {
                loadPlaylistDetail(msg.playlistId, false);
                refreshPlaylists();
              }, 600);
            }
          }
        } else if (msg.type === 'completed' || msg.type === 'started') {
          refreshPlaylists();
        }
      } catch {
        // ignore parse errors
      }
    };

    return () => {
      clearTimeout(reloadTimer);
      es.close();
    };
  }, [loadPlaylistDetail, refreshPlaylists]);

  async function handleStartScan(e) {
    e.preventDefault();
    if (!urlInput.trim()) return;
    setSubmitting(true);
    setScanError('');
    try {
      const limit = scanMode === 'sample25' ? 25 : null;
      const res = await api.startScan(urlInput.trim(), limit);
      setUrlInput('');
      setSelectedId(res.playlistId);
      setLiveProgress({
        playlistId: res.playlistId,
        status: 'scanning',
        processed: 0,
        total: res.total || 0,
        currentLabel: 'Starting scan...',
      });
      await refreshPlaylists();
      await loadPlaylistDetail(res.playlistId, false);
    } catch (err) {
      setScanError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSelectPlaylist(id) {
    stopPreview();
    setAlbumPrompt(null);
    setSelectedId(id);
    setLiveProgress(null);
    setSearchQuery('');
    await loadPlaylistDetail(id, true);
  }

  async function handleDeletePlaylist(e, id) {
    e.stopPropagation();
    await api.deletePlaylist(id);
    if (selectedId === id) {
      stopPreview();
      setAlbumPrompt(null);
      setSelectedId(null);
      setActivePlaylist(null);
      setTracks([]);
    }
    await refreshPlaylists();
  }

  function maybeOfferAlbumBulk(prevTrack, chosen) {
    if (!activePlaylist || !prevTrack || !chosen) return;
    const isRevert = String(chosen.trackId) === String(prevTrack.originalTrackId);
    const srcId = String(prevTrack.current?.album?.id || '');
    const srcTitle = prevTrack.current?.album?.title || '';
    const srcTitleKey = normalizeText(srcTitle);
    const artistKey = normalizeText(prevTrack.artistName);
    const tgtId = String(chosen.album?.id || '');
    const tgtTitle = chosen.album?.title || '';
    const tgtTitleKey = normalizeText(tgtTitle);
    const tgtRemaster = Boolean(chosen.flags?.isRemaster);
    const tgtDeluxe = Boolean(chosen.flags?.isDeluxe);

    let matchCount = 0;
    for (const t of tracks) {
      if (t.excluded || t.position === prevTrack.position) continue;
      const curAlbId = String(t.current?.album?.id || '');
      const curAlbKey = normalizeText(t.current?.album?.title);
      const matchesSource =
        (srcId && curAlbId === srcId) ||
        (srcTitleKey && curAlbKey === srcTitleKey && normalizeText(t.artistName) === artistKey);
      if (!matchesSource) continue;

      if (isRevert) {
        if (String(t.selectedTrackId) === String(t.originalTrackId)) continue;
        if (t.selected?.readable !== false && t.current?.readable === false) continue;
        matchCount++;
      } else {
        const safePool = (t.candidates || []).filter(
          (c) =>
            c.readable !== false &&
            !c.isNegativeId &&
            !c.variantMismatch &&
            (c.durationDiff === undefined || c.durationDiff <= 15)
        );
        const cand =
          (tgtId && safePool.find((c) => String(c.album?.id) === tgtId)) ||
          (tgtTitleKey &&
            safePool.find(
              (c) =>
                normalizeText(c.album?.title) === tgtTitleKey &&
                Boolean(c.flags?.isRemaster) === tgtRemaster &&
                Boolean(c.flags?.isDeluxe) === tgtDeluxe
            )) ||
          null;
        if (cand && String(cand.trackId) !== String(t.selectedTrackId)) {
          matchCount++;
        }
      }
    }

    if (matchCount > 0) {
      setAlbumPrompt({
        playlistId: activePlaylist.id,
        count: matchCount,
        artistName: prevTrack.artistName,
        sourceAlbumId: srcId,
        sourceAlbumTitle: srcTitle,
        targetMode: isRevert ? 'original' : 'album',
        targetAlbumId: tgtId,
        targetAlbumTitle: tgtTitle,
        targetCover: chosen.album?.coverMedium || '',
        targetIsRemaster: tgtRemaster,
        targetIsDeluxe: tgtDeluxe,
        excludePosition: prevTrack.position,
      });
    } else {
      setAlbumPrompt(null);
    }
  }

  async function handleApplyAlbumBulk() {
    if (!albumPrompt || !activePlaylist) return;
    setApplyingAlbum(true);
    try {
      const res = await api.bulkApplyAlbum(activePlaylist.id, albumPrompt);
      setAlbumPrompt(null);
      await loadPlaylistDetail(activePlaylist.id, false);
      await refreshPlaylists();
      if (res?.updated > 0) {
        showToast(
          albumPrompt.targetMode === 'original'
            ? `Kept original cover for ${res.updated} other ${res.updated === 1 ? 'track' : 'tracks'} from "${albumPrompt.sourceAlbumTitle}".`
            : `Applied "${albumPrompt.targetAlbumTitle}" to ${res.updated} other ${res.updated === 1 ? 'track' : 'tracks'}!`
        );
      }
    } finally {
      setApplyingAlbum(false);
    }
  }

  async function handleSelectCandidate(position, trackId) {
    if (!activePlaylist) return;
    const prevTrack = tracks.find((t) => t.position === position);
    const res = await api.selectCandidate(activePlaylist.id, position, trackId);
    setTracks((prev) =>
      prev.map((t) =>
        t.position === position
          ? { ...t, selectedTrackId: res.selected.trackId, selected: res.selected, userOverridden: true }
          : t
      )
    );
    refreshPlaylists();
    maybeOfferAlbumBulk(prevTrack, res.selected);
  }

  async function handleToggleExcluded(position, excluded) {
    if (!activePlaylist) return;
    const res = await api.setTrackExcluded(activePlaylist.id, position, excluded);
    setTracks((prev) =>
      prev.map((t) => (t.position === position ? { ...t, excluded: res.excluded } : t))
    );
    refreshPlaylists();
  }

  async function handleDeepSearch(position) {
    if (!activePlaylist) return null;
    const res = await api.deepSearchTrack(activePlaylist.id, position);
    if (res?.candidates) {
      setTracks((prev) =>
        prev.map((t) => (t.position === position ? { ...t, candidates: res.candidates } : t))
      );
    }
    return res;
  }

  async function handleAddCustomTrack(position, urlOrId) {
    if (!activePlaylist) return null;
    const prevTrack = tracks.find((t) => t.position === position);
    const res = await api.addCustomTrack(activePlaylist.id, position, urlOrId);
    if (res?.selected) {
      setTracks((prev) =>
        prev.map((t) =>
          t.position === position
            ? {
                ...t,
                candidates: res.candidates || t.candidates,
                selectedTrackId: res.selected.trackId,
                selected: res.selected,
                userOverridden: true,
              }
            : t
        )
      );
      refreshPlaylists();
      maybeOfferAlbumBulk(prevTrack, res.selected);
    }
    return res;
  }

  async function handleBulk(bucket, mode) {
    if (!activePlaylist) return;
    await api.bulkApply(activePlaylist.id, bucket, mode);
    await loadPlaylistDetail(activePlaylist.id, false);
    await refreshPlaylists();
  }

  async function handleExcludeExactDuplicates() {
    if (!activePlaylist || dupAnalysis.exactExtraPositions.length === 0) return;
    await api.bulkExclude(activePlaylist.id, dupAnalysis.exactExtraPositions, true);
    await loadPlaylistDetail(activePlaylist.id, false);
    await refreshPlaylists();
  }

  async function handleRepairStale(mode) {
    if (!activePlaylist) return;
    await api.repairStale(activePlaylist.id, mode);
    await loadPlaylistDetail(activePlaylist.id, false);
    await refreshPlaylists();
  }

  async function handleRerunAi() {
    if (!activePlaylist) return;
    try {
      await api.rerunAi(activePlaylist.id);
    } catch (err) {
      setScanError(err.message);
    }
  }

  // Duplicate analysis (live, reflects current selections & exclusions)
  const dupAnalysis = useMemo(() => analyzeDuplicates(tracks), [tracks]);

  // Count how many non-excluded tracks share each source album (for subtle multi-track album hints)
  const albumPeerCounts = useMemo(() => {
    const map = new Map();
    for (const t of tracks) {
      if (t.excluded) continue;
      const key = t.current?.album?.id
        ? `id:${t.current.album.id}`
        : `t:${normalizeText(t.artistName)}|${normalizeText(t.current?.album?.title)}`;
      map.set(key, (map.get(key) || 0) + 1);
    }
    return map;
  }, [tracks]);

  function getAlbumPeerCount(track) {
    const key = track.current?.album?.id
      ? `id:${track.current.album.id}`
      : `t:${normalizeText(track.artistName)}|${normalizeText(track.current?.album?.title)}`;
    return albumPeerCounts.get(key) || 1;
  }

  // Bucket & health counts
  const counts = useMemo(() => {
    let needs_review = 0;
    let auto_swap = 0;
    let already_canonical = 0;
    let no_match_found = 0;
    let changed = 0;
    let excluded = 0;
    let unplayable = 0;
    let sameAlbumRepairable = 0;
    let anyPlayableRepairable = 0;

    for (const t of tracks) {
      if (t.bucket === 'needs_review') needs_review++;
      else if (t.bucket === 'auto_swap') auto_swap++;
      else if (t.bucket === 'already_canonical') already_canonical++;
      else if (t.bucket === 'no_match_found') no_match_found++;

      if (t.excluded) {
        excluded++;
        continue;
      }
      if (String(t.selectedTrackId) !== String(t.originalTrackId)) changed++;

      if (t.selected?.readable === false) {
        unplayable++;
        const playableAlts = (t.candidates || []).filter(
          (c) =>
            String(c.trackId) !== String(t.selectedTrackId) &&
            c.readable !== false &&
            !c.isNegativeId &&
            !c.variantMismatch &&
            (c.durationDiff === undefined || c.durationDiff <= 15) &&
            !c.flags?.isCompilation
        );
        if (playableAlts.length > 0) {
          anyPlayableRepairable++;
          const curKey = normalizeText(t.selected?.album?.title);
          const curRemaster = Boolean(t.selected?.flags?.isRemaster);
          const curDeluxe = Boolean(t.selected?.flags?.isDeluxe);
          const sameAlb = playableAlts.some(
            (c) =>
              normalizeText(c.album?.title) === curKey &&
              Boolean(c.flags?.isRemaster) === curRemaster &&
              Boolean(c.flags?.isDeluxe) === curDeluxe
          );
          if (sameAlb) sameAlbumRepairable++;
        }
      }
    }
    return {
      needs_review,
      auto_swap,
      already_canonical,
      no_match_found,
      changed,
      excluded,
      unplayable,
      sameAlbumRepairable,
      anyPlayableRepairable,
      duplicates: dupAnalysis.summary.unresolvedGroups,
      all: tracks.length,
    };
  }, [tracks, dupAnalysis]);

  const filteredDuplicateGroups = useMemo(() => {
    if (activeTab !== 'duplicates') return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return dupAnalysis.groups;
    return dupAnalysis.groups.filter((g) =>
      g.tracks.some(
        (t) =>
          t.trackTitle.toLowerCase().includes(q) ||
          t.artistName.toLowerCase().includes(q) ||
          (t.current?.album?.title || '').toLowerCase().includes(q) ||
          (t.selected?.album?.title || '').toLowerCase().includes(q)
      )
    );
  }, [activeTab, dupAnalysis.groups, searchQuery]);

  const filteredTracks = useMemo(() => {
    if (activeTab === 'duplicates') return [];
    const q = searchQuery.trim().toLowerCase();
    return tracks.filter((t) => {
      if (activeTab === 'changed') {
        if (t.excluded || String(t.selectedTrackId) === String(t.originalTrackId)) return false;
      } else if (activeTab === 'unplayable') {
        if (t.excluded || t.selected?.readable !== false) return false;
      } else if (activeTab !== 'all' && t.bucket !== activeTab) {
        return false;
      }
      if (!q) return true;
      return (
        t.trackTitle.toLowerCase().includes(q) ||
        t.artistName.toLowerCase().includes(q) ||
        (t.current?.album?.title || '').toLowerCase().includes(q) ||
        (t.selected?.album?.title || '').toLowerCase().includes(q) ||
        (t.recommended?.album?.title || '').toLowerCase().includes(q)
      );
    });
  }, [tracks, activeTab, searchQuery]);

  const isScanning =
    activePlaylist &&
    (activePlaylist.status === 'scanning' ||
      (liveProgress && liveProgress.playlistId === activePlaylist.id && liveProgress.status === 'scanning'));

  const isMatchingProgress = Boolean(
    liveProgress && activePlaylist && liveProgress.playlistId === activePlaylist.id
  );
  const scanProcessed = isMatchingProgress
    ? liveProgress.processed ?? tracks.length
    : activePlaylist?.processed_count ?? tracks.length;
  const scanTotal =
    isMatchingProgress && liveProgress.total
      ? liveProgress.total
      : activePlaylist?.scan_limit || activePlaylist?.total_tracks || tracks.length;
  const progressPct = scanTotal > 0 ? Math.min(100, Math.round((scanProcessed / scanTotal) * 100)) : 0;

  const isPartialSample =
    activePlaylist &&
    !isScanning &&
    activePlaylist.total_tracks > tracks.length;

  return (
    <div className="app-shell">
      {/* Sidebar */}
      <aside className="sidebar">
        <div className="sidebar-header">
          <div className="brand">
            <div className="brand-icon">
              <Disc3 size={20} />
            </div>
            <div>
              <h1>Canonicalizer</h1>
              <span>Deezer Album Art Cleaner</span>
            </div>
          </div>
          <button
            className="btn btn-secondary btn-sm"
            onClick={() => setShowSettings(true)}
            title="Settings & Canonical Rules"
          >
            <Settings size={14} />
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: 99,
                background: aiStatus.enabled ? '#10b981' : '#6c7388',
              }}
            />
          </button>
        </div>

        <form className="scan-form" onSubmit={handleStartScan}>
          <label>Scan a Public Deezer Playlist</label>
          <input
            className="input"
            placeholder="Paste Deezer playlist URL or ID..."
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            disabled={submitting}
          />
          <div className="scan-options">
            <button
              type="button"
              className={`chip-toggle ${scanMode === 'full' ? 'active' : ''}`}
              onClick={() => setScanMode('full')}
            >
              Full Playlist
            </button>
            <button
              type="button"
              className={`chip-toggle ${scanMode === 'sample25' ? 'active' : ''}`}
              onClick={() => setScanMode('sample25')}
            >
              Quick 25 Sample
            </button>
          </div>
          <button className="btn btn-primary" type="submit" disabled={submitting || !urlInput.trim()}>
            <Play size={14} /> {submitting ? 'Loading Playlist...' : 'Scan Playlist'}
          </button>
          {scanError && <div className="error-banner">{scanError}</div>}
        </form>

        <div className="playlist-list">
          {playlists.length === 0 ? (
            <div style={{ padding: '20px 10px', fontSize: 12, color: 'var(--text-dim)', textAlign: 'center' }}>
              No scanned playlists yet. Paste a public Deezer link above to start!
            </div>
          ) : (
            playlists.map((p) => (
              <div
                key={p.id}
                className={`playlist-item ${selectedId === p.id ? 'active' : ''}`}
                onClick={() => handleSelectPlaylist(p.id)}
                role="button"
                tabIndex={0}
              >
                <img className="playlist-thumb" src={p.picture_medium || ''} alt="" />
                <div className="playlist-meta">
                  <div className="playlist-title">{p.title}</div>
                  <div className="playlist-sub">
                    <span>
                      {p.scanned_tracks}/{p.total_tracks} tracks
                    </span>
                    {p.changed_count > 0 && (
                      <span style={{ color: '#c084fc', fontWeight: 600 }}>
                        • {p.changed_count} swaps
                      </span>
                    )}
                    {p.status === 'scanning' && <span style={{ color: '#60a5fa' }}>• Scanning</span>}
                    {p.status === 'paused' && <span style={{ color: '#fbbf24' }}>• Paused</span>}
                  </div>
                </div>
                <button
                  className="btn btn-ghost btn-sm"
                  onClick={(e) => handleDeletePlaylist(e, p.id)}
                  title="Remove from history"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))
          )}
        </div>

        <div className="sidebar-footer">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Database size={12} /> {cacheStats.mbArtists} artists • {cacheStats.httpCount} cached
          </span>
          <span>{aiStatus.enabled ? `AI: ${aiStatus.provider}` : 'AI: Off'}</span>
        </div>
      </aside>

      {/* Main Workspace */}
      <main className="main">
        {!activePlaylist ? (
          <div className="empty-state">
            <div className="brand-icon" style={{ width: 58, height: 58, borderRadius: 16 }}>
              <Disc3 size={30} />
            </div>
            <h2>Restore Original Album Art to Your Deezer Playlists</h2>
            <p>
              Paste any public Deezer playlist URL in the sidebar. Canonicalizer cross-checks
              Deezer's catalog against MusicBrainz (plus an optional AI resolver), auto-swaps
              obvious compilations, and lets you visually pick covers for remasters, deluxe
              editions, singles, and soundtracks.
            </p>
          </div>
        ) : (
          <>
            <header className="workspace-header">
              <div className="hero-top">
                <div className="hero-info">
                  <img
                    className="hero-cover"
                    src={activePlaylist.picture_medium || ''}
                    alt={activePlaylist.title}
                  />
                  <div>
                    <h2 className="hero-title">{activePlaylist.title}</h2>
                    <div className="hero-sub">
                      <span>by {activePlaylist.creator}</span>
                      <span>•</span>
                      <span>
                        {tracks.length} of {activePlaylist.total_tracks} tracks scanned
                      </span>
                      <span>•</span>
                      <a href={activePlaylist.link} target="_blank" rel="noreferrer">
                        Open on Deezer <ExternalLink size={11} />
                      </a>
                    </div>
                  </div>
                </div>

                <div className="hero-actions">
                  {isScanning ? (
                    <button
                      className="btn btn-amber"
                      onClick={() => api.pauseScan(activePlaylist.id)}
                    >
                      <Pause size={14} /> Pause Scan
                    </button>
                  ) : isPartialSample ? (
                    <button
                      className="btn btn-secondary"
                      onClick={() => api.resumeScan(activePlaylist.id, null)}
                    >
                      <Play size={14} /> Scan All {activePlaylist.total_tracks} Tracks
                    </button>
                  ) : null}

                  {!isScanning && aiStatus.enabled && tracks.length > 0 && (
                    <button className="btn btn-secondary" onClick={handleRerunAi}>
                      <Sparkles size={14} /> Re-run AI
                    </button>
                  )}

                  {!isScanning && tracks.length > 0 && (
                    <button
                      className="btn btn-secondary"
                      onClick={() => setShowVerify(true)}
                      title="Compare your newly imported Soundiiz playlist against your exported track list"
                    >
                      <SearchCheck size={14} /> Verify Import
                    </button>
                  )}

                  <button
                    className="btn btn-primary"
                    disabled={tracks.length === 0}
                    onClick={() => setShowExport(true)}
                  >
                    <Download size={15} /> Export ({counts.changed} Swaps
                    {counts.excluded > 0 ? ` • ${counts.excluded} Excl` : ''})
                  </button>
                </div>
              </div>

              {(isScanning || activePlaylist.status === 'paused' || activePlaylist.status === 'error') && (
                <div className="progress-banner">
                  <div className="progress-row">
                    <span>
                      {activePlaylist.status === 'error'
                        ? `Error: ${activePlaylist.last_error}`
                        : liveProgress?.message || liveProgress?.currentLabel || 'Paused — click Resume to continue'}
                    </span>
                    <span style={{ color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                      {scanProcessed} / {scanTotal} ({progressPct}%)
                      {liveProgress?.cacheHits ? ` • ${liveProgress.cacheHits} cache hits` : ''}
                    </span>
                  </div>
                  <div className="progress-track">
                    <div className="progress-fill" style={{ width: `${progressPct}%` }} />
                  </div>
                </div>
              )}
            </header>

            <div className="toolbar">
              <div className="tabs">
                <button
                  className={`tab amber ${activeTab === 'needs_review' ? 'active' : ''}`}
                  onClick={() => setActiveTab('needs_review')}
                >
                  Needs Your Call <span className="tab-count">{counts.needs_review}</span>
                </button>
                <button
                  className={`tab blue ${activeTab === 'auto_swap' ? 'active' : ''}`}
                  onClick={() => setActiveTab('auto_swap')}
                >
                  Auto-Swaps <span className="tab-count">{counts.auto_swap}</span>
                </button>
                <button
                  className={`tab red ${activeTab === 'unplayable' ? 'active' : ''}`}
                  onClick={() => setActiveTab('unplayable')}
                  title="Tracks with stale or delisted Deezer catalog IDs (may be greyed out in Deezer)"
                >
                  Unplayable <span className="tab-count">{counts.unplayable}</span>
                </button>
                <button
                  className={`tab purple ${activeTab === 'duplicates' ? 'active' : ''}`}
                  onClick={() => setActiveTab('duplicates')}
                  title="Exact duplicates, same-album duplicates, and intentional dual-version tracks"
                >
                  Duplicates <span className="tab-count">{counts.duplicates}</span>
                </button>
                <button
                  className={`tab ${activeTab === 'changed' ? 'active' : ''}`}
                  onClick={() => setActiveTab('changed')}
                >
                  Swapped <span className="tab-count">{counts.changed}</span>
                </button>
                <button
                  className={`tab green ${activeTab === 'already_canonical' ? 'active' : ''}`}
                  onClick={() => setActiveTab('already_canonical')}
                >
                  Canonical <span className="tab-count">{counts.already_canonical}</span>
                </button>
                <button
                  className={`tab ${activeTab === 'no_match_found' ? 'active' : ''}`}
                  onClick={() => setActiveTab('no_match_found')}
                >
                  No Match <span className="tab-count">{counts.no_match_found}</span>
                </button>
                <button
                  className={`tab ${activeTab === 'all' ? 'active' : ''}`}
                  onClick={() => setActiveTab('all')}
                >
                  All <span className="tab-count">{counts.all}</span>
                </button>
              </div>

              <div className="toolbar-right">
                {(activeTab === 'needs_review' || activeTab === 'auto_swap') &&
                  filteredTracks.length > 0 && (
                    <>
                      <button
                        className="btn btn-green btn-sm"
                        disabled={isScanning}
                        onClick={() => handleBulk(activeTab, 'recommended')}
                        title={
                          isScanning
                            ? 'Available once the scan finishes'
                            : 'Accept all suggested album covers in this tab'
                        }
                      >
                        <CheckCheck size={14} /> Accept All Suggested
                      </button>
                      <button
                        className="btn btn-secondary btn-sm"
                        disabled={isScanning}
                        onClick={() => handleBulk(activeTab, 'original')}
                        title={
                          isScanning
                            ? 'Available once the scan finishes'
                            : 'Keep original playlist covers for all tracks in this tab'
                        }
                      >
                        <RotateCcw size={13} /> Revert Tab
                      </button>
                    </>
                  )}
                {activeTab === 'unplayable' && counts.unplayable > 0 && (
                  <>
                    {counts.sameAlbumRepairable > 0 && (
                      <button
                        className="btn btn-green btn-sm"
                        disabled={isScanning}
                        onClick={() => handleRepairStale('same_album')}
                        title="Safely upgrade stale IDs to live playable IDs on the exact same album edition (zero cover change)"
                      >
                        <Wrench size={13} /> Repair Same-Album ({counts.sameAlbumRepairable})
                      </button>
                    )}
                    {counts.anyPlayableRepairable > counts.sameAlbumRepairable && (
                      <button
                        className="btn btn-secondary btn-sm"
                        disabled={isScanning}
                        onClick={() => handleRepairStale('best_playable')}
                        title="Repair all stale IDs that have a live playable studio/remaster match on Deezer"
                      >
                        <Wrench size={13} /> Repair All Playable ({counts.anyPlayableRepairable})
                      </button>
                    )}
                  </>
                )}
                {activeTab === 'duplicates' && dupAnalysis.exactExtraPositions.length > 0 && (
                  <button
                    className="btn btn-amber btn-sm"
                    disabled={isScanning}
                    onClick={handleExcludeExactDuplicates}
                    title="Exclude extra copies that share an identical Track ID (never removes Different Version pairs)"
                  >
                    <EyeOff size={13} /> Exclude Exact Dupes ({dupAnalysis.exactExtraPositions.length})
                  </button>
                )}
                <div className="search-box">
                  <Search size={14} />
                  <input
                    className="input"
                    placeholder="Filter artist, song, album..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                </div>
              </div>
            </div>

            <div className="track-list">
              {activeTab === 'duplicates' ? (
                filteredDuplicateGroups.length === 0 ? (
                  <div
                    style={{
                      textAlign: 'center',
                      padding: '48px 20px',
                      color: 'var(--text-dim)',
                      fontSize: 13.5,
                    }}
                  >
                    {dupAnalysis.groups.length === 0
                      ? 'No duplicate or dual-version songs detected in this playlist!'
                      : 'No duplicate groups match your search filter.'}
                  </div>
                ) : (
                  filteredDuplicateGroups.map((group) => (
                    <div key={group.id} className={`dup-group dup-group-${group.kind}`}>
                      <div className="dup-group-header">
                        <div className="dup-group-title-row">
                          <span
                            className={`badge ${
                              group.kind === 'exact_id'
                                ? 'badge-red'
                                : group.kind === 'different_version'
                                ? 'badge-blue'
                                : 'badge-amber'
                            }`}
                          >
                            <Copy size={10} /> {group.label}
                          </span>
                          <strong>
                            {group.artistName} — {group.trackTitle}
                          </strong>
                          <span className="dup-group-count">
                            {group.activeCount} active of {group.tracks.length}
                          </span>
                          {group.hasSoundiizRisk && group.activeCount >= 2 && (
                            <span
                              className="badge badge-amber"
                              title="Both kept copies share identical Artist + Title; Soundiiz/Deezer may skip the second one during import"
                            >
                              <AlertTriangle size={10} /> Soundiiz Heads-Up
                            </span>
                          )}
                        </div>
                        <div className="dup-group-desc">{group.explanation}</div>
                      </div>
                      <div className="dup-group-tracks">
                        {group.tracks.map((track) => (
                          <TrackRow
                            key={`${track.playlistId}-${track.position}`}
                            track={track}
                            duplicateInfo={dupAnalysis.byPosition.get(track.position)}
                            inDuplicateGroup
                            albumPeerCount={getAlbumPeerCount(track)}
                            audioState={audioState}
                            onTogglePreview={handleTogglePreview}
                            onSelectCandidate={handleSelectCandidate}
                            onToggleExcluded={handleToggleExcluded}
                            onDeepSearch={handleDeepSearch}
                            onAddCustomTrack={handleAddCustomTrack}
                            onZoomCover={setLightbox}
                          />
                        ))}
                      </div>
                    </div>
                  ))
                )
              ) : filteredTracks.length === 0 ? (
                <div
                  style={{
                    textAlign: 'center',
                    padding: '48px 20px',
                    color: 'var(--text-dim)',
                    fontSize: 13.5,
                  }}
                >
                  {tracks.length === 0
                    ? 'Scanning tracks — results will stream in right here...'
                    : activeTab === 'unplayable'
                    ? 'All exported tracks use live playable Deezer catalog IDs!'
                    : 'No tracks match this tab/filter.'}
                </div>
              ) : (
                filteredTracks.map((track) => (
                  <TrackRow
                    key={`${track.playlistId}-${track.position}`}
                    track={track}
                    duplicateInfo={dupAnalysis.byPosition.get(track.position)}
                    albumPeerCount={getAlbumPeerCount(track)}
                    audioState={audioState}
                    onTogglePreview={handleTogglePreview}
                    onSelectCandidate={handleSelectCandidate}
                    onToggleExcluded={handleToggleExcluded}
                    onDeepSearch={handleDeepSearch}
                    onAddCustomTrack={handleAddCustomTrack}
                    onJumpToDuplicates={() => setActiveTab('duplicates')}
                    onZoomCover={setLightbox}
                  />
                ))
              )}
            </div>

            {albumPrompt && albumPrompt.playlistId === activePlaylist.id && (
              <div className="floating-action-bar">
                {albumPrompt.targetCover && (
                  <img
                    className="floating-bar-thumb"
                    src={albumPrompt.targetCover}
                    alt={albumPrompt.targetAlbumTitle}
                  />
                )}
                <div className="floating-bar-text">
                  <div className="floating-bar-title">
                    <Layers size={14} color="#c084fc" />
                    {albumPrompt.targetMode === 'original' ? (
                      <>
                        Keep original cover for{' '}
                        <strong>
                          {albumPrompt.count} other {albumPrompt.count === 1 ? 'track' : 'tracks'}
                        </strong>{' '}
                        from &ldquo;{albumPrompt.sourceAlbumTitle}&rdquo;?
                      </>
                    ) : (
                      <>
                        Apply <strong>&ldquo;{albumPrompt.targetAlbumTitle}&rdquo;</strong> to{' '}
                        <strong>
                          {albumPrompt.count} other {albumPrompt.count === 1 ? 'track' : 'tracks'}
                        </strong>{' '}
                        from &ldquo;{albumPrompt.sourceAlbumTitle}&rdquo;?
                      </>
                    )}
                  </div>
                  <div className="floating-bar-sub">
                    Only applies to playable, matching-version tracks (skips excluded tracks).
                  </div>
                </div>
                <div className="floating-bar-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={isScanning || applyingAlbum}
                    onClick={handleApplyAlbumBulk}
                  >
                    <CheckCheck size={14} />{' '}
                    {applyingAlbum ? 'Applying...' : `Apply to All ${albumPrompt.count}`}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setAlbumPrompt(null)}
                    title="Dismiss"
                  >
                    <X size={15} />
                  </button>
                </div>
              </div>
            )}

            {toastMsg && (
              <div className="toast-banner">
                <span>{toastMsg}</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setToastMsg('')}
                  style={{ padding: 2 }}
                >
                  <X size={14} />
                </button>
              </div>
            )}
          </>
        )}
      </main>

      {showExport && activePlaylist && (
        <ExportModal
          playlist={activePlaylist}
          tracks={tracks}
          onClose={() => setShowExport(false)}
          onJumpToTab={(tab) => setActiveTab(tab)}
          onOpenVerify={() => setShowVerify(true)}
        />
      )}

      {showVerify && activePlaylist && (
        <VerifyImportModal
          playlist={activePlaylist}
          onVerified={(verifiedUrl) => {
            setActivePlaylist((prev) => (prev ? { ...prev, last_verified_url: verifiedUrl } : prev));
            refreshPlaylists();
          }}
          onClose={() => setShowVerify(false)}
        />
      )}

      {showSettings && (
        <SettingsModal
          activePlaylist={activePlaylist}
          isScanning={Boolean(isScanning)}
          onClose={() => setShowSettings(false)}
          onSaved={async ({ ai, reapplyResult }) => {
            if (ai) setAiStatus(ai);
            if (reapplyResult && activePlaylist) {
              await loadPlaylistDetail(activePlaylist.id, false);
              await refreshPlaylists();
              const keptNote =
                reapplyResult.preservedOverrides > 0
                  ? ` (preserved ${reapplyResult.preservedOverrides} manual ${
                      reapplyResult.preservedOverrides === 1 ? 'pick' : 'picks'
                    })`
                  : '';
              showToast(
                `Re-applied rules to ${reapplyResult.updated} tracks${keptNote}.`
              );
            }
          }}
        />
      )}

      {lightbox && (
        <CoverLightbox
          lightbox={lightbox}
          audioState={audioState}
          onTogglePreview={handleTogglePreview}
          onClose={() => setLightbox(null)}
        />
      )}
    </div>
  );
}
