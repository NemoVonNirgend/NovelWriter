import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AnalysisJob } from '../../domain/types';
import { AI_TASKS } from '../../services/nativeAiClient';
import type { AiTask, AssistantSettings, AssistantSetupApi, CredentialStatus, ProviderInfo, PublicRoute, RouteSetting } from '../../services/nativeAiClient';
import { JobsPanel } from '../JobsPanel';
import { AssistantSetup } from './AssistantSetup';

interface Props {
  native: boolean;
  setupApi: AssistantSetupApi | null;
  settings: AssistantSettings | null;
  providerLabels: Record<string, string>;
  /** Routes the native gateway is actually using right now. */
  liveRoutes: PublicRoute[];
  connected: boolean;
  bookEnabled: boolean;
  onBookEnabled: (enabled: boolean) => void;
  onSaved: (settings: AssistantSettings) => void;
  jobs: AnalysisJob[];
  analysisLabel: string;
  analysisIsMock: boolean;
  onCancelJob: (jobId: string) => void;
}

/** The one place the author's AI is set up. Standard: one model does
 *  everything. Advanced: more services, and a model per kind of work. */
export function AiPanel(p: Props) {
  const [changingMain, setChangingMain] = useState(false);
  const advanced = !!p.settings?.advanced;
  const setMode = (next: boolean) => { if (p.settings && next !== advanced) p.onSaved({ ...p.settings, advanced: next }); };
  const serviceName = (s: AssistantSettings) => {
    if (s.provider_id === 'custom') { try { return new URL(s.base_url ?? '').host || 'Your server'; } catch { return 'Your server'; } }
    return (p.providerLabels[s.provider_id] ?? s.provider_id).split(' (')[0];
  };
  const mainLabel = p.settings ? `${serviceName(p.settings)} · ${p.settings.model}` : null;

  return <section className="ai-panel" aria-label="AI">
    {!p.native && <p className="muted">The browser preview can't connect to an AI. In the desktop app you choose your service and model here.</p>}
    {p.native && p.setupApi && <>
      <div className="segmented" role="group" aria-label="Setup mode">
        <button type="button" aria-pressed={!advanced} onClick={() => setMode(false)} disabled={!p.settings}>Standard</button>
        <button type="button" aria-pressed={advanced} onClick={() => setMode(true)} disabled={!p.settings}>Advanced</button>
      </div>
      <p className="muted mode-hint">{advanced
        ? 'Choose a model for each kind of work. Anything left on “Main model” uses the model below.'
        : 'One model does everything. Switch to Advanced to add more services or give tasks their own model.'}</p>

      <h3 className="panel-heading">{advanced ? 'Main model' : 'Your AI'}</h3>
      {mainLabel && !changingMain
        ? <div className="setting-row"><div><strong>{mainLabel}</strong>
            <p className="muted">{p.connected ? 'Connected.' : p.bookEnabled ? 'Connecting when the book is open…' : 'Not used until the assistant is on for this book.'}</p></div>
            <button type="button" onClick={() => setChangingMain(true)}>Change</button></div>
        : <AssistantSetup api={p.setupApi} keep={p.settings ? { advanced: p.settings.advanced, routes: p.settings.routes } : undefined}
            onReady={s => { setChangingMain(false); p.onSaved(s); }} />}

      {advanced && p.settings && <Advanced key={JSON.stringify(p.settings.routes ?? {})} api={p.setupApi} settings={p.settings} liveRoutes={p.liveRoutes} onSaved={p.onSaved} />}

      <h3 className="panel-heading">This book</h3>
      <label className="switch-row"><input type="checkbox" checked={p.bookEnabled} onChange={e => p.onBookEnabled(e.target.checked)} />
        <span><strong>Assistant reads this book</strong><br /><span className="muted">Keeps your story notes up to date from saved scenes and proofreads after each save. Turning this off stops everything for this book straight away.</span></span></label>
    </>}
    <details className="ai-activity"><summary>What the assistant has read</summary>
      <JobsPanel jobs={p.jobs} providerLabel={p.analysisLabel} isMock={p.analysisIsMock} onCancel={p.onCancelJob} />
    </details>
  </section>;
}

function Advanced({ api, settings, liveRoutes, onSaved }: { api: AssistantSetupApi; settings: AssistantSettings; liveRoutes: PublicRoute[]; onSaved: (s: AssistantSettings) => void }) {
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [creds, setCreds] = useState<CredentialStatus | null>(null);
  const [routes, setRoutes] = useState<Partial<Record<AiTask, RouteSetting>>>(settings.routes ?? {});
  const [models, setModels] = useState<Record<string, string[] | 'error'>>({});
  const [adding, setAdding] = useState({ provider: '', key: '' });
  const [message, setMessage] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const [list, status] = await Promise.all([api.providers(), api.credentials()]);
    setProviders(list); setCreds(status);
  }, [api]);
  useEffect(() => { void refresh().catch(() => setMessage('Could not load your services.')); }, [refresh]);

  // Services a task can use: anything with a saved key, plus local servers.
  const usable = useMemo(() => providers.filter(x => x.id !== 'custom' && (x.local || creds?.saved[x.id])), [providers, creds]);
  const addable = providers.filter(x => !x.local && x.id !== 'custom' && !creds?.saved[x.id]);

  const requested = useRef(new Set<string>());
  useEffect(() => {
    for (const r of Object.values(routes)) {
      const pid = r?.provider_id; if (!pid || requested.current.has(pid)) continue;
      requested.current.add(pid);
      api.listModels(pid, null).then(list => setModels(m => ({ ...m, [pid]: list })), () => setModels(m => ({ ...m, [pid]: 'error' })));
    }
  }, [routes, api]);

  const setTask = (task: AiTask, next: RouteSetting | null) => setRoutes(old => {
    const copy = { ...old }; if (next) copy[task] = next; else delete copy[task]; return copy;
  });
  const chooseService = (task: AiTask, pid: string) => {
    if (!pid) { setTask(task, null); return; }
    setTask(task, { provider_id: pid, model: '' });
    void (async () => {
      try {
        const list = await api.listModels(pid, null); setModels(m => ({ ...m, [pid]: list }));
        setRoutes(old => old[task]?.provider_id === pid && !list.includes(old[task]!.model) ? { ...old, [task]: { provider_id: pid, model: '' } } : old);
      } catch { setModels(m => ({ ...m, [pid]: 'error' })); }
    })();
  };
  const addService = async () => {
    setMessage(null);
    try { await api.saveKey(adding.provider, adding.key.trim()); setAdding({ provider: '', key: '' }); await refresh(); }
    catch { setMessage('That key could not be saved. Check it was copied completely.'); }
  };
  const dirty = JSON.stringify(routes) !== JSON.stringify(settings.routes ?? {});
  const live = (task: AiTask) => liveRoutes.find(r => r.task === task);

  return <>
    <h3 className="panel-heading">Services</h3>
    <ul className="service-list">
      {usable.map(x => <li key={x.id}><span>{x.label}</span>
        <span className="muted">{x.local ? 'on this computer' : 'key saved'}</span>
        {!x.local && <button type="button" className="quiet" onClick={() => void (async () => { await api.forgetKey(x.id); await refresh(); })()}>Remove</button>}</li>)}
    </ul>
    <div className="add-service">
      <label htmlFor="add-service">Add a service</label>
      <select id="add-service" value={adding.provider} onChange={e => setAdding({ provider: e.target.value, key: '' })}>
        <option value="">Choose…</option>{addable.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}
      </select>
      {adding.provider && <>
        <label htmlFor="add-service-key">API key</label>
        <input id="add-service-key" type="password" autoComplete="off" spellCheck={false} value={adding.key}
          placeholder={providers.find(x => x.id === adding.provider)?.key_hint || 'Paste your key'} onChange={e => setAdding(a => ({ ...a, key: e.target.value }))} />
        <button type="button" disabled={!adding.key.trim()} onClick={() => void addService()}>Save key</button>
      </>}
    </div>

    <h3 className="panel-heading">Who does what</h3>
    <div className="task-routes">
      {AI_TASKS.map(({ task, label, hint }) => {
        const r = routes[task]; const list = r ? models[r.provider_id] : undefined; const now = live(task);
        return <div className="task-route" key={task}>
          <div className="task-route-label"><strong>{label}</strong><span className="muted">{hint}</span></div>
          <div className="task-route-controls">
            <label className="visually-hidden" htmlFor={`route-${task}`}>{label}: service</label>
            <select id={`route-${task}`} value={r?.provider_id ?? ''} onChange={e => chooseService(task, e.target.value)}>
              <option value="">Main model</option>
              {usable.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}
            </select>
            {r && <>
              <label className="visually-hidden" htmlFor={`route-${task}-model`}>{label}: model</label>
              {Array.isArray(list) && list.length
                ? <select id={`route-${task}-model`} value={r.model} onChange={e => setTask(task, { ...r, model: e.target.value })}><option value="">Choose a model…</option>{list.map(m => <option key={m} value={m}>{m}</option>)}</select>
                : <input id={`route-${task}-model`} value={r.model} spellCheck={false} placeholder={list === 'error' ? 'Type a model name' : 'Loading models…'} onChange={e => setTask(task, { ...r, model: e.target.value.trim() })} />}
            </>}
          </div>
          {now && !dirty && <span className="muted route-live">In use: {now.provider_label.split(' (')[0]} · {now.model}</span>}
        </div>;
      })}
    </div>
    <p className="muted">Tip: proofreading runs after every save, so a small model is plenty. Something like <code>qwen3:0.6b</code> in Ollama runs on most laptops.</p>
    <div className="button-row">
      <button type="button" className="primary" disabled={!dirty || Object.values(routes).some(r => r && !r.model)} onClick={() => onSaved({ ...settings, advanced: true, routes })}>Save</button>
      {dirty && <button type="button" className="quiet" onClick={() => setRoutes(settings.routes ?? {})}>Discard changes</button>}
    </div>
    {message && <p className="error-text" role="alert">{message}</p>}
  </>;
}
