// One owned worker per project-open instance. Cancellation aborts cooperative
// transport AND fences noncooperative results. Job provenance selects transport,
// never the reverse. No model receives or chooses project/run authority.
import type { Repository } from '../adapters/repository';
import { blocksFromDoc, parseDoc } from '../domain/editorProjection';
import { EXTRACTION_TASK, SCHEMA_VERSION } from '../domain/types';
import type { AnalysisJob } from '../domain/types';
import { validateAndEnrich, ValidationError } from '../domain/validation';
import type { AnalysisProvider } from './provider';

export interface QueueEvents {
  onJobsChanged: () => void | Promise<void>;
  onQueueError?: (message: string) => void;
}
export interface QueueAuthorization {
  /** Rechecked after suspension points, before transport and before application. */
  isAuthorized: (job: AnalysisJob) => boolean;
}
interface Attempt {
  jobId: string; generation: number; controller: AbortController;
  cancelled: boolean; token?: string; job?: AnalysisJob; promise: Promise<void>;
}
const MAX_DETACHED_CALLS = 4;
export class AnalysisQueue {
  private timer: ReturnType<typeof setInterval> | null = null;
  private generation = 0;
  private enabled = true;
  private scheduling = false;
  private foregroundHolds = new Set<symbol>();
  private foregroundWaiters = new Set<() => void>();
  /** Foreground chat may read the notebook without a background extraction
   * changing identities underneath it. Already-sent requests are not recalled;
   * their application waits, and queued work resumes without being cancelled. */
  holdForForeground(): () => void {
    const token=Symbol('conversation');this.foregroundHolds.add(token);
    return () => {if(!this.foregroundHolds.delete(token))return;
      if(!this.foregroundHolds.size){for(const wake of this.foregroundWaiters)wake();this.foregroundWaiters.clear();if(this.timer&&this.enabled)void this.tick(this.generation);}
    };
  }
  private async waitForForeground(e:Attempt):Promise<void>{
    while(this.foregroundHolds.size&&this.alive(e))await new Promise<void>(resolve=>{
      const wake=()=>{this.foregroundWaiters.delete(wake);e.controller.signal.removeEventListener('abort',wake);resolve();};
      this.foregroundWaiters.add(wake);e.controller.signal.addEventListener('abort',wake,{once:true});
      if(e.controller.signal.aborted)wake();
    });
  }
  private inflight = new Map<string, Attempt>();
  private retryAt = new Map<string, number>();
  private readonly repo: Repository;
  private readonly provider: AnalysisProvider;
  private readonly events: QueueEvents;
  private readonly authorization?: QueueAuthorization;
  constructor(repo: Repository, provider: AnalysisProvider, events: QueueEvents, authorization?: QueueAuthorization) {
    this.repo = repo; this.provider = provider; this.events = events; this.authorization = authorization;
  }

  start(intervalMs = 1200): void {
    if (this.timer) return;
    this.enabled = true;
    const gen = ++this.generation;
    this.timer = setInterval(() => void this.tick(gen), intervalMs);
    void this.tick(gen);
  }
  /** Returns when owned storage attempts are settled, not when ignored network
   *  work finishes. Previously transmitted bytes cannot be recalled. */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null; this.enabled = false; this.generation += 1;
    const entries = [...this.inflight.values()];
    for (const e of entries) { e.cancelled = true; e.controller.abort(); }
    await Promise.all(entries.map(e => this.cancelOwned(e)));
  }
  get isRunning(): boolean { return this.enabled && (this.scheduling || [...this.inflight.values()].some(e => !e.cancelled)); }

  async cancel(jobId: string): Promise<void> {
    const entries = [...this.inflight.values()].filter(e => e.jobId === jobId && !e.cancelled);
    for (const e of entries) { e.cancelled = true; e.controller.abort(); }
    if (entries.length) await Promise.all(entries.map(e => this.cancelOwned(e)));
    else await this.repo.cancelJob(jobId);
    if (this.enabled) await this.events.onJobsChanged();
    if (this.enabled) void this.tick(this.generation);
  }
  async tickForTests(): Promise<void> {
    await Promise.allSettled([...this.inflight.values()].filter(e => !e.cancelled).map(e => e.promise));
    await this.tick(this.generation);
  }
  async drainForTests(): Promise<void> {
    await Promise.allSettled([...this.inflight.values()].filter(e => !e.cancelled).map(e => e.promise));
  }
  private alive(e: Attempt): boolean {
    return this.enabled && !e.cancelled && e.generation === this.generation &&
      (!e.job || !this.authorization || this.authorization.isAuthorized(e.job));
  }
  private async cancelOwned(e: Attempt): Promise<void> {
    if (!e.token) return; // claim not yet returned; process() settles it afterward
    try { await this.repo.cancelJob(e.jobId, e.token); } catch { /* retired/reclaimed attempt */ }
  }
  private matches(job: AnalysisJob): boolean {
    return job.task === EXTRACTION_TASK && job.provider_id === this.provider.id &&
      job.schema_version === (this.provider.schemaVersion ?? SCHEMA_VERSION) &&
      (!this.provider.promptVersion || job.prompt_version === this.provider.promptVersion) &&
      (!this.authorization || this.authorization.isAuthorized(job));
  }
  private async tick(gen: number): Promise<void> {
    if (!this.enabled || gen !== this.generation || this.scheduling || this.foregroundHolds.size) return;
    this.scheduling = true;
    try {
      const jobs = await this.repo.listJobs();
      if (!this.enabled || gen !== this.generation) return;
      if ([...this.inflight.values()].some(e => !e.cancelled) || this.inflight.size >= MAX_DETACHED_CALLS) return;
      const job = jobs.find(j => j.state === 'queued' && this.matches(j) && (this.retryAt.get(j.job_id) ?? 0) <= Date.now());
      if (!job) return;
      const key = `${job.job_id}:${crypto.randomUUID()}`;
      const entry: Attempt = { jobId: job.job_id, generation: gen, controller: new AbortController(), cancelled: false, promise: Promise.resolve() };
      this.inflight.set(key, entry);
      entry.promise = this.process(entry).catch(() => {
        if (this.alive(entry)) this.events.onQueueError?.('Analysis could not finish. Inspect the Jobs panel and retry explicitly.');
      }).finally(() => { if (this.inflight.get(key) === entry) this.inflight.delete(key); });
    } catch {
      if (this.enabled && gen === this.generation) this.events.onQueueError?.('Analysis scheduler unavailable; manuscript saving is unaffected.');
    } finally { this.scheduling = false; }
  }
  private async process(e: Attempt): Promise<void> {
    try {
      if (!this.alive(e)) return;
      e.job = await this.repo.claimJob(e.jobId);
      e.token = e.job.attempt_token ?? undefined;
      if (!this.alive(e) || !this.matches(e.job)) { await this.cancelOwned(e); return; }
      const job = e.job;
      const snapshot = await this.repo.getSnapshot(job.scene_id, job.input_revision);
      if (!this.alive(e)) { await this.cancelOwned(e); return; }
      const state = await this.repo.refreshState();
      if (!this.alive(e)) { await this.cancelOwned(e); return; }
      const doc = parseDoc(snapshot.head_json);
      if (!doc) throw new ValidationError('Invalid stored scene document');
      const blocks = blocksFromDoc(doc);
      const candidates = state.entities.filter(x => !x.stale && snapshot.plain_text.toLocaleLowerCase().includes(x.name.toLocaleLowerCase())).slice(0, 100);
      // Last authority check occurs immediately before request creation.
      await this.waitForForeground(e);
      if (!this.alive(e)) { await this.cancelOwned(e); return; }
      const reply = await this.provider.extractScene({ scene_id: job.scene_id, scene_revision: job.input_revision,
        content_hash: snapshot.content_hash, text: snapshot.plain_text,
        blocks: blocks.map(b => ({ id: b.uid, text: b.text })),
        entities: candidates.map(x => ({ entity_id: x.entity_id, name: x.name, kind: x.kind })),
        prompt_version: job.prompt_version, schema_version: job.schema_version, signal: e.controller.signal });
      if (!this.alive(e)) { await this.cancelOwned(e); return; }
      await this.waitForForeground(e);
      if (!this.alive(e)) { await this.cancelOwned(e); return; }
      if (reply.kind === 'declined') await this.repo.declineJob(e.jobId, reply.reason, e.token);
      else if (reply.kind === 'error') {
        if (reply.code === 'cancelled') await this.cancelOwned(e);
        else {
          this.retryAt.set(e.jobId, Date.now() + (reply.retryAfterMs ?? Math.min(30_000, 1000 * 2 ** job.attempts)));
          await this.repo.failJob(e.jobId, `${reply.code}: ${reply.message}`, e.token, reply.retryable);
        }
      } else {
        if (!this.provider.isMock && ['project_id','scene_id','scene_revision','source_content_hash','attempt_token'].some(k => k in reply.result)) {
          throw new ValidationError('Model output contains application-owned authority');
        }
        const raw = { ...reply.result, project_id: job.project_id, scene_id: job.scene_id,
          scene_revision: job.input_revision, source_content_hash: snapshot.content_hash };
        const enriched = await validateAndEnrich(raw, { project_id: job.project_id, scene_id: job.scene_id,
          scene_revision: job.input_revision, source_content_hash: snapshot.content_hash, blocks,
          knownEntityIds: new Set(state.entities.map(x => x.entity_id)) });
        if (!this.alive(e)) { await this.cancelOwned(e); return; }
        await this.waitForForeground(e);
        if (!this.alive(e)) { await this.cancelOwned(e); return; }
        await this.repo.completeJob(e.jobId, enriched, e.token);
      }
    } catch (err) {
      if (!this.alive(e)) { await this.cancelOwned(e); return; }
      if (e.token) {
        const schema = err instanceof ValidationError;
        // Avoid logging quotes / provider payloads in normal job diagnostics.
        const message = schema ? 'schema: extraction failed source or schema validation' : 'storage: analysis application failed';
        try { await this.repo.failJob(e.jobId, message, e.token, !schema); } catch { /* stale attempt rejected */ }
      }
    } finally {
      if (this.alive(e)) await this.events.onJobsChanged();
    }
  }
}
