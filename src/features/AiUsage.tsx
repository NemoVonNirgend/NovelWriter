import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { clearUsage, estimateCost, onUsageChange, readUsage, summarizeUsage, USAGE_KINDS } from '../services/aiUsage';
import type { UsagePrices, UsageTotals } from '../services/aiUsage';

const PERIODS: ReadonlyArray<readonly [number, string]> = [[1, 'Today'], [7, 'Last 7 days'], [30, 'Last 30 days'], [0, 'Everything kept (180 days)']];
const KIND_LABEL = new Map(USAGE_KINDS);
const n = (v: number) => v.toLocaleString();
let cache: { raw: string; value: ReturnType<typeof readUsage> } = { raw: '', value: [] };
const snapshot = () => { const value = readUsage(), raw = JSON.stringify(value); if (raw !== cache.raw) cache = { raw, value }; return cache.value; };

/** Tools → AI usage…: how much the assistant has been used from this computer.
 *  Counts only. Money is shown only from prices the author types in. */
export function AiUsage({ prices, onPrices, onClose }: { prices: UsagePrices; onPrices: (next: UsagePrices) => void; onClose: () => void }) {
  const entries = useSyncExternalStore(onUsageChange, snapshot);
  const [days, setDays] = useState(30);
  const [confirming, setConfirming] = useState(false);
  const card = useRef<HTMLElement | null>(null);
  useEffect(() => { card.current?.focus(); }, []);
  const s = summarizeUsage(entries, days), cost = estimateCost(s.byModel, prices);
  const row = (t: UsageTotals) => <><td>{n(t.requests)}</td><td>{n(t.input)}</td><td>{n(t.output)}</td></>;
  const price = (model: string, side: 'input' | 'output', text: string) => {
    const value = Number(text), current = prices[model] ?? { input: 0, output: 0 };
    if (text.trim() === '' && !prices[model]) return;
    if (!Number.isFinite(value) || value < 0 || value >= 1e6) return;
    const next = { ...prices, [model]: { ...current, [side]: value } };
    if (next[model].input === 0 && next[model].output === 0) delete next[model];
    onPrices(next);
  };

  return <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <section ref={card} tabIndex={-1} className="overlay-card snapshots-dialog" role="dialog" aria-modal="true" aria-label="AI usage"
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
      <header className="overlay-header"><h2>AI usage</h2>
        <select aria-label="Period" value={days} onChange={e => setDays(Number(e.target.value))}>{PERIODS.map(([d, label]) => <option key={d} value={d}>{label}</option>)}</select>
        <button type="button" onClick={onClose}>Done</button></header>
      <div className="snapshots-body statistics">
        <p className="muted small">Requests and tokens sent from this computer, by kind of work. Only counts are kept, never any text, and they stay on this computer. A token is roughly three-quarters of a word.</p>
        {s.total.requests === 0 ? <p className="empty-state">No assistant requests in this period.</p> : <>
          <table className="count-table" aria-label="Usage by kind of work">
            <thead><tr><th scope="col">Kind of work</th><th scope="col">Requests</th><th scope="col">Tokens sent</th><th scope="col">Tokens received</th></tr></thead>
            <tbody>{s.byKind.map(([kind, t]) => <tr key={kind}><th scope="row">{KIND_LABEL.get(kind)}</th>{row(t)}</tr>)}
              <tr className="total"><th scope="row">Total</th>{row(s.total)}</tr></tbody>
          </table>
          {s.total.uncounted > 0 && <p className="muted small" role="note">{n(s.total.uncounted)} {s.total.uncounted === 1 ? 'request' : 'requests'} came back without token counts (some providers and local models do not report them), so the token figures are a little low.</p>}
          <h3>By model</h3>
          <table className="count-table" aria-label="Usage by model">
            <thead><tr><th scope="col">Model</th><th scope="col">Requests</th><th scope="col">Tokens sent</th><th scope="col">Tokens received</th><th scope="col">Price per million sent</th><th scope="col">Price per million received</th></tr></thead>
            <tbody>{s.byModel.map(([model, t]) => <tr key={model}><th scope="row">{model}</th>{row(t)}
              <td><input className="price" inputMode="decimal" aria-label={`Price per million tokens sent, ${model}`} defaultValue={prices[model]?.input || ''} onBlur={e => price(model, 'input', e.target.value)} /></td>
              <td><input className="price" inputMode="decimal" aria-label={`Price per million tokens received, ${model}`} defaultValue={prices[model]?.output || ''} onBlur={e => price(model, 'output', e.target.value)} /></td></tr>)}</tbody>
          </table>
          <p role="status">{cost === null ? 'Enter your prices above to see an estimated cost. On a subscription there is nothing to add up.' : `Estimated cost at your prices: ${cost.toFixed(2)}`}</p>
          <p className="muted small">Prices are yours to enter, in your own currency, from your provider’s price list: the app does not know them and they change. The estimate ignores discounts such as cached or batched requests.</p>
        </>}
        <div className="button-row">{confirming
          ? <><span>Clear every usage count on this computer?</span><button type="button" onClick={() => { clearUsage(); setConfirming(false); }}>Clear</button><button type="button" onClick={() => setConfirming(false)}>Keep</button></>
          : <button type="button" className="quiet" disabled={entries.length === 0} onClick={() => setConfirming(true)}>Clear the counts…</button>}</div>
      </div>
    </section>
  </div>;
}
