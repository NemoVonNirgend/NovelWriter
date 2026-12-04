import {useEffect,useMemo,useRef,useState} from 'react';
import type {Repository} from '../adapters/repository';
import type {ProofPreferenceEnvelope} from '../domain/proofPreferences';
import {createProofPreferenceSession} from './proofPreferenceSession';
export function useBookProofPreferences(repo:Repository,instance:number,initial:ProofPreferenceEnvelope|undefined,projectId:string|null){
  const [,render]=useState(0),start=useRef(initial);start.current=initial;
  const owner=useMemo(()=>createProofPreferenceSession(repo,start.current,()=>render(n=>n+1)),[repo,instance,projectId]);
  useEffect(()=>{if(instance&&projectId)owner.activate();return()=>owner.retire();},[owner,instance,projectId]);
  return owner;
}
