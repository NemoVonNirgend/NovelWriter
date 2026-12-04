import type { MaintenanceClaim } from '../domain/maintenance';
import { preserveReferenceDocuments } from '../domain/documentation';
import type { ReferenceAction } from '../domain/referenceLibrary';
import { createRecoveryJournal } from './recoveryJournal';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Repository } from '../adapters/repository';
import { newWorkspace, validateWorkspace } from '../domain/workspace';
import type { AuthorWorkspace, WorkspaceEnvelope } from '../domain/workspace';
/** Autosave planning separately from prose. Acknowledgments never replace newer local edits. */
export function useAuthorWorkspace(repo: Repository, instance: number, initial: WorkspaceEnvelope | undefined, projectId: string | null = null) {
    const [, render] = useState(0);
    const initialRef = useRef(initial);
    initialRef.current = initial;
    const owner = useMemo(() => {
        const start = structuredClone(initialRef.current ?? newWorkspace());
        start.document=validateWorkspace(start.document);
        let recoveryError:string|null=null;
        const journal=projectId?createRecoveryJournal(repo.forSession(),'workspace',projectId,message=>{recoveryError=message;render(n=>n+1);}):null;
        return {
            active: false, sourceBusy: false, journal, get recoveryError(){return recoveryError;}, repo: repo.forSession(), document: start.document, revision: start.revision, generation: 0, ack: 0,
            error: null as string | null, pending: null as Promise<boolean> | null, timer: null as ReturnType<typeof setTimeout> | null,
        };
    }, [repo, instance, projectId]);
    const current = useRef(owner);
    current.current = owner;
    const notify = useCallback(() => { if (current.current === owner && owner.active)
        render(n => n + 1); }, [owner]);
    const flush = useCallback(async (): Promise<boolean> => {
        if (!owner.active)
            return false;
        if (owner.timer) {
            clearTimeout(owner.timer);
            owner.timer = null;
        }
        while (owner.pending) {
            const ok = await owner.pending;
            if (!ok || !owner.active)
                return false;
        }
        if (owner.ack === owner.generation)
            return true;
        const run = async () => {
            while (owner.active && owner.ack < owner.generation) {
                const generation = owner.generation, document = structuredClone(owner.document);
                try {
                    const saved = await owner.repo.saveWorkspace(owner.revision, document);
                    if (!owner.active)
                        return false;
                    owner.revision = saved.revision;
                    owner.ack = generation;
                    owner.journal?.acknowledge(generation,saved.revision);
                    owner.error = null;
                    notify();
                }
                catch (error) {
                    if (owner.active) {
                        owner.error = error instanceof Error ? error.message : String(error);
                        notify();
                    }
                    return false;
                }
            }
            return owner.active;
        };
        owner.pending = run();
        notify();
        try {
            return await owner.pending;
        }
        finally {
            owner.pending = null;
            notify();
        }
    }, [owner, notify]);
    const change = useCallback((edit: (draft: AuthorWorkspace) => void) => {
        if (!owner.active)
            return;
        if(owner.sourceBusy)throw new Error('A reference change is being saved. Try this action again afterward.');
        const next = structuredClone(owner.document);
        edit(next);
        const validated=validateWorkspace(next);
        // A stale recovery UI or model callback must not reactivate old source
        // authority even transiently in the live notebook.
        preserveReferenceDocuments(owner.document,validated);
        owner.document = validated;
        owner.generation++;
        owner.journal?.record(owner.generation,owner.revision,JSON.stringify(owner.document));
        if (owner.timer)
            clearTimeout(owner.timer);
        owner.timer = setTimeout(() => { void flush(); }, 700);
        notify();
    }, [owner, flush, notify]);
    const changeReference = useCallback(async(action:ReferenceAction):Promise<void>=>{
        if(!owner.active||owner.sourceBusy)throw new Error('A reference change is already running or the project is closed.');
        owner.sourceBusy=true;notify();
        try{
            if(!await flush())throw new Error('Save the current notebook before changing a reference.');
            await owner.journal?.flush();
            const result=await owner.repo.changeReference(owner.revision,action);
            if(!owner.active||current.current!==owner)throw new Error('The project changed; the source result was not activated.');
            owner.document=validateWorkspace(result.document);owner.revision=result.revision;
            owner.generation++;owner.ack=owner.generation;owner.error=null;
            owner.journal?.acknowledge(owner.generation,result.revision);
            notify();
        }finally{owner.sourceBusy=false;notify();}
    },[owner,flush,notify]);
    const commitMaintenance=useCallback(async(claim:MaintenanceClaim,expectedRevision:number,document:AuthorWorkspace):Promise<void>=>{
        if(!owner.active||owner.sourceBusy||owner.pending||owner.ack!==owner.generation||owner.revision!==expectedRevision)throw new Error('Maintenance context changed before publication.');
        owner.sourceBusy=true;notify();
        try{
            const result=await owner.repo.finishMaintenance(claim,expectedRevision,document);
            if(!owner.active||current.current!==owner)throw new Error('Maintenance project changed after publication.');
            owner.document=validateWorkspace(result.document);owner.revision=result.revision;
            owner.generation++;owner.ack=owner.generation;owner.error=null;
            owner.journal?.acknowledge(owner.generation,result.revision);notify();
        }finally{owner.sourceBusy=false;notify();}
    },[owner,notify]);
    useEffect(() => { owner.active = instance > 0; owner.journal?.activate(); return () => { owner.active = false; owner.journal?.retire(); if (owner.timer)
        clearTimeout(owner.timer); }; }, [owner, instance]);
    return { document: owner.document, revision: owner.revision, dirty: owner.ack < owner.generation, saving: !!owner.pending, error: owner.error, recoveryError:owner.recoveryError, sourceBusy:owner.sourceBusy, commitMaintenance, changeReference, change, flush,
        snapshot: () => ({ document: structuredClone(owner.document), revision: owner.revision }),
    };
}
