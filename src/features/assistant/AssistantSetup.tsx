import { useEffect, useMemo, useState } from 'react';
import type { AssistantSettings, AssistantSetupApi, CredentialStatus, ProviderInfo } from '../../services/nativeAiClient';

interface Props {
  api: AssistantSetupApi;
  /** Called with the saved settings once a key and model are in place. */
  onReady: (settings: AssistantSettings) => void;
  compact?: boolean;
  /** Settings to keep (Advanced routes) when the main model changes. */
  keep?: Partial<AssistantSettings>;
}

/** Paste a key, pick a model, done. The key goes straight to the operating
 *  system keychain through the native side; it is never stored in the page. */
export function AssistantSetup({ api, onReady, compact, keep }: Props) {
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [creds, setCreds] = useState<CredentialStatus | null>(null);
  const [providerId, setProviderId] = useState('anthropic');
  const [baseUrl, setBaseUrl] = useState('');
  const [key, setKey] = useState('');
  const [models, setModels] = useState<string[] | null>(null);
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      const [list, status, saved] = await Promise.all([api.providers(), api.credentials(), api.settings()]);
      setProviders(list); setCreds(status);
      if (saved) { setProviderId(saved.provider_id); setModel(saved.model); setBaseUrl(saved.base_url ?? ''); }
    })().catch(() => setError('The desktop app could not load its provider list.'));
  }, [api]);

  const provider = providers.find(p => p.id === providerId);
  const hasKey = !!creds?.saved[providerId];
  const custom = providerId === 'custom';
  const local = !!provider?.local;
  const grouped = useMemo(() => ({
    popular: providers.filter(p => p.group === 'popular'),
    more: providers.filter(p => p.group === 'more'),
    local: providers.filter(p => p.group === 'local'),
  }), [providers]);

  const loadModels = async (pid = providerId) => {
    const p = providers.find(x => x.id === pid);
    const list = await api.listModels(pid, custom ? baseUrl : null);
    const sorted = p ? [...p.suggested_models.filter(s => list.includes(s)), ...list.filter(m => !p.suggested_models.includes(m))] : list;
    setModels(sorted);
    // A model list is an invitation to choose, never permission to use its first ID.
    setModel(current => (current && sorted.includes(current)) ? current : '');
    return sorted;
  };

  const connect = async () => {
    setBusy(true); setError(null); setNote(null);
    try {
      if (key.trim()) {
        const where = await api.saveKey(providerId, key.trim());
        setKey('');
        setCreds(await api.credentials());
        if (where === 'session') setNote('Your computer has no keychain available, so the key is kept only until you quit. You will be asked again next time.');
      }
      if (models === null && provider?.lists_models) {
        try { await loadModels(); }
        catch (e) {
          const code = (e as { code?: string })?.code;
          if (code === 'authentication') throw new Error('That key was not accepted. Check it was copied completely.');
          if (local) throw new Error(`Couldn't reach ${provider?.label.split(' (')[0]}. Make sure it is running on this computer, then try again.`);
          setModels([]);
          setNote('Could not list models. Enter the exact model ID you want to use.');
        }
        // Keep the picker on screen; only a second, explicit action saves it.
        return;
      }
      if (!model.trim()) { setError('Choose a model to continue.'); return; }
      const settings: AssistantSettings = { ...keep, provider_id: providerId, model: model.trim(), base_url: custom ? baseUrl.trim() : null };
      await api.saveSettings(settings);
      onReady(settings);
    } catch (e) {
      setError(e instanceof Error ? e.message : friendly((e as { code?: string })?.code));
    } finally { setBusy(false); }
  };

  return <section className={`assistant-setup ${compact ? 'compact' : ''}`} aria-label="Connect your AI">
    {!compact && <p className="muted">Paste a key from the service you use, or pick a model running on this computer. Keys are stored in your computer's keychain, never in your book.</p>}
    <label htmlFor="assistant-provider">Service</label>
    <select id="assistant-provider" value={providerId} disabled={busy} onChange={e => { setProviderId(e.target.value); setModels(null); setModel(''); setError(null); setNote(null); }}>
      <optgroup label="Popular">{grouped.popular.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</optgroup>
      <optgroup label="More">{grouped.more.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</optgroup>
      {grouped.local.length > 0 && <optgroup label="On this computer">{grouped.local.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</optgroup>}
    </select>
    {custom && <><label htmlFor="assistant-base">Server address</label>
      <input id="assistant-base" value={baseUrl} disabled={busy} onChange={e => { setBaseUrl(e.target.value); setModels(null); setModel(''); }} placeholder="https://… or http://localhost:1234/v1" autoComplete="off" spellCheck={false} /></>}
    {local ? <p className="muted">No key needed. Start {provider?.label.split(' (')[0]} and load a model first.</p> : <>
    <label htmlFor="assistant-key">API key{hasKey && <span className="muted"> · saved</span>}</label>
    <input id="assistant-key" type="password" value={key} disabled={busy} onChange={e => { setKey(e.target.value); setModels(null); }} autoComplete="off" spellCheck={false}
      placeholder={hasKey ? 'Saved — paste a new key to replace it' : provider?.key_hint || 'Paste your key'} />
    </>}
    {provider?.key_url && <a className="small-link" href={provider.key_url} target="_blank" rel="noreferrer">{local ? `Get ${provider.label.split(' (')[0]}` : `Get a ${provider.label.split(' (')[0]} key`} ↗</a>}
    {(models !== null || model || (provider && !provider.lists_models)) && <>
      <label htmlFor="assistant-model">Model</label>
      {models && models.length > 0
        ? <select id="assistant-model" value={model} disabled={busy} onChange={e => setModel(e.target.value)}><option value="">Choose a model…</option>{models.map(m => <option key={m} value={m}>{m}</option>)}</select>
        : <input id="assistant-model" value={model} disabled={busy} onChange={e => setModel(e.target.value)} placeholder={provider?.suggested_models[0] ?? 'model name'} spellCheck={false} />}
    </>}
    <div className="button-row">
      <button type="button" className="primary" disabled={busy || !provider || (!key.trim() && !hasKey && !custom && !local) || (custom && !baseUrl.trim()) || ((models !== null || provider?.lists_models === false) && !model.trim())} onClick={() => void connect()}>
        {busy ? 'Connecting…' : models !== null || provider?.lists_models === false ? 'Use this model' : 'Load models'}
      </button>
      {hasKey && <button type="button" className="quiet" disabled={busy} onClick={() => void (async () => { await api.forgetKey(providerId); setCreds(await api.credentials()); setModels(null); })()}>Remove saved key</button>}
    </div>
    {note && <p className="muted" role="status">{note}</p>}
    {error && <p className="error-text" role="alert">{error}</p>}
  </section>;
}

function friendly(code?: string): string {
  switch (code) {
    case 'authentication': return 'That key was not accepted. Check it was copied completely.';
    case 'rate_limit': return 'The service is busy right now. Try again in a moment.';
    case 'timeout': case 'transport': return "Couldn't reach the service. Check your internet connection.";
    default: return 'Something went wrong connecting. Check the key and try again.';
  }
}
