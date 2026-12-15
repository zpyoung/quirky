import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { LaunchResult, WorkStatus } from '../issues/workflows/workflow-launch-ports'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'

/** How many failed recoveries of one step a launcher tolerates before it tries to give up on the create. */
export const RESUME_FAILURES_BEFORE_ABANDON = 3

/** Checks that run before a create's first effect; a failure of one of them proves nothing was made. */
const REFUSAL_REASONS: Record<string, true> = {
  workspace_in_other_workstream: true,
  tracker_already_linked: true,
  tracker_not_found: true,
  workstream_name_required: true
}

export function refusalOf(error: unknown): { code: string; reason: string } | null {
  return error instanceof PublicRpcError && Object.hasOwn(REFUSAL_REASONS, error.reason)
    ? { code: error.reason, reason: error.message }
    : null
}

export function refused(code: string, reason: string): LaunchResult {
  return { status: 'refused', code, reason }
}

/** How an ordinary workstream stands: failed when archived, running otherwise. */
export function workstreamStatus(record: Workstream): WorkStatus {
  if (record.archivedAt !== null) {
    return { state: 'failed', reason: 'the workstream was archived' }
  }
  return { state: 'running', attention: null }
}

/** Counts failed recoveries per step key so a launcher knows when to try to give up on a create. */
export class ResumeFailures {
  private readonly counts = new Map<string, number>()

  /** Records a failure and says whether the limit is now reached. */
  record(stepKey: string): boolean {
    const next = (this.counts.get(stepKey) ?? 0) + 1
    this.counts.set(stepKey, next)
    return next >= RESUME_FAILURES_BEFORE_ABANDON
  }

  clear(stepKey: string): void {
    this.counts.delete(stepKey)
  }
}
