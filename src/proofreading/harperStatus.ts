/** Non-content status only. Never store text or personal vocabulary globally. */
export interface HarperStatus {
  owner:string; engine:'none'|'harper'|'local-grammar'; state:'idle'|'loading'|'checking'|'ready'|'partial'|'unavailable';
  message:string; rules:readonly string[]; skipped:number;
}
const initial:HarperStatus={owner:'',engine:'none',state:'idle',message:'Offline grammar has not started.',rules:[],skipped:0};
let current=initial;const listeners=new Set<()=>void>();
export function getHarperStatus():HarperStatus{return current;}
export function subscribeHarperStatus(listener:()=>void):()=>void{listeners.add(listener);return()=>{listeners.delete(listener);};}
export function setHarperStatus(next:HarperStatus):void{current=next;for(const listener of listeners)listener();}
export function clearHarperStatus(owner:string):void{if(current.owner===owner)setHarperStatus(initial);}
