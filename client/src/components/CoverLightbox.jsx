import React, { useEffect, useState } from 'react';
import { Columns2, ExternalLink, Maximize2, X } from 'lucide-react';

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

export default function CoverLightbox({ lightbox, onClose }) {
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
