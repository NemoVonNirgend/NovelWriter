/** Runs the local proofreading layers over the open scene and places the AI
 *  proofreader's saved findings, as editor decorations. Local checks rerun a
 *  moment after typing stops; nothing here sends text anywhere. */
import { useEffect, useRef, useState } from 'react';
import { plainDocJson } from '../editor/blockFormat';
import {useHarperGrammar} from './useHarperGrammar';
import type { Editor } from '@tiptap/react';
import { addToDictionary, useAppPrefs } from '../services/appPrefs';
import { checkBlockIssues, locateQuote, resolveOverlaps, sceneContext } from './check';
import { decorationsFor, proofKey } from './extension';
import { isEnglish, loadCommonWords, loadSpeller, UNICODE_WORD } from './spelling';
import type { Speller } from './spelling';
import type { PlacedIssue } from './extension';
import {TemporaryProofIgnores,occurrenceKey} from './decisions';
import {normalizeProofText,emptyProofPreferences} from '../domain/proofPreferences';
import type {ProofPreferences,ProofPreferenceAction} from '../domain/proofPreferences';
import { matchesSavedDocument } from '../domain/annotations';
import type { AiFinding, EditorialAnnotation, ProofIssue } from './types';

export interface ProofreadingInput {
  scope?:string;
  sceneId?:string;
  book?:ProofPreferences;
  onBookChoice?:(action:ProofPreferenceAction)=>Promise<void>;
  temporary?:TemporaryProofIgnores;
  /** Exact source-linked names/aliases exempt spelling at matching mentions only. */
  names?: string[];
  /** Saved AI proofreading findings for this scene that are still open. */
  ai?: AiFinding[];
  editorial?: EditorialAnnotation[];
  savedDocument?: string|null;
}

export function useProofreading(editor: Editor | null, input: ProofreadingInput) {
  const prefs = useAppPrefs();
  const [speller, setSpeller] = useState<Speller | null>(null);
  const [common, setCommon] = useState<Set<string> | null>(null);
  const fallbackIgnored=useRef(new TemporaryProofIgnores());
  const ignored=input.temporary??fallbackIgnored.current;
  const scope=input.scope??'standalone';ignored.setScope(scope);
  const [issues,setIssues]=useState<PlacedIssue[]>([]);
  const [generation, setGeneration] = useState(0);
  const live = useRef(input);
  live.current=input;
  // Rerun only when the inputs' content changes, not their identity.
  const inputKey = JSON.stringify([input.names ?? [], input.ai ?? [], input.editorial ?? [], input.savedDocument ?? null,input.scope,input.sceneId,input.book]);
  const lastMarks = useRef('');
  // Grammar rules, the rare-word check and the wording watch are written for English only.
  const english=isEnglish(prefs.dialect);
  const harper=useHarperGrammar(editor,scope,input.sceneId??'scene',prefs.grammar&&english,isEnglish(prefs.dialect)?prefs.dialect:'en-US',input.book?.grammar_exceptions??[]);
  const [spellTick,setSpellTick]=useState(0);
  useEffect(()=>speller?.subscribe?.(()=>setSpellTick(n=>n+1)),[speller]);

  useEffect(() => {
    if (!prefs.spelling) return;
    let cancelled = false;setSpeller(null);
    void loadSpeller(prefs.dialect).then(s => { if (!cancelled) setSpeller(s); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [prefs.spelling, prefs.dialect]);
  useEffect(() => {
    if (!prefs.unusual) return;
    let cancelled = false;
    void loadCommonWords().then(c => { if (!cancelled) setCommon(c); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [prefs.unusual]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const run = () => {
      timer = null;
      if (editor.isDestroyed || editor.view.composing) return;
      const { state } = editor;
      const blocks: Array<{ pos: number; text: string; id: string | null }> = [];
      state.doc.forEach((node, offset) => {
        if (node.isTextblock) blocks.push({ pos: offset + 1, text: node.textBetween(0, node.content.size, '', '\n'), id: (node.attrs as { id?: string }).id ?? null });
      });
      const scene = sceneContext(blocks.map(b => b.text));
      const book=live.current.book??emptyProofPreferences();
      const known=new Set([...prefs.dictionary,...book.spelling_words].map(normalizeProofText));
      const ctx = { speller: prefs.spelling ? speller : null, common: prefs.unusual && english ? common : null, known, ...(english ? {} : { word: UNICODE_WORD }), names:live.current.names??[],preferences:book,counts: scene.counts, ignored:new Set<string>() };
      const savedMatches=matchesSavedDocument(plainDocJson(state.doc),live.current.savedDocument);
      const placed: Array<{ pos: number; issue: ProofIssue }> = [];
      const all:PlacedIssue[]=[];const documentJson=JSON.stringify(plainDocJson(state.doc));
      for (const b of blocks) {
        let issues = checkBlockIssues(b.text, ctx, { spelling: prefs.spelling, grammar: english&&prefs.grammar&&harper.limited, unusual: english&&prefs.unusual });
        if(prefs.grammar&&harper.document===documentJson){const extra=harper.blocks.get(b.id??`position:${b.pos}`)??[];issues.push(...extra);}
        if (savedMatches && b.id) {
          const ai: ProofIssue[] = [];
          for (const f of (prefs.aiProofread ? live.current.ai ?? [] : [])) {
            if (f.block !== b.id) continue;
            const at = locateQuote(b.text, f.quote, f.prefix, f.suffix);
            if (at === null || (f.start !== undefined && at !== f.start)) continue;
            ai.push({ from: at, to: at + f.quote.length, kind: 'ai', producer:'ai-mechanics', message: f.explanation, fixes: [f.replacement], key: `ai:${f.run}:${f.issue}`, ai: { run: f.run, issue: f.issue } });
          }
          for(const f of live.current.editorial??[]){
            if(f.block!==b.id)continue;
            const at=locateQuote(b.text,f.quote,f.prefix,f.suffix);
            if(at===null||at!==f.start)continue;
            ai.push({from:at,to:at+f.quote.length,kind:'editorial',message:f.message,key:`editorial:${f.finding}:${f.block}:${at}`,editorial:{finding:f.finding}});
          }
          issues=[...issues,...ai];
        }
        issues=issues.map(issue=>({...issue,occurrence:occurrenceKey(live.current.sceneId??'scene',b.id??String(b.pos),b.text,issue)})).filter(i=>!ignored.has(i.occurrence!));
        for(const i of issues)all.push({...i,key:i.occurrence!,pos:b.pos+i.from,end:b.pos+i.to,documentJson,original:b.text.slice(i.from,i.to)});
        for (const issue of resolveOverlaps(issues)) placed.push({ pos: b.pos, issue:{...issue,key:issue.occurrence!} });
      }
      // Skip no-op updates: any dispatch rewrites the DOM selection from state.
      const signature = JSON.stringify([documentJson,all.map(i=>[i.pos,i.end,i.kind,i.key,i.message,i.fixes])]);
      if (signature === lastMarks.current) return;
      lastMarks.current = signature;
      setIssues(all.sort((a,b)=>a.pos-b.pos||a.end-b.end||a.kind.localeCompare(b.kind)));
      editor.view.dispatch(editor.state.tr.setMeta(proofKey, decorationsFor(editor.state, placed)).setMeta('addToHistory', false));
    };
    const schedule = () => { setIssues([]);lastMarks.current=''; if (timer) clearTimeout(timer); timer = setTimeout(run, 450); };
    lastMarks.current='';run();
    editor.on('update', schedule);
    return () => { if (timer) clearTimeout(timer); editor.off('update', schedule); };
  }, [editor, speller, spellTick, english, common, prefs.spelling, prefs.grammar, prefs.unusual, prefs.aiProofread, prefs.dictionary, inputKey, generation,ignored,scope,harper.document,harper.blocks,harper.limited]);

  return {
    speller,issues,grammar:harper,
    ignore:(issue:ProofIssue)=>{if(issue.occurrence)ignored.add(issue.occurrence);setGeneration(g=>g+1);},
    clearIgnores:()=>{ignored.clear();setGeneration(g=>g+1);},
    ignoredCount:ignored.size,
    // The cached base dictionary is never mutated with author additions.
    addWord:(word:string)=>{addToDictionary(word);setGeneration(g=>g+1);},
    choose:input.onBookChoice,
  };
}
