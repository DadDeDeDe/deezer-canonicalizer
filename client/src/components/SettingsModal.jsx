import React, { useEffect, useState } from 'react';
import { Check, RefreshCw, Sliders, Sparkles, X } from 'lucide-react';
import { api } from '../api.js';

const FALLBACK_RULES = {
  auto_swap_singles: true,
  edition_policy: 'ask',
  soundtracks: 'ask',
};

export default function SettingsModal({
  activePlaylist = null,
  isScanning = false,
  onClose,
  onSaved,
}) {
  const [provider, setProvider] = useState('none');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [maskedKey, setMaskedKey] = useState('');
  const [defaults, setDefaults] = useState({
    gemini: 'gemini-2.5-flash',
    openai: 'gpt-4o-mini',
    anthropic: 'claude-haiku-4-5',
  });

  const [rules, setRules] = useState(FALLBACK_RULES);
  const [initialRules, setInitialRules] = useState(FALLBACK_RULES);
  const [reapplyNow, setReapplyNow] = useState(true);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api.getSettings().then((s) => {
      setProvider(s.ai_provider || 'none');
      setModel(s.ai_model || '');
      setMaskedKey(s.masked_api_key || '');
      if (s.default_models) setDefaults(s.default_models);
      if (s.rules) {
        const loaded = { ...FALLBACK_RULES, ...s.rules };
        setRules(loaded);
        setInitialRules(loaded);
      }
    });
  }, []);

  const rulesChanged =
    rules.auto_swap_singles !== initialRules.auto_swap_singles ||
    rules.edition_policy !== initialRules.edition_policy ||
    rules.soundtracks !== initialRules.soundtracks;

  function handleProviderChange(next) {
    setProvider(next);
    if (defaults[next]) setModel(defaults[next]);
    else setModel('');
  }

  async function handleSave(e) {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const payload = {
        ai_provider: provider,
        ai_model: model,
        rules,
      };
      if (apiKey.trim()) payload.ai_api_key = apiKey.trim();
      const res = await api.saveSettings(payload);

      let reapplyResult = null;
      if (rulesChanged && reapplyNow && activePlaylist && !isScanning) {
        reapplyResult = await api.reapplyRules(activePlaylist.id);
      }

      onSaved({ ai: res.ai, rules: res.rules, reapplyResult });
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function handleClearKey() {
    setSaving(true);
    try {
      const res = await api.saveSettings({ ai_provider: 'none', clear_api_key: true });
      setApiKey('');
      setMaskedKey('');
      setProvider('none');
      onSaved({ ai: res.ai, rules: res.rules });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Sliders size={17} color="#a238ff" /> Settings &amp; Canonical Rules
          </h3>
          <button className="btn btn-ghost" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <div className="modal-body">
            {error && <div className="error-banner">{error}</div>}

            {/* Section 1: Canonical Matching Rules */}
            <div className="settings-section">
              <div className="settings-section-title">
                <Sliders size={14} color="#a238ff" /> Canonical Matching Rules
              </div>

              <div className="rule-row">
                <div className="rule-info">
                  <div className="rule-name">Pre-release Singles → Studio Albums</div>
                  <div className="rule-desc">
                    Automatically move singles/EPs onto their full studio album when Deezer has it.
                  </div>
                </div>
                <div className="segmented-control">
                  <button
                    type="button"
                    className={`seg-btn ${rules.auto_swap_singles ? 'active' : ''}`}
                    onClick={() => setRules((r) => ({ ...r, auto_swap_singles: true }))}
                  >
                    Auto-Swap
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${!rules.auto_swap_singles ? 'active' : ''}`}
                    onClick={() => setRules((r) => ({ ...r, auto_swap_singles: false }))}
                  >
                    Ask Me
                  </button>
                </div>
              </div>

              <div className="rule-row">
                <div className="rule-info">
                  <div className="rule-name">Remasters &amp; Deluxe Editions</div>
                  <div className="rule-desc">
                    {rules.edition_policy === 'ask'
                      ? 'Flag remaster/deluxe choices under Needs Your Call so you pick the cover.'
                      : rules.edition_policy === 'prefer_original'
                      ? 'Auto-swap remaster & deluxe tracks back to the clean original album when available.'
                      : 'Keep playable remasters/deluxe as Canonical, and let compilations auto-swap to them if needed.'}
                  </div>
                </div>
                <div className="segmented-control">
                  <button
                    type="button"
                    className={`seg-btn ${rules.edition_policy === 'ask' ? 'active' : ''}`}
                    onClick={() => setRules((r) => ({ ...r, edition_policy: 'ask' }))}
                  >
                    Ask Me
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${rules.edition_policy === 'prefer_original' ? 'active' : ''}`}
                    onClick={() => setRules((r) => ({ ...r, edition_policy: 'prefer_original' }))}
                  >
                    Strict Original
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${rules.edition_policy === 'keep_remasters' ? 'active' : ''}`}
                    onClick={() => setRules((r) => ({ ...r, edition_policy: 'keep_remasters' }))}
                  >
                    Allow
                  </button>
                </div>
              </div>

              <div className="rule-row">
                <div className="rule-info">
                  <div className="rule-name">Movie &amp; TV Soundtracks</div>
                  <div className="rule-desc">
                    {rules.soundtracks === 'ask'
                      ? 'Flag tracks on soundtracks so you can pick between the movie cover or studio album.'
                      : rules.soundtracks === 'prefer_studio'
                      ? "Automatically swap soundtrack tracks to the artist's studio album when available."
                      : 'Treat playable movie & TV soundtrack releases as already Canonical.'}
                  </div>
                </div>
                <div className="segmented-control">
                  <button
                    type="button"
                    className={`seg-btn ${rules.soundtracks === 'ask' ? 'active' : ''}`}
                    onClick={() => setRules((r) => ({ ...r, soundtracks: 'ask' }))}
                  >
                    Ask Me
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${rules.soundtracks === 'prefer_studio' ? 'active' : ''}`}
                    onClick={() => setRules((r) => ({ ...r, soundtracks: 'prefer_studio' }))}
                  >
                    Prefer Studio
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${rules.soundtracks === 'keep_soundtrack' ? 'active' : ''}`}
                    onClick={() => setRules((r) => ({ ...r, soundtracks: 'keep_soundtrack' }))}
                  >
                    Keep
                  </button>
                </div>
              </div>

              {rulesChanged && activePlaylist && !isScanning && (
                <label className="reapply-checkbox">
                  <input
                    type="checkbox"
                    checked={reapplyNow}
                    onChange={(e) => setReapplyNow(e.target.checked)}
                  />
                  <span>
                    <RefreshCw size={12} style={{ verticalAlign: -1, marginRight: 5 }} />
                    Re-apply updated rules to <strong>{activePlaylist.title}</strong> immediately
                    (instant, 0 API calls — preserves your manual picks &amp; exclusions)
                  </span>
                </label>
              )}
            </div>

            <div className="settings-divider" />

            {/* Section 2: AI Canonical Resolver */}
            <div className="settings-section">
              <div className="settings-section-title">
                <Sparkles size={14} color="#a238ff" /> AI Canonical Resolver
              </div>

              <div className="callout">
                <strong>Optional Supercharger:</strong> The app already works great using Deezer +
                MusicBrainz alone. Adding an AI API key lets a fast LLM review ambiguous tracks in
                batches of 10 (e.g., sneaky untitled compilations, soundtracks, and tricky album
                editions) — cached locally so you never pay twice for the same track.
              </div>

              <div className="field">
                <label>AI Provider</label>
                <select
                  className="input"
                  value={provider}
                  onChange={(e) => handleProviderChange(e.target.value)}
                >
                  <option value="none">Off — Deezer + MusicBrainz only (Free)</option>
                  <option value="gemini">Google Gemini (Recommended — fast &amp; free-tier friendly)</option>
                  <option value="openai">OpenAI (GPT-4o-mini)</option>
                  <option value="anthropic">Anthropic (Claude Haiku)</option>
                </select>
              </div>

              {provider !== 'none' && (
                <>
                  <div className="field">
                    <label>Model</label>
                    <input
                      className="input"
                      value={model}
                      onChange={(e) => setModel(e.target.value)}
                      placeholder={defaults[provider] || ''}
                    />
                  </div>

                  <div className="field">
                    <label>API Key</label>
                    <input
                      className="input"
                      type="password"
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder={
                        maskedKey
                          ? `Saved (${maskedKey}) — paste new key to replace`
                          : 'Paste your API key...'
                      }
                    />
                    <small>
                      Stored only on your local computer in <code>data/cache.db</code> (gitignored).
                    </small>
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="modal-footer">
            {maskedKey && (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={handleClearKey}
                disabled={saving}
                style={{ marginRight: 'auto', color: '#fca5a5' }}
              >
                Clear Saved Key
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              <Check size={15} /> {saving ? 'Saving...' : 'Save Settings'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
