import {useState,useSyncExternalStore} from 'react';
import {getHarperStatus,subscribeHarperStatus} from '../proofreading/harperStatus';
import {FICTION_DISABLED_RULES} from '../proofreading/harperContract';
import type {ProofPreferenceSession} from '../services/proofPreferenceSession';
import type {ProofPreferenceAction} from '../domain/proofPreferences';
import {LOCAL_GRAMMAR_RULES} from '../proofreading/grammar';
import {WATCH_RULES} from '../proofreading/unusual';
/** Author preferences, not generated notebook fields. No provider requests. */
export function BookProofSettings({store,busy=false}:{store:ProofPreferenceSession;busy?:boolean}){
  const p=store.envelope.preferences;
  const grammar=useSyncExternalStore(subscribeHarperStatus,getHarperStatus,getHarperStatus);
  const harperAvailable=grammar.engine==='harper';
  const available=harperAvailable?grammar.rules.filter(rule=>!FICTION_DISABLED_RULES.some(disabled=>disabled===rule)).map(rule=>({producer:'harper',rule})):(grammar.engine==='local-grammar'?LOCAL_GRAMMAR_RULES:[]);
  const [word,setWord]=useState(''),[term,setTerm]=useState(''),[kind,setKind]=useState<'word'|'phrase'>('word');
  const [rule,setRule]=useState(LOCAL_GRAMMAR_RULES[0].rule),[watch,setWatch]=useState(WATCH_RULES[0].id);
  const selected=available.find(r=>r.rule===rule)??available[0];
  const [notice,setNotice]=useState<string|null>(null);
  const locked=busy||store.saving||!!store.error;
  const act=async(a:ProofPreferenceAction)=>{setNotice(null);try{await store.change(a);setNotice('Saved for this book only.');}catch(e){setNotice(e instanceof Error?e.message:String(e));}};
  return <section aria-label="This book's proofreading choices">
    <h3>This book only</h3>
    <p className="muted">These choices travel with the native project. They do not edit prose, change generated notes, or trigger model requests. Defaults and personal words below are separate.</p>
    <p role="status">{store.error?'Book preferences not saved.':store.saving?'Saving book preferences…':`Book preferences saved (revision ${store.envelope.revision}).`}</p>
    {store.error&&<div role="alert"><p>{store.error}</p><div className="button-row"><button type="button" disabled={busy||store.saving} onClick={()=>void store.retry()}>Retry book preference</button><button type="button" disabled={busy||store.saving} onClick={()=>void store.discard()}>Discard unsaved preference</button></div></div>}
    {notice&&<p role="status">{notice}</p>}
    <fieldset disabled={locked}><legend>Book spelling dictionary</legend>
      <label>Word or compound<input maxLength={80} value={word} onChange={e=>setWord(e.target.value)} /></label>
      <button type="button" disabled={!word.trim()} onClick={()=>void act({kind:'spelling',word,enabled:true})}>Add spelling for this book</button>
      <ul aria-label="Book spelling entries">{p.spelling_words.map(w=><li key={w}>{w} <button type="button" onClick={()=>void act({kind:'spelling',word:w,enabled:false})} aria-label={`Check spelling of ${w} again in this book`}>Check again</button></li>)}</ul>
    </fieldset>
    <fieldset disabled={locked}><legend>Local grammar exceptions</legend>
      <p className="muted">{grammar.message} Rule discovery requires the installed engine; no unavailable rule is presented as enabled.</p>
      <label>Rule<select value={selected?.rule??''} onChange={e=>setRule(e.target.value)}>{available.map(r=><option key={r.rule} value={r.rule}>{r.rule.replaceAll('-',' ')}</option>)}</select></label>
      <button type="button" disabled={!selected} onClick={()=>selected&&void act({kind:'grammar',producer:selected.producer,rule:selected.rule,enabled:true})}>Ignore rule for this book</button>
      <p className="muted">Exceptions are engine-specific. They do not dismiss AI comments. Unavailable engine rules remain stored, not silently treated as active.</p>
      <ul aria-label="Book grammar exceptions">{p.grammar_exceptions.map(r=><li key={JSON.stringify([r.producer,r.rule])}>{r.producer}: {r.rule}{!available.some(x=>x.producer===r.producer&&x.rule===r.rule)?' (engine/rule unavailable)':''} <button type="button" onClick={()=>void act({kind:'grammar',...r,enabled:false})}>Check this rule again</button></li>)}</ul>
    </fieldset>
    <fieldset disabled={locked}><legend>Reader-perception watchlist</legend>
      <p className="muted">First occurrences can be flagged. This is an optional reader-perception aid, not a judgment of authorship. Accepting a spelling never disables these advisories.</p>
      <label>Literal watch term<input maxLength={200} value={term} onChange={e=>setTerm(e.target.value)} /></label>
      <label>Match type<select value={kind} onChange={e=>setKind(e.target.value as 'word'|'phrase')}><option value="word">Word</option><option value="phrase">Phrase</option></select></label>
      <div className="button-row"><button type="button" disabled={!term.trim()} onClick={()=>void act({kind:'watch_term',term:{kind,text:term},enabled:true})}>Add to book watchlist</button>
      <button type="button" disabled={!term.trim()} onClick={()=>void act({kind:'perception',text:term,enabled:true})}>Allow this wording in this book</button></div>
      <ul aria-label="Custom watchlist">{p.custom_watchlist.map(t=><li key={`${t.kind}:${t.text}`}>{t.kind}: {t.text} <button type="button" onClick={()=>void act({kind:'watch_term',term:t,enabled:false})}>Remove custom term</button></li>)}</ul>
      <h4>Allowed wording</h4><ul aria-label="Book perception exceptions">{p.perception_exceptions.map(t=><li key={t}>{t} <button type="button" onClick={()=>void act({kind:'perception',text:t,enabled:false})}>Show this wording advisory again</button></li>)}</ul>
      <label>Built-in watchlist rule<select value={watch} onChange={e=>setWatch(e.target.value)}>{WATCH_RULES.map(r=><option key={r.id} value={r.id}>{r.label}</option>)}</select></label>
      <button type="button" onClick={()=>void act({kind:'watch_rule',rule:watch,disabled:true})}>Disable watchlist rule for this book</button>
      <ul aria-label="Disabled watchlist rules">{p.disabled_watch_rules.map(id=><li key={id}>{WATCH_RULES.find(r=>r.id===id)?.label??`${id} (rule unavailable)`} <button type="button" onClick={()=>void act({kind:'watch_rule',rule:id,disabled:false})}>Enable again</button></li>)}</ul>
    </fieldset>
  </section>;
}
