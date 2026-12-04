import React, { useEffect, useState } from 'react';
import { Columns2, ExternalLink, Loader2, Maximize2, Play, Square, X } from 'lucide-react';

export function getHighResCover(album) {
  const src = album?.coverBig || album?.coverMedium || '';
  if (!src) return '';
  return src.replace(/\/(250x250|500x500)-/, '/1000x1000-');
}

function getYear(cand) {
  const raw = cand?.mb?.firstReleaseDate || cand?.album?.releaseDate || '';
  const m = String(raw).match(/^(\d{4})/);
  return m ? m[1] : '—';
}

export default function CoverLightbox({ lightbox, audioState, onTogglePreview, onClose }) {
  const [compareMode, setCompareMode] = useState(Boolean(lightbox?.compareInitial));

  useEffect(() => {
    setCompareMode(Boolean(lightbox?.compareInitial));
  }, [lightbox]);

  useEffect(() => {
    function onKey(e) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (!lightbox?.primary) return null;

  const { primary, secondary, trackTitle, artistName } = lightbox;
  const canCompare = Boolean(secondary && secondary.album?.id !== primary.album?.id);

  function renderPanel(cand, label) {
    const hiRes = getHighResCover(cand.album);
    const fallback = cand.album?.coverBig || cand.album?.coverMedium || '';
    const idStr = String(cand.trackId || '');
    const isThisAudio = audioState?.trackId === idStr;
    const isPlaying = isThisAudio && audioState?.status === 'playing';
    const isLoading = isThisAudio && audioState?.status === 'loading';
    const isError = isThisAudio && audioState?.status === 'error';
    const canPreview = Boolean(onTogglePreview && cand.trackId && !cand.isNegativeId);

    return (
      <div className="lightbox-panel">
        {label && <div className="lightbox-label">{label}</div>}
        <div className="lightbox-img-frame">
          <img
            src={hiRes}
            onError={(e) => {
              if (e.currentTarget.src !== fallback && fallback) {
                e.currentTarget.src = fallback;
              }
            }}
            alt={cand.album?.title || 'Album cover'}
            className="lightbox-img"
          />
        </div>
        <div className="lightbox-caption">
          <div className="lightbox-album-title">{cand.album?.title}</div>
          <div className="lightbox-meta">
            <span>{artistName}</span>
            <span>•</span>
            <span>{getYear(cand)}</span>
            {cand.album?.nbTracks ? (
              <>
                <span>•</span>
                <span>{cand.album.nbTracks} tracks</span>
              </>
            ) : null}
            {cand.trackLink && (
              <>
                <span>•</span>
                <a href={cand.trackLink} target="_blank" rel="noreferrer">
                  Deezer <ExternalLink size={11} />
                </a>
              </>
            )}
          </div>
          {canPreview && (
            <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5 }}>
              <button
                type="button"
                className={`btn btn-sm ${isPlaying ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => onTogglePreview(cand.trackId)}
              >
                {isLoading ? (
                  <>
                    <Loader2 size={13} className="spin" /> Loading Preview...
                  </>
                ) : isPlaying ? (
                  <>
                    <Square size={11} fill="currentColor" /> Stop 30s Preview
                  </>
                ) : (
                  <>
                    <Play size={12} fill="currentColor" /> Preview 30s Clip
                  </>
                )}
              </button>
              {isPlaying && (
                <div className="preview-progress-bar" style={{ width: 170 }}>
                  <div
                    className="preview-progress-fill"
                    style={{ width: `${Math.round((audioState.progress || 0) * 100)}%` }}
                  />
                </div>
              )}
              {isError && (
                <span style={{ fontSize: 11, color: '#fca5a5' }}>
                  {audioState.error || 'No 30s preview available'}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className={`lightbox-dialog ${compareMode && canCompare ? 'is-compare' : ''}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="lightbox-header">
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 14, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {trackTitle}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{artistName}</div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {canCompare && (
              <button
                className={`btn btn-sm ${compareMode ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setCompareMode((m) => !m)}
              >
                {compareMode ? <Maximize2 size={13} /> : <Columns2 size={13} />}
                {compareMode ? 'Single View' : 'Compare Side-by-Side'}
              </button>
            )}
            <button className="btn btn-ghost" onClick={onClose} title="Close (Esc)">
              <X size={18} />
            </button>
          </div>
        </div>

        <div className={`lightbox-body ${compareMode && canCompare ? 'compare-grid' : ''}`}>
          {compareMode && canCompare ? (
            <>
              {renderPanel(primary, primary.label || 'Original in Playlist')}
              {renderPanel(secondary, secondary.label || 'Replacement / Suggested')}
            </>
          ) : (
            renderPanel(primary, primary.label || '')
          )}
        </div>
      </div>
    </div>
  );
}
