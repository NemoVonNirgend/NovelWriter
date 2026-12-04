import {useEffect,useState} from 'react';
export interface DiagnosticStatus{enabled:boolean;folder:string;latest_file?:string|null;error?:string|null}
export interface DiagnosticsApi{status:()=>Promise<DiagnosticStatus>;set:(enabled:boolean)=>Promise<DiagnosticStatus>;open:()=>Promise<void>}
export function AiDiagnostics({api}:{api:DiagnosticsApi}){
 const [status,setStatus]=useState<DiagnosticStatus|null>(null),[error,setError]=useState<string|null>(null),[busy,setBusy]=useState(false);
 useEffect(()=>{let live=true;void api.status().then(s=>{if(live)setStatus(s);}).catch(()=>{if(live)setError('Diagnostics status is unavailable.');});return()=>{live=false;};},[api]);
 return <details className="ai-diagnostics"><summary>AI diagnostics{status?.enabled?' · logging enabled':''}</summary>
  <label><input type="checkbox" checked={status?.enabled??false} disabled={busy||!status} onChange={e=>{setBusy(true);setError(null);void api.set(e.target.checked).then(setStatus).catch(e=>setError(String(e))).finally(()=>setBusy(false));}}/> Log streamed reasoning and tool activity locally</label>
  <p className="muted small">Captures new requests: reasoning the provider exposes, tool arguments, results and validation errors. Logs can contain story details. Turn it off when debugging is finished.</p>
  <button type="button" className="quiet" onClick={()=>void api.open().catch(e=>setError(String(e)))}>Open diagnostic logs</button>
  {status?.folder&&<p className="muted small diagnostics-path">{status.folder}</p>}
  {(error||status?.error)&&<p role="alert" className="error-text">{error??status?.error}</p>}
 </details>;
}
