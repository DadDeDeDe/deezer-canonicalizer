import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Disc3,
  ExternalLink,
  EyeOff,
  Link2,
  Loader2,
  Play,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Square,
  Wrench,
  ZoomIn,
} from 'lucide-react';

function getYear(cand) {
  const raw = cand?.mb?.firstReleaseDate || cand?.album?.releaseDate || '';
  const m = String(raw).match(/^(\d{4})/);
  return m ? m[1] : '—';
}

function formatDuration(sec) {
  if (!sec) return '';
  const m = Math.floor(sec / 60);
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function albumTags(cand, showPlayablePill = false) {
  const f = cand?.flags || {};
  const tags = [];
  if (cand?.readable === false) {
    tags.push({ text: cand?.isNegativeId ? 'Deleted ID' : 'Stale ID', cls: 'badge-red' });
  } else if (showPlayablePill) {
    tags.push({ text: 'Playable', cls: 'badge-green' });
  }
  if (f.isStudioAlbum && !f.isRemaster && !f.isDeluxe) tags.push({ text: 'Original Album', cls: 'badge-green' });
  else if (f.isStudioAlbum) tags.push({ text: 'Studio Album', cls: 'badge-blue' });
  if (f.isCompilation) tags.push({ text: 'Compilation', cls: 'badge-red' });
  if (f.isDeluxe) tags.push({ text: 'Deluxe', cls: 'badge-amber' });
  if (f.isRemaster) tags.push({ text: 'Remaster', cls: 'badge-amber' });
  if (f.isSoundtrack) tags.push({ text: 'Soundtrack', cls: 'badge-amber' });
  if (f.isSingleOrEp) tags.push({ text: 'Single / EP', cls: 'badge-gray' });
  if (f.isLiveAlbum) tags.push({ text: 'Live', cls: 'badge-gray' });
  if (cand?.variantMismatch) tags.push({ text: 'Different Version', cls: 'badge-red' });
  return tags;
}

const BUCKET_META = {
  needs_review: { label: 'Your Call', cls: 'badge-amber' },
  auto_swap: { label: 'Auto-Swap', cls: 'badge-blue' },
  already_canonical: { label: 'Canonical', cls: 'badge-green' },
  no_match_found: { label: 'No Match', cls: 'badge-gray' },
};

export default function TrackRow({
  track,
  duplicateInfo = null,
  inDuplicateGroup = false,
  albumPeerCount = 1,
  audioState = null,
  onTogglePreview,
  onSelectCandidate,
  onToggleExcluded,
  onDeepSearch,
  onAddCustomTrack,
  onJumpToDuplicates,
  onZoomCover,
}) {
  const [expanded, setExpanded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deepSearching, setDeepSearching] = useState(false);
  const [customUrl, setCustomUrl] = useState('');
  const [toolMessage, setToolMessage] = useState(null); // { type: 'info'|'error', text }

  const isExcluded = Boolean(track.excluded);
  const isUserChosen = Boolean(track.userOverridden);
  const isSwapped = String(track.selectedTrackId) !== String(track.originalTrackId);
  const selectedIsStale = track.selected?.readable === false;
  const currentWasStale = track.current?.readable === false;
  const wasRepairedToPlayable = currentWasStale && !selectedIsStale && isSwapped;

  // Find best live playable replacement if currently selected track is stale/unplayable
  const bestPlayableAlt = useMemo(() => {
    if (!selectedIsStale) return null;
    const alts = (track.candidates || []).filter(
      (c) =>
        String(c.trackId) !== String(track.selectedTrackId) &&
        c.readable !== false &&
        !c.isNegativeId &&
        !c.variantMismatch &&
        (c.durationDiff === undefined || c.durationDiff <= 15) &&
        !c.flags?.isCompilation
    );
    return alts.find((c) => c.flags?.isStudioAlbum) || alts[0] || null;
  }, [selectedIsStale, track.candidates, track.selectedTrackId]);

  const suggestedTarget =
    selectedIsStale && bestPlayableAlt && String(track.recommended.trackId) === String(track.originalTrackId)
      ? bestPlayableAlt
      : track.recommended;

  const hasSuggestedDiff =
    suggestedTarget && String(suggestedTarget.trackId) !== String(track.selectedTrackId);

  // Show the recommended option ONLY when no explicit user choice has been made.
  // Once the user explicitly picks a cover (including keeping the original or stale ID),
  // always display their selected option instead of leaving the rejected recommendation up.
  const showSuggestedOption = !isUserChosen && hasSuggestedDiff;
  const targetPreview = isSwapped ? track.selected : suggestedTarget;
  const showDiffPair = isSwapped || showSuggestedOption;
  const bucketBadge = BUCKET_META[track.bucket] || BUCKET_META.already_canonical;

  function renderPreviewButton(cand, compact = true) {
    if (!onTogglePreview || !cand?.trackId) return null;
    const idStr = String(cand.trackId);
    const isThis = audioState?.trackId === idStr;
    const isPlaying = isThis && audioState?.status === 'playing';
    const isLoading = isThis && audioState?.status === 'loading';
    const isError = isThis && audioState?.status === 'error';
    const disabled = Boolean(cand.isNegativeId);

    if (compact) {
      return (
        <button
          type="button"
          className={`preview-icon-btn ${isPlaying ? 'is-playing' : ''} ${isError ? 'is-error' : ''}`}
          disabled={disabled}
          onClick={(e) => {
            e.stopPropagation();
            onTogglePreview(cand.trackId);
          }}
          title={
            disabled
              ? 'No preview for deleted placeholder ID'
              : isError
              ? audioState.error || 'No 30s preview available'
              : isPlaying
              ? 'Stop 30s preview'
              : 'Play 30s audio preview'
          }
          aria-label={isPlaying ? 'Stop 30s audio preview' : 'Play 30s audio preview'}
        >
          {isLoading ? (
            <Loader2 size={12} className="spin" />
          ) : isPlaying ? (
            <Square size={10} fill="currentColor" />
          ) : (
            <Play size={11} fill="currentColor" style={{ marginLeft: 1 }} />
          )}
        </button>
      );
    }

    return (
      <button
        type="button"
        className={`preview-pill-btn ${isPlaying ? 'is-playing' : ''} ${isError ? 'is-error' : ''}`}
        disabled={disabled}
        onClick={(e) => {
          e.stopPropagation();
          onTogglePreview(cand.trackId);
        }}
        title={
          disabled
            ? 'No preview for deleted ID'
            : isError
            ? audioState.error || 'No 30s preview available'
            : isPlaying
            ? 'Stop 30s preview'
            : 'Play 30s audio preview'
        }
      >
        {isLoading ? (
          <>
            <Loader2 size={11} className="spin" /> Loading
          </>
        ) : isPlaying ? (
          <>
            <Square size={9} fill="currentColor" /> Stop
          </>
        ) : isError ? (
          'No Clip'
        ) : (
          <>
            <Play size={10} fill="currentColor" /> 30s
          </>
        )}
      </button>
    );
  }

  const currentPlaying =
    audioState?.trackId === String(track.current?.trackId || '') &&
    audioState?.status === 'playing';
  const targetPlaying =
    showDiffPair &&
    audioState?.trackId === String(targetPreview?.trackId || '') &&
    audioState?.status === 'playing';

  function openZoom(primaryCand, primaryLabel, secondaryCand = null, secondaryLabel = '') {
    if (!onZoomCover || !primaryCand) return;
    onZoomCover({
      trackTitle: track.trackTitle,
      artistName: track.artistName,
      primary: { ...primaryCand, label: primaryLabel },
      secondary: secondaryCand ? { ...secondaryCand, label: secondaryLabel } : null,
      compareInitial: false,
    });
  }

  async function pick(trackId) {
    setSaving(true);
    try {
      await onSelectCandidate(track.position, trackId);
    } finally {
      setSaving(false);
    }
  }

  async function toggleExclude() {
    if (!onToggleExcluded) return;
    setSaving(true);
    try {
      await onToggleExcluded(track.position, !isExcluded);
    } finally {
      setSaving(false);
    }
  }

  async function handleDeepSearch() {
    if (!onDeepSearch) return;
    setDeepSearching(true);
    setToolMessage(null);
    try {
      const res = await onDeepSearch(track.position);
      if (res?.added > 0) {
        setToolMessage({
          type: 'info',
          text: `Found ${res.added} new release${res.added === 1 ? '' : 's'} from ${track.artistName}'s studio albums!`,
        });
      } else {
        setToolMessage({
          type: 'info',
          text: `Checked ${track.artistName}'s studio albums — no additional matches found. You can still paste any Deezer track URL on the right.`,
        });
      }
    } catch (err) {
      setToolMessage({ type: 'error', text: err.message });
    } finally {
      setDeepSearching(false);
    }
  }

  async function handleCustomSubmit(e) {
    e.preventDefault();
    if (!onAddCustomTrack || !customUrl.trim()) return;
    setSaving(true);
    setToolMessage(null);
    try {
      await onAddCustomTrack(track.position, customUrl.trim());
      setCustomUrl('');
      setToolMessage({ type: 'info', text: 'Custom Deezer track added & selected!' });
    } catch (err) {
      setToolMessage({ type: 'error', text: err.message });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className={`track-card ${isSwapped && !isExcluded ? 'is-swapped' : ''} ${
        isExcluded ? 'is-excluded' : ''
      } ${!isExcluded && selectedIsStale ? 'is-stale' : ''}`}
    >
      <div className="track-main">
        <div className="track-pos">{track.position}</div>

        <div className="track-identity">
          <div className="track-name">
            <span className={isExcluded ? 'strike-text' : ''}>{track.trackTitle}</span>
            <span className={`badge ${bucketBadge.cls}`}>{bucketBadge.label}</span>
            {!isExcluded && isUserChosen && (
              <span className="badge badge-green" title="You manually selected the album cover for this track">
                <Check size={10} /> Your Pick
              </span>
            )}
            {track.resolverSource?.startsWith('ai:') && (
              <span className="badge badge-purple" title={`Resolved by ${track.resolverSource}`}>
                <Sparkles size={10} /> AI
              </span>
            )}
            {isExcluded && (
              <span className="badge badge-gray" title="Skipped from all exports">
                <EyeOff size={10} /> Excluded
              </span>
            )}
            {!isExcluded && selectedIsStale && (
              <span
                className="badge badge-red"
                title={
                  track.selected?.isNegativeId
                    ? 'Deleted/local placeholder ID — unplayable on Deezer'
                    : 'Marked unplayable/delisted in Deezer catalog — may be greyed out in Deezer'
                }
              >
                <AlertTriangle size={10} />{' '}
                {track.selected?.isNegativeId ? 'Dead ID' : 'Stale / May Be Greyed Out'}
              </span>
            )}
            {!isExcluded && wasRepairedToPlayable && (
              <span
                className="badge badge-green"
                title="Upgraded from a stale/unplayable catalog ID to a live playable track"
              >
                <ShieldCheck size={10} /> Playable
              </span>
            )}
            {duplicateInfo && !inDuplicateGroup && (
              <button
                type="button"
                className={`badge badge-btn ${
                  duplicateInfo.isDifferentVersion
                    ? 'badge-blue'
                    : duplicateInfo.kind === 'exact_id'
                    ? 'badge-red'
                    : 'badge-amber'
                }`}
                onClick={() => onJumpToDuplicates && onJumpToDuplicates()}
                title={`Shares song with #${duplicateInfo.partnerPositions.join(', #')} — click to view in Duplicates tab`}
              >
                <Copy size={10} /> {duplicateInfo.label}
              </button>
            )}
            {duplicateInfo && inDuplicateGroup && !isExcluded && duplicateInfo.isBestKeeper && !duplicateInfo.isDifferentVersion && (
              <span className="badge badge-green" title="Best copy to keep in this duplicate group">
                Best Copy
              </span>
            )}
          </div>
          <div className="track-artist">
            {track.artistName}
            {track.current?.duration ? ` • ${formatDuration(track.current.duration)}` : ''}
          </div>
          <div className="track-reason">
            {isUserChosen && !isSwapped && selectedIsStale
              ? `Kept original version "${track.selected?.album?.title}" by your choice (marked stale/delisted in Deezer's catalog — may be greyed out).`
              : selectedIsStale && !isSwapped && bestPlayableAlt
              ? `Current Deezer ID is stale/delisted (may be greyed out). Live playable match available on "${bestPlayableAlt.album.title}".`
              : track.reason}
          </div>
        </div>

        <div className="art-diff">
          <div
            className={`album-pill ${isSwapped ? 'dimmed' : isUserChosen ? 'target' : ''} ${
              currentPlaying ? 'is-playing' : ''
            }`}
          >
            <button
              type="button"
              className="cover-zoom-btn"
              title="Click to enlarge album art"
              onClick={() =>
                openZoom(
                  track.current,
                  isSwapped
                    ? 'Original in Playlist'
                    : isUserChosen
                    ? 'Selected (Kept Original)'
                    : 'Current Cover',
                  showDiffPair ? targetPreview : null,
                  isSwapped
                    ? isUserChosen
                      ? 'Selected (Your Pick)'
                      : 'Selected Replacement'
                    : 'Suggested Cover'
                )
              }
            >
              <img
                className="album-cover"
                src={track.current?.album?.coverMedium || ''}
                alt={track.current?.album?.title}
                loading="lazy"
              />
              <span className="cover-zoom-overlay">
                <ZoomIn size={16} />
              </span>
            </button>
            <div className="album-info">
              <div className="album-label">
                {isSwapped
                  ? 'Original in Playlist'
                  : isUserChosen
                  ? 'Selected (Kept Original)'
                  : 'Current Cover'}
              </div>
              <div className="album-title" title={track.current?.album?.title}>
                {track.current?.album?.title}
              </div>
              <div className="album-meta">
                <span>{getYear(track.current)}</span>
                {track.current?.album?.nbTracks ? <span>• {track.current.album.nbTracks} trks</span> : null}
                {albumPeerCount > 1 ? (
                  <span style={{ color: '#c084fc' }} title={`${albumPeerCount} songs in this playlist come from this album`}>
                    • {albumPeerCount} songs
                  </span>
                ) : null}
                {currentWasStale ? <span style={{ color: '#fca5a5' }}>• Stale ID</span> : null}
              </div>
            </div>
            {renderPreviewButton(track.current, true)}
            {currentPlaying && (
              <div className="pill-audio-bar">
                <div
                  className="pill-audio-fill"
                  style={{ width: `${Math.round((audioState.progress || 0) * 100)}%` }}
                />
              </div>
            )}
          </div>

          {showDiffPair && (
            <>
              <ArrowRight size={18} className="diff-arrow" />
              <div className={`album-pill ${isSwapped ? 'target' : ''} ${targetPlaying ? 'is-playing' : ''}`}>
                <button
                  type="button"
                  className="cover-zoom-btn"
                  title="Click to enlarge album art"
                  onClick={() =>
                    openZoom(
                      targetPreview,
                      isSwapped ? 'Selected Replacement' : 'Suggested Cover',
                      track.current,
                      'Original in Playlist'
                    )
                  }
                >
                  <img
                    className="album-cover"
                    src={targetPreview?.album?.coverMedium || ''}
                    alt={targetPreview?.album?.title}
                    loading="lazy"
                  />
                  <span className="cover-zoom-overlay">
                    <ZoomIn size={16} />
                  </span>
                </button>
                <div className="album-info">
                  <div className="album-label">
                    {isSwapped
                      ? isUserChosen
                        ? 'Selected (Your Pick)'
                        : 'Selected Replacement'
                      : selectedIsStale && bestPlayableAlt
                      ? 'Playable Replacement'
                      : 'Suggested Cover'}
                  </div>
                  <div className="album-title" title={targetPreview?.album?.title}>
                    {targetPreview?.album?.title}
                  </div>
                  <div className="album-meta">
                    <span>{getYear(targetPreview)}</span>
                    {targetPreview?.album?.nbTracks ? (
                      <span>• {targetPreview.album.nbTracks} trks</span>
                    ) : null}
                    {currentWasStale && targetPreview?.readable !== false ? (
                      <span style={{ color: '#6ee7b7' }}>• Playable</span>
                    ) : null}
                  </div>
                </div>
                {renderPreviewButton(targetPreview, true)}
                {targetPlaying && (
                  <div className="pill-audio-bar">
                    <div
                      className="pill-audio-fill"
                      style={{ width: `${Math.round((audioState.progress || 0) * 100)}%` }}
                    />
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="track-actions">
          {!isExcluded && showSuggestedOption && (
            <button
              className="btn btn-primary btn-sm"
              disabled={saving}
              onClick={() => pick(suggestedTarget.trackId)}
              title={
                selectedIsStale
                  ? 'Swap to live playable Deezer track ID'
                  : 'Use recommended album cover'
              }
            >
              {selectedIsStale ? (
                <>
                  <Wrench size={13} /> Repair ID
                </>
              ) : (
                <>
                  <Check size={14} /> Use Suggested
                </>
              )}
            </button>
          )}
          {!isExcluded && isSwapped && (
            <button
              className="btn btn-secondary btn-sm"
              disabled={saving}
              onClick={() => pick(track.originalTrackId)}
              title="Keep original album from playlist"
            >
              <RotateCcw size={13} /> Revert
            </button>
          )}
          <button
            className="btn btn-secondary btn-sm"
            onClick={() => setExpanded((e) => !e)}
          >
            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            Covers ({track.candidates.length})
          </button>
          {onToggleExcluded && (
            <button
              className={`btn btn-sm ${isExcluded ? 'btn-green' : 'btn-ghost'}`}
              disabled={saving}
              onClick={toggleExclude}
              title={
                isExcluded
                  ? 'Restore track back into export'
                  : 'Exclude this track from export (useful for removing duplicates)'
              }
            >
              {isExcluded ? (
                <>
                  <RotateCcw size={13} /> Restore
                </>
              ) : (
                <>
                  <EyeOff size={13} /> {inDuplicateGroup ? 'Exclude' : ''}
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {expanded && (
        <div className="picker-drawer">
          <div className="picker-header">
            <span>
              Click any Deezer release below to select its album art for{' '}
              <strong>{track.trackTitle}</strong>:
            </span>
            <span>{track.candidates.length} available releases found on Deezer</span>
          </div>
          <div className="cover-grid">
            {track.candidates.map((cand) => {
              const isSelected = String(cand.trackId) === String(track.selectedTrackId);
              const tags = albumTags(cand, currentWasStale);
              return (
                <div
                  key={`${cand.album.id}-${cand.trackId}`}
                  className={`cover-card ${isSelected ? 'selected' : ''} ${
                    cand.readable === false ? 'cover-card-stale' : ''
                  }`}
                  onClick={() => pick(cand.trackId)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      pick(cand.trackId);
                    }
                  }}
                >
                  <div className="cover-card-img-wrap">
                    <img
                      className="cover-card-img"
                      src={cand.album.coverBig || cand.album.coverMedium}
                      alt={cand.album.title}
                      loading="lazy"
                    />
                    <button
                      type="button"
                      className="cover-card-zoom"
                      title="Enlarge cover art"
                      onClick={(e) => {
                        e.stopPropagation();
                        openZoom(
                          cand,
                          cand.isCurrent ? 'In Playlist' : 'Candidate Release',
                          !cand.isCurrent ? track.current : null,
                          'Original in Playlist'
                        );
                      }}
                    >
                      <ZoomIn size={13} />
                    </button>
                    {isSelected && (
                      <span className="cover-card-check">
                        <Check size={11} /> Selected
                      </span>
                    )}
                  </div>
                  <div className="cover-card-title" title={cand.album.title}>
                    {cand.album.title}
                  </div>
                  <div className="cover-card-meta">
                    <span>{getYear(cand)}</span>
                    {cand.album.nbTracks ? <span>• {cand.album.nbTracks} tracks</span> : null}
                    {cand.isCurrent && <span>• In playlist</span>}
                  </div>
                  <div className="cover-card-meta">
                    {tags.slice(0, 3).map((tg) => (
                      <span key={tg.text} className={`badge ${tg.cls}`}>
                        {tg.text}
                      </span>
                    ))}
                  </div>
                  <div className="cover-card-footer">
                    {renderPreviewButton(cand, false)}
                    <a
                      href={cand.trackLink}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                    >
                      Deezer <ExternalLink size={11} />
                    </a>
                  </div>
                </div>
              );
            })}
          </div>

          {(onDeepSearch || onAddCustomTrack) && (
            <div className="picker-tools">
              {onDeepSearch && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={deepSearching || saving}
                  onClick={handleDeepSearch}
                  title="Scan this artist's Deezer studio albums directly in case track search hid the album cut"
                >
                  <Disc3 size={13} />{' '}
                  {deepSearching ? 'Searching Artist Albums...' : 'Deep Search Artist Albums'}
                </button>
              )}
              {onAddCustomTrack && (
                <form className="picker-custom-form" onSubmit={handleCustomSubmit}>
                  <input
                    className="input picker-custom-input"
                    placeholder="Missing an album? Paste a Deezer track URL or ID..."
                    value={customUrl}
                    onChange={(e) => setCustomUrl(e.target.value)}
                    disabled={saving || deepSearching}
                  />
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={saving || deepSearching || !customUrl.trim()}
                  >
                    <Link2 size={13} /> Use Link
                  </button>
                </form>
              )}
            </div>
          )}
          {toolMessage && (
            <div className={`picker-tool-msg ${toolMessage.type === 'error' ? 'is-error' : ''}`}>
              {toolMessage.text}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
