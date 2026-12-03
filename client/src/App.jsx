import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCheck,
  Database,
  Disc3,
  Download,
  ExternalLink,
  Pause,
  Play,
  RotateCcw,
  Search,
  Settings,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { api } from './api.js';
import TrackRow from './components/TrackRow.jsx';
import ExportModal from './components/ExportModal.jsx';
import SettingsModal from './components/SettingsModal.jsx';
import CoverLightbox from './components/CoverLightbox.jsx';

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
  const [showSettings, setShowSettings] = useState(false);
  const [lightbox, setLightbox] = useState(null);

  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;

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
    setSelectedId(id);
    setLiveProgress(null);
    setSearchQuery('');
    await loadPlaylistDetail(id, true);
  }

  async function handleDeletePlaylist(e, id) {
    e.stopPropagation();
    await api.deletePlaylist(id);
    if (selectedId === id) {
      setSelectedId(null);
      setActivePlaylist(null);
      setTracks([]);
    }
    await refreshPlaylists();
  }

  async function handleSelectCandidate(position, trackId) {
    if (!activePlaylist) return;
    const res = await api.selectCandidate(activePlaylist.id, position, trackId);
    setTracks((prev) =>
      prev.map((t) =>
        t.position === position
          ? { ...t, selectedTrackId: res.selected.trackId, selected: res.selected, userOverridden: true }
          : t
      )
    );
    refreshPlaylists();
  }

  async function handleBulk(bucket, mode) {
    if (!activePlaylist) return;
    await api.bulkApply(activePlaylist.id, bucket, mode);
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

  // Bucket counts
  const counts = useMemo(() => {
    let needs_review = 0;
    let auto_swap = 0;
    let already_canonical = 0;
    let no_match_found = 0;
    let changed = 0;
    for (const t of tracks) {
      if (t.bucket === 'needs_review') needs_review++;
      else if (t.bucket === 'auto_swap') auto_swap++;
      else if (t.bucket === 'already_canonical') already_canonical++;
      else if (t.bucket === 'no_match_found') no_match_found++;
      if (String(t.selectedTrackId) !== String(t.originalTrackId)) changed++;
    }
    return { needs_review, auto_swap, already_canonical, no_match_found, changed, all: tracks.length };
  }, [tracks]);

  const filteredTracks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tracks.filter((t) => {
      if (activeTab === 'changed' && String(t.selectedTrackId) === String(t.originalTrackId)) return false;
      if (activeTab !== 'all' && activeTab !== 'changed' && t.bucket !== activeTab) return false;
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
            title="AI Resolver Settings"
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

                  <button
                    className="btn btn-primary"
                    disabled={tracks.length === 0}
                    onClick={() => setShowExport(true)}
                  >
                    <Download size={15} /> Export ({counts.changed} Swaps)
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
              {filteredTracks.length === 0 ? (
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
                    : 'No tracks match this tab/filter.'}
                </div>
              ) : (
                filteredTracks.map((track) => (
                  <TrackRow
                    key={`${track.playlistId}-${track.position}`}
                    track={track}
                    onSelectCandidate={handleSelectCandidate}
                    onZoomCover={setLightbox}
                  />
                ))
              )}
            </div>
          </>
        )}
      </main>

      {showExport && activePlaylist && (
        <ExportModal
          playlist={activePlaylist}
          tracks={tracks}
          onClose={() => setShowExport(false)}
        />
      )}

      {showSettings && (
        <SettingsModal
          onClose={() => setShowSettings(false)}
          onSaved={(ai) => setAiStatus(ai)}
        />
      )}

      {lightbox && (
        <CoverLightbox lightbox={lightbox} onClose={() => setLightbox(null)} />
      )}
    </div>
  );
}
