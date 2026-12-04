import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  SearchCheck,
  ShieldCheck,
  X,
} from 'lucide-react';
import { api } from '../api.js';

export default function VerifyImportModal({ playlist, onVerified, onClose }) {
  const [urlInput, setUrlInput] = useState(playlist?.last_verified_url || '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [report, setReport] = useState(null);
  const [activeSection, setActiveSection] = useState('missing');
  const [copiedMissing, setCopiedMissing] = useState(false);

  async function handleVerify(e) {
    e.preventDefault();
    if (!urlInput.trim()) return;
    setLoading(true);
    setError('');
    try {
      const data = await api.verifyImport(playlist.id, urlInput.trim());
      setReport(data);

      // Auto-select the highest-priority non-empty tab
      if (data.summary.missingCount > 0) setActiveSection('missing');
      else if (data.summary.mismatchCount > 0) setActiveSection('mismatches');
      else if (data.summary.sameCoverCount > 0) setActiveSection('same_cover');
      else if (data.summary.extraCount > 0) setActiveSection('extra');
      else setActiveSection('exact');

      if (onVerified) onVerified(data.importedPlaylist?.link || urlInput.trim());
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function copyMissingUrls() {
    if (!report?.missingTracks?.length) return;
    const text = report.missingTracks.map((t) => t.trackLink).join('\n');
    await navigator.clipboard.writeText(text);
    setCopiedMissing(true);
    setTimeout(() => setCopiedMissing(false), 2200);
  }

  const s = report?.summary;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal modal-verify" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <SearchCheck size={18} color="#34d399" /> Verify Import — {playlist.title}
          </h3>
          <button className="btn btn-ghost" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <form className="verify-form" onSubmit={handleVerify}>
            <label>Newly Imported Deezer Playlist URL or ID</label>
            <div className="verify-input-row">
              <input
                className="input"
                placeholder="Paste the public Deezer URL of your imported playlist (e.g., RED(1))..."
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                disabled={loading}
              />
              <button
                type="submit"
                className="btn btn-primary"
                disabled={loading || !urlInput.trim()}
              >
                {loading ? (
                  <>
                    <Loader2 size={14} className="spin" /> Checking...
                  </>
                ) : (
                  <>
                    <ShieldCheck size={15} /> Verify Import
                  </>
                )}
              </button>
            </div>
            <small style={{ color: 'var(--text-dim)', fontSize: 11.5 }}>
              Make sure the imported playlist is temporarily set to Public in Deezer. Compares live
              Deezer tracks against your active exported list (skipping excluded tracks).
            </small>
          </form>

          {error && <div className="error-banner">{error}</div>}

          {report && s && (
            <>
              {report.samePlaylistWarning && (
                <div className="callout callout-amber">
                  <strong>Heads up:</strong> You entered the exact same playlist ID as the original{' '}
                  <strong>{playlist.title}</strong>. Paste the URL of your{' '}
                  <em>newly imported</em> playlist (e.g., <code>{playlist.title}(1)</code>) to
                  verify your Soundiiz import.
                </div>
              )}

              <div className={`verify-hero ${s.allClean ? 'is-clean' : 'has-issues'}`}>
                <div className="verify-hero-left">
                  {report.importedPlaylist.picture_medium && (
                    <img
                      className="verify-hero-thumb"
                      src={report.importedPlaylist.picture_medium}
                      alt={report.importedPlaylist.title}
                    />
                  )}
                  <div style={{ minWidth: 0 }}>
                    <div className="verify-hero-title">
                      {s.allClean ? (
                        <CheckCircle2 size={17} color="#34d399" />
                      ) : (
                        <AlertTriangle size={17} color="#fbbf24" />
                      )}
                      <span>{report.importedPlaylist.title}</span>
                      <a
                        href={report.importedPlaylist.link}
                        target="_blank"
                        rel="noreferrer"
                        style={{ fontSize: 12, fontWeight: 500, display: 'inline-flex', alignItems: 'center', gap: 3 }}
                      >
                        Deezer <ExternalLink size={11} />
                      </a>
                    </div>
                    <div className="verify-hero-sub">
                      {s.allClean ? (
                        <>
                          <strong>100% verified!</strong> All {s.expectedCount} exported tracks
                          landed with the right album cover
                          {s.upgradesExpectedCount > 0 && (
                            <>
                              {' '}
                              —{' '}
                              <strong style={{ color: '#6ee7b7' }}>
                                {s.upgradesLandedCount}/{s.upgradesExpectedCount} cover upgrades
                                intact
                              </strong>
                            </>
                          )}
                          .
                        </>
                      ) : (
                        <>
                          Found <strong>{s.importedCount}</strong> tracks in Deezer vs.{' '}
                          <strong>{s.expectedCount}</strong> exported
                          {s.excludedCount > 0 ? ` (${s.excludedCount} excluded)` : ''}.{' '}
                          {s.upgradesExpectedCount > 0 && (
                            <>
                              Cover upgrades landed:{' '}
                              <strong>
                                {s.upgradesLandedCount}/{s.upgradesExpectedCount}
                              </strong>
                              .
                            </>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Section Tabs */}
              <div className="verify-tabs">
                <button
                  type="button"
                  className={`verify-tab ${s.missingCount > 0 ? 'tone-red' : ''} ${
                    activeSection === 'missing' ? 'active' : ''
                  }`}
                  onClick={() => setActiveSection('missing')}
                >
                  Missing / Dropped <span className="tab-count">{s.missingCount}</span>
                </button>
                <button
                  type="button"
                  className={`verify-tab ${s.mismatchCount > 0 ? 'tone-amber' : ''} ${
                    activeSection === 'mismatches' ? 'active' : ''
                  }`}
                  onClick={() => setActiveSection('mismatches')}
                >
                  Cover Mismatches <span className="tab-count">{s.mismatchCount}</span>
                </button>
                <button
                  type="button"
                  className={`verify-tab tone-blue ${
                    activeSection === 'same_cover' ? 'active' : ''
                  }`}
                  onClick={() => setActiveSection('same_cover')}
                >
                  Same Cover (Alt ID) <span className="tab-count">{s.sameCoverCount}</span>
                </button>
                {s.extraCount > 0 && (
                  <button
                    type="button"
                    className={`verify-tab ${activeSection === 'extra' ? 'active' : ''}`}
                    onClick={() => setActiveSection('extra')}
                  >
                    Extra in Deezer <span className="tab-count">{s.extraCount}</span>
                  </button>
                )}
                <button
                  type="button"
                  className={`verify-tab tone-green ${activeSection === 'exact' ? 'active' : ''}`}
                  onClick={() => setActiveSection('exact')}
                >
                  Exact Matches <span className="tab-count">{s.exactCount}</span>
                </button>
              </div>

              {/* Tab Content */}
              <div className="verify-list-box">
                {activeSection === 'missing' &&
                  (report.missingTracks.length === 0 ? (
                    <div className="verify-empty">
                      <CheckCircle2 size={18} color="#34d399" /> Zero missing tracks — every
                      exported song made it into Deezer!
                    </div>
                  ) : (
                    <>
                      <div className="verify-list-toolbar">
                        <span>
                          {report.missingTracks.length} exported{' '}
                          {report.missingTracks.length === 1 ? 'track was' : 'tracks were'} not
                          found in the imported playlist:
                        </span>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={copyMissingUrls}
                        >
                          {copiedMissing ? (
                            <>
                              <Check size={13} /> Copied {report.missingTracks.length} URLs!
                            </>
                          ) : (
                            <>
                              <Copy size={13} /> Copy Missing URLs
                            </>
                          )}
                        </button>
                      </div>
                      {report.missingTracks.map((t) => (
                        <div key={`miss-${t.position}-${t.trackId}`} className="verify-row">
                          <img
                            className="verify-row-cover"
                            src={t.album.coverMedium || ''}
                            alt={t.album.title}
                          />
                          <div className="verify-row-info">
                            <div className="verify-row-title">
                              <span className="verify-pos">#{t.position}</span> {t.artistName} —{' '}
                              {t.trackTitle}
                              {t.wasUpgraded && <span className="badge badge-purple">Upgraded</span>}
                            </div>
                            <div className="verify-row-meta">
                              Expected album: <strong>{t.album.title}</strong>
                            </div>
                            <div className="verify-row-reason">{t.possibleReason}</div>
                          </div>
                          <a
                            href={t.trackLink}
                            target="_blank"
                            rel="noreferrer"
                            className="btn btn-secondary btn-sm"
                          >
                            Open <ExternalLink size={12} />
                          </a>
                        </div>
                      ))}
                    </>
                  ))}

                {activeSection === 'mismatches' &&
                  (report.albumMismatches.length === 0 ? (
                    <div className="verify-empty">
                      <CheckCircle2 size={18} color="#34d399" /> Zero cover mismatches — every
                      matched song landed on the expected album!
                    </div>
                  ) : (
                    report.albumMismatches.map(({ expected, actual }) => (
                      <div
                        key={`mis-${expected.position}-${expected.trackId}`}
                        className="verify-row verify-row-diff"
                      >
                        <div className="verify-row-info" style={{ minWidth: 180 }}>
                          <div className="verify-row-title">
                            <span className="verify-pos">#{expected.position}</span>{' '}
                            {expected.artistName} — {expected.trackTitle}
                          </div>
                          <div className="verify-row-meta">
                            Landed at #{actual.position} in imported playlist
                          </div>
                        </div>
                        <div className="verify-diff-pair">
                          <a
                            href={expected.trackLink}
                            target="_blank"
                            rel="noreferrer"
                            className="verify-mini-pill"
                            title="Expected track on Deezer"
                          >
                            <img src={expected.album.coverMedium || ''} alt={expected.album.title} />
                            <div>
                              <div className="verify-mini-label">Expected</div>
                              <div className="verify-mini-album">{expected.album.title}</div>
                            </div>
                          </a>
                          <ArrowRight size={14} color="#fbbf24" style={{ flexShrink: 0 }} />
                          <a
                            href={actual.trackLink}
                            target="_blank"
                            rel="noreferrer"
                            className="verify-mini-pill is-warn"
                            title="What landed in Deezer"
                          >
                            <img src={actual.album.coverMedium || ''} alt={actual.album.title} />
                            <div>
                              <div className="verify-mini-label">Landed in Deezer</div>
                              <div className="verify-mini-album">{actual.album.title}</div>
                            </div>
                          </a>
                        </div>
                      </div>
                    ))
                  ))}

                {activeSection === 'same_cover' &&
                  (report.sameCoverMatches.length === 0 ? (
                    <div className="verify-empty">
                      No regional/alternate ID substitutions — everything matched by exact Track ID.
                    </div>
                  ) : (
                    <>
                      <div className="verify-list-toolbar">
                        <span>
                          Deezer mapped these tracks to an alternate regional Track ID on the{' '}
                          <strong>exact same album cover</strong> — looks identical in Deezer:
                        </span>
                      </div>
                      {report.sameCoverMatches.map(({ expected, actual }) => (
                        <div
                          key={`sc-${expected.position}-${expected.trackId}`}
                          className="verify-row"
                        >
                          <img
                            className="verify-row-cover"
                            src={actual.album.coverMedium || expected.album.coverMedium || ''}
                            alt={actual.album.title}
                          />
                          <div className="verify-row-info">
                            <div className="verify-row-title">
                              <span className="verify-pos">#{expected.position}</span>{' '}
                              {expected.artistName} — {expected.trackTitle}
                              {expected.wasUpgraded && (
                                <span className="badge badge-purple">Upgraded</span>
                              )}
                            </div>
                            <div className="verify-row-meta">
                              Album: <strong>{actual.album.title}</strong> • ID{' '}
                              <code>{expected.trackId}</code> → <code>{actual.trackId}</code>
                            </div>
                          </div>
                          <a
                            href={actual.trackLink}
                            target="_blank"
                            rel="noreferrer"
                            className="btn btn-ghost btn-sm"
                          >
                            Deezer <ExternalLink size={12} />
                          </a>
                        </div>
                      ))}
                    </>
                  ))}

                {activeSection === 'extra' &&
                  report.extraTracks.map((t) => (
                    <div key={`ext-${t.position}-${t.trackId}`} className="verify-row">
                      <img
                        className="verify-row-cover"
                        src={t.album.coverMedium || ''}
                        alt={t.album.title}
                      />
                      <div className="verify-row-info">
                        <div className="verify-row-title">
                          <span className="verify-pos">#{t.position}</span> {t.artistName} —{' '}
                          {t.trackTitle}
                        </div>
                        <div className="verify-row-meta">Album: {t.album.title}</div>
                      </div>
                      <a
                        href={t.trackLink}
                        target="_blank"
                        rel="noreferrer"
                        className="btn btn-ghost btn-sm"
                      >
                        Deezer <ExternalLink size={12} />
                      </a>
                    </div>
                  ))}

                {activeSection === 'exact' &&
                  (report.exactMatches.length === 0 ? (
                    <div className="verify-empty">No exact Track ID matches found.</div>
                  ) : (
                    report.exactMatches.map(({ expected }) => (
                      <div key={`ex-${expected.position}-${expected.trackId}`} className="verify-row">
                        <img
                          className="verify-row-cover"
                          src={expected.album.coverMedium || ''}
                          alt={expected.album.title}
                        />
                        <div className="verify-row-info">
                          <div className="verify-row-title">
                            <span className="verify-pos">#{expected.position}</span>{' '}
                            {expected.artistName} — {expected.trackTitle}
                            {expected.wasUpgraded ? (
                              <span className="badge badge-green">Upgraded Cover Verified</span>
                            ) : (
                              <span className="badge badge-gray">Original Kept</span>
                            )}
                          </div>
                          <div className="verify-row-meta">{expected.album.title}</div>
                        </div>
                        <CheckCircle2 size={15} color="#34d399" style={{ flexShrink: 0 }} />
                      </div>
                    ))
                  ))}
              </div>
            </>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
