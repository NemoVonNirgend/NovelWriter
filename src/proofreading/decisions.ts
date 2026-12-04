/** Pure occurrence/vocabulary helpers shared by the hook and regressions. */
import { normalizeProofText } from '../domain/proofPreferences';
import type { ProofIssue } from './types';
export function occurrenceKey(scene:string,block:string,text:string,issue:ProofIssue):string {
  // Block text is deliberate: a changed block invalidates a temporary ignore.
  // Block IDs/ranges distinguish repetitions; scene/session ownership is held
  // by the caller. No manuscript text is persisted by this transient key.
  return JSON.stringify([scene,block,text,issue.from,issue.to,issue.producer??issue.kind,issue.rule??issue.key,issue.key]);
}
export class TemporaryProofIgnores {
  private scope='';private ignored=new Set<string>();
  setScope(scope:string):void {if(this.scope!==scope){this.scope=scope;this.ignored.clear();}}
  add(key:string):void {if(this.ignored.size>=2000&&!this.ignored.has(key))throw new Error('The session ignore limit is reached. Show ignored findings again before adding more.');this.ignored.add(key);}
  has(key:string):boolean{return this.ignored.has(key);}
  clear():void{this.ignored.clear();}
  get size():number{return this.ignored.size;}
}
/** Source vocabulary is matched as a complete name/alias, not as globally
 * accepted component words. Case-sensitive matching avoids a fantasy proper
 * name accepting an unrelated lowercase typo. Possessives are allowed. */
export function vocabularyRanges(text:string,names:readonly string[]):Array<{from:number;to:number}> {
  const out:Array<{from:number;to:number}>=[];

  for(const name of new Set(names.filter(n=>n.length>1&&n.length<=200))){
    for(let at=text.indexOf(name);at>=0;at=text.indexOf(name,at+name.length)){
      let end=at+name.length;
      if(/^(?:'s|’s)(?![\p{L}\p{M}])/u.test(text.slice(end)))end+=2;
      if(!wordBoundaryCharacterBefore(text,at)&&!wordBoundaryCharacterAfter(text,end))out.push({from:at,to:end});
    }
  }
  return out;
}
export function isAuthorWord(known:ReadonlySet<string>,word:string):boolean{return known.has(normalizeProofText(word).replace(/'s$|'$/u,''));}
export function nextIssueIndex(issues:readonly {pos:number;end:number;key:string}[],cursor:number,direction:1|-1,activeKey?:string|null):number {
  if(!issues.length)return -1;
  const active=activeKey?issues.findIndex(i=>i.key===activeKey):-1;
  if(active>=0)return (active+direction+issues.length)%issues.length;
  if(direction===1){const i=issues.findIndex(x=>x.pos>=cursor);return i<0?0:i;}
  for(let i=issues.length-1;i>=0;i--)if(issues[i].end<=cursor)return i;
  return issues.length-1;
}

const wordCharacter=(c:string)=>/[\p{L}\p{M}\p{N}'’\-]/u.test(c);
export function wordBoundaryCharacterBefore(text:string,at:number):boolean{
 if(at<=0)return false;const last=text.charCodeAt(at-1);return wordCharacter(text.slice(at-(last>=0xdc00&&last<=0xdfff&&at>=2?2:1),at));
}
export function wordBoundaryCharacterAfter(text:string,at:number):boolean{return at<text.length&&wordCharacter(String.fromCodePoint(text.codePointAt(at)!));}
