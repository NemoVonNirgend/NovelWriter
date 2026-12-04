import { wordCount } from './editorProjection';
import type { SceneSnapshot } from './types';
/** A ledger of saved edits, not a keystroke counter or an effort score. */
export interface WritingActivity {id:string;scene_id:string;revision:number;recorded_at:number;before_words:number;after_words:number;origin:'edit'}
export interface FocusInterval {id:string;session_id:string;started_at:number;ended_at:number}
export interface ActivityCursor {recorded_at:number;id:string}
export interface ActivityPage {events:WritingActivity[];next_cursor:ActivityCursor|null}
export interface FocusPage {intervals:FocusInterval[];truncated:boolean}
export interface ProgressDay {day:string;added:number;removed:number;net:number;saves:number;focus_ms:number}
export function reportingZone(value?:string):string{
  const zone=value||Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';
  new Intl.DateTimeFormat('en',{timeZone:zone}).format(0);return zone;
}
export function localDay(timestamp:number,zone:string):string{
  const parts=new Intl.DateTimeFormat('en-US',{timeZone:reportingZone(zone),year:'numeric',month:'2-digit',day:'2-digit',calendar:'gregory',numberingSystem:'latn'}).formatToParts(timestamp);
  const get=(k:string)=>parts.find(x=>x.type===k)!.value;return `${get('year')}-${get('month')}-${get('day')}`;
}
export function validateFocusInterval(v:FocusInterval,now=Date.now()):void{
  if(!v||typeof v.id!=='string'||!v.id||v.id.length>200||typeof v.session_id!=='string'||!v.session_id||v.session_id.length>200||
    !Number.isSafeInteger(v.started_at)||!Number.isSafeInteger(v.ended_at)||v.started_at<0||v.ended_at<=v.started_at||v.ended_at-v.started_at>60000||v.ended_at>now+5000)
    throw new Error('Invalid focus interval. No time was recorded.');
}
export function validateActivity(v:WritingActivity):void{
  if(!v||typeof v.id!=='string'||!v.id||v.id.length>400||typeof v.scene_id!=='string'||!v.scene_id||v.scene_id.length>200||v.origin!=='edit'||
    !Number.isSafeInteger(v.revision)||v.revision<1||!Number.isSafeInteger(v.recorded_at)||v.recorded_at<0||v.recorded_at>8640000000000000||
    !Number.isSafeInteger(v.before_words)||v.before_words<0||v.before_words>10000000||!Number.isSafeInteger(v.after_words)||v.after_words<0||v.after_words>10000000)
    throw new Error('Invalid saved writing activity.');
}
export function progressDays(events:WritingActivity[],intervals:FocusInterval[],zone:string):ProgressDay[]{
  reportingZone(zone);const days=new Map<string,ProgressDay>();
  const row=(key:string)=>{let r=days.get(key);if(!r){r={day:key,added:0,removed:0,net:0,saves:0,focus_ms:0};days.set(key,r);}return r;};
  const ids=new Set<string>();for(const e of events){if(ids.has(e.id))continue;ids.add(e.id);const d=e.after_words-e.before_words,r=row(localDay(e.recorded_at,zone));r.net+=d;r.added+=Math.max(0,d);r.removed+=Math.max(0,-d);r.saves++;}
  // Intervals are at most a minute. Locate a day boundary by binary search,
  // rather than assuming every local day is 24 hours (DST and timezone changes).
  const seen=new Set<string>();for(const i of intervals){if(seen.has(i.id))continue;seen.add(i.id);let from=i.started_at;
    while(from<i.ended_at){const day=localDay(from,zone);let end=i.ended_at;if(localDay(end-1,zone)!==day){let lo=from+1,hi=end;while(lo<hi){const mid=Math.floor((lo+hi)/2);if(localDay(mid,zone)===day)lo=mid+1;else hi=mid;}end=lo;}
      row(day).focus_ms+=end-from;from=end;
    }
  }
  return [...days.values()].sort((a,b)=>b.day.localeCompare(a.day));
}
export function progressCsv(days:ProgressDay[],zone:string):string{
  return ['day,timezone,net_saved_words,positive_deltas,negative_deltas,saved_revisions,focused_seconds',...days.map(d=>[d.day,JSON.stringify(zone),d.net,d.added,d.removed,d.saves,Math.floor(d.focus_ms/1000)].join(','))].join('\r\n');
}

/** Imports preserve prior activity only when its counts have matching snapshots. */
export function validateProgressImport(events:WritingActivity[],intervals:FocusInterval[],snapshots:SceneSnapshot[]):void{
  if(!Array.isArray(events)||!Array.isArray(intervals)||events.length>1000000||intervals.length>1000000)throw new Error('Progress history exceeds the supported import bound.');
  const versions=new Map(snapshots.map(s=>[JSON.stringify([s.scene_id,s.revision]),s]));
  const ids=new Set<string>(),seen=new Set<string>();
  for(const e of events){validateActivity(e);const key=JSON.stringify([e.scene_id,e.revision]);
    if(ids.has(e.id)||seen.has(key))throw new Error('Duplicate progress identity.');ids.add(e.id);seen.add(key);
    const current=versions.get(key),previous=versions.get(JSON.stringify([e.scene_id,e.revision-1]));
    if(!current||(e.revision>1&&!previous)||wordCount(current.plain_text)!==e.after_words||(e.revision===1?0:wordCount(previous!.plain_text))!==e.before_words)throw new Error('Activity word counts do not match immutable snapshots.');
  }
  const focusIds=new Set<string>();let end=0;
  for(const interval of [...intervals].sort((a,b)=>a.started_at-b.started_at)){validateFocusInterval(interval);
    if(focusIds.has(interval.id)||interval.started_at<end)throw new Error('Duplicate or overlapping focus intervals.');focusIds.add(interval.id);end=interval.ended_at;
  }
}
