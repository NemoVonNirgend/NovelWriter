// Analysis job monitor: state-machine visibility plus cancellation. Mock mode
// must show that no network is involved.

import type { AnalysisJob, JobState } from '../domain/types';

const STATE_LABEL: Record<JobState, string> = {
  queued: 'queued',
  running: 'running…',
  succeeded: 'done',
  failed: 'failed',
  declined: 'declined by provider (terminal)',
  cancelled: 'cancelled',
  obsolete: 'discarded (obsolete)',
};

export function JobsPanel({ jobs, providerLabel, isMock, onCancel }: {
  jobs: AnalysisJob[];
  providerLabel: string;
  isMock: boolean;
  onCancel: (jobId: string) => void;
}) {
  const ordered = [...jobs].sort((a, b) => b.created_at - a.created_at).slice(0, 30);
  return (
    <section className="jobs-panel" aria-label="Analysis jobs">
      <h3>Analysis</h3>
      <p className={`provider-label ${isMock ? 'mock' : ''}`}>
        {providerLabel}
        {isMock && ' · offline · no network requests'}
      </p>
      {ordered.length === 0 && <p className="muted">No analysis jobs yet. Jobs run after committed scene saves — or request a deliberate reanalysis from the scene header.</p>}
      <ul>
        {ordered.map((job) => (
          <li key={job.job_id} className={`job job-${job.state}`}>
            <span className="job-scene">{job.scene_id} r{job.input_revision}</span>
            <span className={`job-state state-${job.state}`}>{STATE_LABEL[job.state]}</span>
            {job.attempts > 0 && <span className="muted">· attempt {job.attempts}</span>}
            {(job.state === 'queued' || job.state === 'running') && (
              <button type="button" onClick={() => onCancel(job.job_id)}>cancel</button>
            )}
            {job.error && <div className="job-error" title={job.error}>{job.error}</div>}
          </li>
        ))}
      </ul>
    </section>
  );
}
