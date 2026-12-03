import React, { useEffect, useState } from 'react';
import { Check, Sparkles, X } from 'lucide-react';
import { api } from '../api.js';

export default function SettingsModal({ onClose, onSaved }) {
  const [provider, setProvider] = useState('none');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [maskedKey, setMaskedKey] = useState('');
  const [defaults, setDefaults] = useState({
    gemini: 'gemini-2.5-flash',
    openai: 'gpt-4o-mini',
    anthropic: 'claude-haiku-4-5',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api.getSettings().then((s) => {
      setProvider(s.ai_provider || 'none');
      setModel(s.ai_model || '');
      setMaskedKey(s.masked_api_key || '');
      if (s.default_models) setDefaults(s.default_models);
    });
  }, []);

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
      };
      if (apiKey.trim()) payload.ai_api_key = apiKey.trim();
      const res = await api.saveSettings(payload);
      onSaved(res.ai);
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
      onSaved(res.ai);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Sparkles size={17} color="#a238ff" /> AI Canonical Resolver Settings
          </h3>
          <button className="btn btn-ghost" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSave}>
          <div className="modal-body">
            <div className="callout">
              <strong>Optional Supercharger:</strong> The app already works great using Deezer +
              MusicBrainz alone. Adding an AI API key lets a fast LLM review ambiguous tracks in
              batches of 10 (e.g., sneaky untitled compilations, soundtracks, and tricky album
              editions) — typically under <strong>$0.50 per 2,000 songs</strong>, cached locally so
              you never pay twice for the same track.
            </div>

            {error && <div className="error-banner">{error}</div>}

            <div className="field">
              <label>AI Provider</label>
              <select
                className="input"
                value={provider}
                onChange={(e) => handleProviderChange(e.target.value)}
              >
                <option value="none">Off — Deezer + MusicBrainz only (Free)</option>
                <option value="gemini">Google Gemini (Recommended — fast & free-tier friendly)</option>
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
                      maskedKey ? `Saved (${maskedKey}) — paste new key to replace` : 'Paste your API key...'
                    }
                  />
                  <small>
                    Stored only on your local computer in <code>data/cache.db</code> (gitignored).
                  </small>
                </div>
              </>
            )}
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
              <Check size={15} /> Save Settings
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
