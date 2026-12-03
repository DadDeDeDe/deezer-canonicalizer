import React, { useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  RotateCcw,
  Sparkles,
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

function albumTags(cand) {
  const f = cand?.flags || {};
  const tags = [];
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

export default function TrackRow({ track, onSelectCandidate, onZoomCover }) {
  const [expanded, setExpanded] = useState(false);
  const [saving, setSaving] = useState(false);

  const isSwapped = String(track.selectedTrackId) !== String(track.originalTrackId);
  const hasRecommendedDiff = String(track.recommended.trackId) !== String(track.originalTrackId);
  const targetPreview = isSwapped ? track.selected : track.recommended;
  const showDiffPair = isSwapped || hasRecommendedDiff;
  const bucketBadge = BUCKET_META[track.bucket] || BUCKET_META.already_canonical;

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

  return (
    <div className={`track-card ${isSwapped ? 'is-swapped' : ''}`}>
      <div className="track-main">
        <div className="track-pos">{track.position}</div>

        <div className="track-identity">
          <div className="track-name">
            <span>{track.trackTitle}</span>
            <span className={`badge ${bucketBadge.cls}`}>{bucketBadge.label}</span>
            {track.resolverSource?.startsWith('ai:') && (
              <span className="badge badge-purple" title={`Resolved by ${track.resolverSource}`}>
                <Sparkles size={10} /> AI
              </span>
            )}
          </div>
          <div className="track-artist">
            {track.artistName}
            {track.current?.duration ? ` • ${formatDuration(track.current.duration)}` : ''}
          </div>
          <div className="track-reason">{track.reason}</div>
        </div>

        <div className="art-diff">
          <div className={`album-pill ${isSwapped ? 'dimmed' : ''}`}>
            <button
              type="button"
              className="cover-zoom-btn"
              title="Click to enlarge album art"
              onClick={() =>
                openZoom(
                  track.current,
                  isSwapped ? 'Original in Playlist' : 'Current Cover',
                  showDiffPair ? targetPreview : null,
                  isSwapped ? 'Selected Replacement' : 'Suggested Cover'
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
              <div className="album-label">{isSwapped ? 'Original in Playlist' : 'Current Cover'}</div>
              <div className="album-title" title={track.current?.album?.title}>
                {track.current?.album?.title}
              </div>
              <div className="album-meta">
                <span>{getYear(track.current)}</span>
                {track.current?.album?.nbTracks ? <span>• {track.current.album.nbTracks} trks</span> : null}
              </div>
            </div>
          </div>

          {showDiffPair && (
            <>
              <ArrowRight size={18} className="diff-arrow" />
              <div className={`album-pill ${isSwapped ? 'target' : ''}`}>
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
                    {isSwapped ? 'Selected Replacement' : 'Suggested Cover'}
                  </div>
                  <div className="album-title" title={targetPreview?.album?.title}>
                    {targetPreview?.album?.title}
                  </div>
                  <div className="album-meta">
                    <span>{getYear(targetPreview)}</span>
                    {targetPreview?.album?.nbTracks ? (
                      <span>• {targetPreview.album.nbTracks} trks</span>
                    ) : null}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>

        <div className="track-actions">
          {!isSwapped && hasRecommendedDiff && (
            <button
              className="btn btn-primary btn-sm"
              disabled={saving}
              onClick={() => pick(track.recommended.trackId)}
              title="Use recommended album cover"
            >
              <Check size={14} /> Use Suggested
            </button>
          )}
          {isSwapped && (
            <button
              className="btn btn-secondary btn-sm"
              disabled={saving}
              onClick={() => pick(track.originalTrackId)}
              title="Keep original album from playlist"
            >
              <RotateCcw size={13} /> Revert
            </button>
          )}
          {track.candidates.length > 1 && (
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => setExpanded((e) => !e)}
            >
              {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              Covers ({track.candidates.length})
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
              const tags = albumTags(cand);
              return (
                <div
                  key={`${cand.album.id}-${cand.trackId}`}
                  className={`cover-card ${isSelected ? 'selected' : ''}`}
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
                    {tags.slice(0, 2).map((tg) => (
                      <span key={tg.text} className={`badge ${tg.cls}`}>
                        {tg.text}
                      </span>
                    ))}
                  </div>
                  <a
                    href={cand.trackLink}
                    target="_blank"
                    rel="noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                  >
                    Open in Deezer <ExternalLink size={11} />
                  </a>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
