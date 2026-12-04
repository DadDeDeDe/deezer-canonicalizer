import React, { useMemo, useState } from 'react';
import { AlertTriangle, Check, Copy, Download, ExternalLink, SearchCheck, ShieldAlert, X } from 'lucide-react';
import { analyzeDuplicates } from '../../../shared/duplicates.mjs';

export default function ExportModal({ playlist, tracks, onClose, onJumpToTab, onOpenVerify }) {
  const [copiedId, setCopiedId] = useState(null);

  const activeTracks = useMemo(() => tracks.filter((t) => !t.excluded), [tracks]);
  const excludedCount = tracks.length - activeTracks.length;

  const allUrls = useMemo(
    () => activeTracks.map((t) => t.selected?.trackLink || `https://www.deezer.com/track/${t.selectedTrackId}`),
    [activeTracks]
  );

  const chunks = useMemo(() => {
    const out = [];
    const size = 200;
    for (let i = 0; i < allUrls.length; i += size) {
      out.push({
        index: out.length + 1,
        start: i + 1,
        end: Math.min(allUrls.length, i + size),
        text: allUrls.slice(i, i + size).join('\n'),
      });
    }
    return out;
  }, [allUrls]);

  const changedCount = useMemo(
    () => activeTracks.filter((t) => String(t.selectedTrackId) !== String(t.originalTrackId)).length,
    [activeTracks]
  );

  const dupAnalysis = useMemo(() => analyzeDuplicates(tracks), [tracks]);
  const remainingUnplayable = useMemo(
    () => activeTracks.filter((t) => t.selected?.readable === false),
    [activeTracks]
  );
  const unreviewedNeedsCall = useMemo(
    () =>
      activeTracks.filter(
        (t) =>
          t.bucket === 'needs_review' &&
          !t.userOverridden &&
          String(t.selectedTrackId) === String(t.originalTrackId)
      ),
    [activeTracks]
  );

  async function copyText(id, text) {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 2000);
  }

  const baseUrl = `/api/playlists/${encodeURIComponent(playlist.id)}/export`;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>Export Cleaned Playlist — {playlist.title}</h3>
          <button className="btn btn-ghost" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <div className="callout">
            <strong>
              Ready to export {activeTracks.length} track{activeTracks.length === 1 ? '' : 's'}
            </strong>{' '}
            ({changedCount} upgrade{changedCount === 1 ? '' : 's'}
            {excludedCount > 0 ? `, ${excludedCount} excluded` : ''}). Your original Deezer playlist
            stays completely untouched!
          </div>

          {unreviewedNeedsCall.length > 0 && (
            <div className="callout callout-amber">
              <div className="callout-row">
                <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                  <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                  <div>
                    <strong>
                      {unreviewedNeedsCall.length} track{unreviewedNeedsCall.length === 1 ? '' : 's'} in
                      "Needs Your Call" {unreviewedNeedsCall.length === 1 ? 'has' : 'have'} not been
                      changed yet
                    </strong>{' '}
                    (will export with their original album cover unless you pick one).
                  </div>
                </div>
                {onJumpToTab && (
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      onClose();
                      onJumpToTab('needs_review');
                    }}
                  >
                    Review Pending
                  </button>
                )}
              </div>
            </div>
          )}

          {remainingUnplayable.length > 0 && (
            <div className="callout callout-red">
              <div className="callout-row">
                <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                  <ShieldAlert size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                  <div>
                    <strong>
                      {remainingUnplayable.length} exported track
                      {remainingUnplayable.length === 1 ? '' : 's'} still use stale/unplayable Deezer IDs
                    </strong>{' '}
                    (may be greyed out in Deezer).
                  </div>
                </div>
                {onJumpToTab && (
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      onClose();
                      onJumpToTab('unplayable');
                    }}
                  >
                    Review Unplayable
                  </button>
                )}
              </div>
            </div>
          )}

          {dupAnalysis.exactExtraPositions.length > 0 && (
            <div className="callout callout-amber">
              <div className="callout-row">
                <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                  <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                  <div>
                    <strong>
                      {dupAnalysis.exactExtraPositions.length} exact duplicate track
                      {dupAnalysis.exactExtraPositions.length === 1 ? '' : 's'}
                    </strong>{' '}
                    still included (Soundiiz/Deezer will likely collapse them during import).
                  </div>
                </div>
                {onJumpToTab && (
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      onClose();
                      onJumpToTab('duplicates');
                    }}
                  >
                    Review Duplicates
                  </button>
                )}
              </div>
            </div>
          )}

          {dupAnalysis.soundiizRiskPairs.length > 0 && (
            <div className="callout callout-amber">
              <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginBottom: 8 }}>
                <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                <div>
                  <strong>Dual-Version Soundiiz Heads-Up ({dupAnalysis.soundiizRiskPairs.length})</strong>
                  <div style={{ fontSize: 12, marginTop: 3, opacity: 0.92 }}>
                    These kept tracks share the exact same Artist + Title across different releases.
                    Soundiiz or Deezer playlist merging sometimes skips the second copy — double-check
                    these after importing:
                  </div>
                </div>
              </div>
              <div className="risk-list">
                {dupAnalysis.soundiizRiskPairs.map((pair) => (
                  <div key={pair.groupId} className="risk-item">
                    <div className="risk-title">
                      {pair.artistName} — {pair.trackTitle}
                    </div>
                    <div className="risk-links">
                      {pair.tracks.map((t) => (
                        <a
                          key={t.position}
                          href={t.selected?.trackLink || `https://www.deezer.com/track/${t.selectedTrackId}`}
                          target="_blank"
                          rel="noreferrer"
                          className="risk-link-pill"
                        >
                          #{t.position} {t.selected?.album?.title || t.current?.album?.title}{' '}
                          <ExternalLink size={10} />
                        </a>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div>
            <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>
              1. Soundiiz Quick Paste (Recommended — Locks Exact Album Art)
            </h4>
            <p style={{ margin: '0 0 12px', fontSize: 12.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>
              Open{' '}
              <a href="https://soundiiz.com" target="_blank" rel="noreferrer">
                Soundiiz <ExternalLink size={11} />
              </a>{' '}
              → <strong>Playlists</strong> → <strong>Import Playlist</strong> →{' '}
              <strong>From Plain Text</strong>, paste the URLs below, and choose{' '}
              <strong>Deezer</strong> as the destination.
            </p>

            {chunks.length > 1 ? (
              <>
                <div style={{ fontSize: 12, color: '#fbbf24', marginBottom: 8 }}>
                  Soundiiz's free tier accepts up to 200 tracks per import — copy chunk-by-chunk, or
                  use "Copy All" if you have Soundiiz Premium:
                </div>
                <div className="chunk-grid" style={{ marginBottom: 10 }}>
                  {chunks.map((c) => (
                    <button
                      key={c.index}
                      className="btn btn-secondary"
                      onClick={() => copyText(`chunk-${c.index}`, c.text)}
                    >
                      {copiedId === `chunk-${c.index}` ? (
                        <>
                          <Check size={14} color="#34d399" /> Copied #{c.start}–{c.end}
                        </>
                      ) : (
                        <>
                          <Copy size={14} /> Copy #{c.start}–{c.end}
                        </>
                      )}
                    </button>
                  ))}
                </div>
              </>
            ) : null}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                className="btn btn-primary"
                onClick={() => copyText('all', allUrls.join('\n'))}
              >
                {copiedId === 'all' ? (
                  <>
                    <Check size={14} /> Copied All {allUrls.length} URLs!
                  </>
                ) : (
                  <>
                    <Copy size={14} /> Copy All {allUrls.length} Deezer URLs
                  </>
                )}
              </button>
              <a className="btn btn-secondary" href={`${baseUrl}/soundiiz-txt`} download>
                <Download size={14} /> Download .txt
              </a>
            </div>
          </div>

          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }}>
            <h4 style={{ margin: '0 0 10px', fontSize: 14 }}>2. Other Exports & Backups</h4>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <a className="btn btn-secondary" href={`${baseUrl}/csv`} download>
                <Download size={14} /> Enriched CSV (TuneMyMusic / Excel)
              </a>
              <a className="btn btn-secondary" href={`${baseUrl}/manual-md`} download>
                <Download size={14} /> Manual Swap Checklist ({changedCount} changed)
              </a>
              <a className="btn btn-secondary" href={`${baseUrl}/backup-json`} download>
                <Download size={14} /> Original Backup (.json)
              </a>
            </div>
          </div>
        </div>

        <div className="modal-footer">
          {onOpenVerify && (
            <button
              type="button"
              className="btn btn-green"
              style={{ marginRight: 'auto' }}
              onClick={() => {
                onClose();
                onOpenVerify();
              }}
            >
              <SearchCheck size={15} /> Done Importing? Verify in Deezer
            </button>
          )}
          <button className="btn btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
