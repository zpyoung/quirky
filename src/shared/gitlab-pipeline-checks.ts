import type { GitLabPipeline, GitLabPipelineJob } from './gitlab-types'
import type { PRCheckDetail } from './github/check-types'
import type { CheckStatus } from './github/pull-request-types'
import { checkRunTimes } from './pr-check-time'

export function mapGitLabPipelineJobStatusToCheckStatus(status: string): PRCheckDetail['status'] {
  const s = status.toLowerCase()
  if (
    s === 'created' ||
    s === 'pending' ||
    s === 'scheduled' ||
    s === 'waiting_for_callback' ||
    s === 'waiting_for_resource' ||
    s === 'preparing'
  ) {
    return 'queued'
  }
  if (s === 'running') {
    return 'in_progress'
  }
  return 'completed'
}

export function mapGitLabPipelineJobStatusToConclusion(
  status: string
): PRCheckDetail['conclusion'] {
  const s = status.toLowerCase()
  if (s === 'success') {
    return 'success'
  }
  if (s === 'failed') {
    return 'failure'
  }
  if (s === 'canceled' || s === 'canceling') {
    return 'cancelled'
  }
  if (s === 'skipped') {
    return 'skipped'
  }
  // Why: manual GitLab jobs are intentionally waiting for a human trigger; calling them pending
  // would make the Checks tab look stuck forever, and action_required flags green MRs as failing.
  if (s === 'manual') {
    return 'neutral'
  }
  if (s === 'action_required') {
    return 'action_required'
  }
  if (
    s === 'created' ||
    s === 'pending' ||
    s === 'running' ||
    s === 'waiting_for_callback' ||
    s === 'waiting_for_resource' ||
    s === 'preparing' ||
    s === 'scheduled'
  ) {
    return 'pending'
  }
  return null
}

const PIPELINE_CONCLUSION: Record<CheckStatus, PRCheckDetail['conclusion']> = {
  success: 'success',
  failure: 'failure',
  pending: 'pending',
  neutral: 'neutral'
}

/** The parent pipeline as a provider link, never a job row: its outcome follows pipeline-level policy. */
export function gitLabPipelineToPRCheck(
  pipeline: GitLabPipeline,
  pipelineLabel = 'Pipeline'
): PRCheckDetail {
  // a reply without a host verdict claims no outcome
  const verdict = pipeline.checkStatus ?? 'neutral'
  return {
    name: `${pipelineLabel} #${pipeline.id}`,
    status:
      verdict === 'pending'
        ? mapGitLabPipelineJobStatusToCheckStatus(pipeline.status)
        : 'completed',
    conclusion: PIPELINE_CONCLUSION[verdict],
    url: pipeline.webUrl ?? null,
    ...checkRunTimes(pipeline.startedAt, pipeline.finishedAt)
  }
}

export function gitLabPipelineJobsToPRChecks(jobs: GitLabPipelineJob[]): PRCheckDetail[] {
  return jobs.map((job) => ({
    name: job.stage ? `${job.stage}: ${job.name}` : job.name,
    status: mapGitLabPipelineJobStatusToCheckStatus(job.status),
    conclusion: mapGitLabPipelineJobStatusToConclusion(job.status),
    url: job.webUrl || null,
    ...checkRunTimes(job.startedAt, job.finishedAt),
    // Truthiness, not != null: the runtime RPC schema requires a positive int.
    ...(job.id
      ? {
          gitlabJobId: job.id,
          ...(job.projectRef ? { gitlabJobProjectRef: job.projectRef } : {})
        }
      : {})
  }))
}
