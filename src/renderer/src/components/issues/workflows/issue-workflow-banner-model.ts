import {
  WORKFLOW_IN_FLIGHT_RUN_STATES,
  type WorkflowHoldReason,
  type WorkflowRunSummary
} from '../../../../../shared/issues/workflows/workflow-run-types'

export type IssueBannerKind =
  | 'pending'
  | 'pending-wait'
  | 'held-branch'
  | 'abandoned'
  | 'held-chain'
  | 'held-paused'
  | 'queued'
  | 'starting'
  | 'active'
  | 'waiting'
  | 'needs-attention'
  | 'failed'
  | 'dropped'
  | 'ended'

export type IssueBannerAction =
  | 'approve'
  | 'dismiss'
  | 'release'
  | 'release-against-base'
  | 'remove'
  | 'retry'
  | 'open-run'
  | 'edit-workflow'

export type IssueBannerTone = 'accent' | 'warning' | 'destructive' | 'muted' | 'success'

export type IssueBannerModel = {
  kind: IssueBannerKind
  tone: IssueBannerTone
  actions: IssueBannerAction[]
}

const HOLD_ORDER: readonly WorkflowHoldReason[] = [
  'branch',
  'chain-depth',
  'paused',
  'workflow-paused'
]

/** A run's holds with the one that blocks it most specifically first. */
export function orderedHolds(holds: WorkflowRunSummary['holds']): WorkflowRunSummary['holds'] {
  return holds.toSorted(
    (left, right) => HOLD_ORDER.indexOf(left.reason) - HOLD_ORDER.indexOf(right.reason)
  )
}

function heldModel(run: WorkflowRunSummary): IssueBannerModel {
  const [first] = orderedHolds(run.holds)
  if (first?.reason === 'branch') {
    return run.guard?.status === 'abandoned'
      ? { kind: 'abandoned', tone: 'destructive', actions: ['release-against-base', 'dismiss'] }
      : { kind: 'held-branch', tone: 'warning', actions: ['release', 'dismiss'] }
  }
  if (first?.reason === 'chain-depth') {
    return { kind: 'held-chain', tone: 'warning', actions: ['release', 'dismiss'] }
  }
  return { kind: 'held-paused', tone: 'warning', actions: ['dismiss'] }
}

/** The banner state and the one or two actions that fit a run's state. */
export function issueBannerModel(run: WorkflowRunSummary): IssueBannerModel {
  const live = run.state === 'active' || run.state === 'launching'
  if (live && run.needsAttention) {
    return { kind: 'needs-attention', tone: 'warning', actions: ['open-run'] }
  }
  switch (run.state) {
    case 'pending': {
      const kind = run.offer?.kind === 'wait' ? 'pending-wait' : 'pending'
      return {
        kind,
        tone: 'accent',
        actions: run.offer?.status === 'open' ? ['approve', 'dismiss'] : ['dismiss']
      }
    }
    case 'held':
      return heldModel(run)
    case 'queued':
      return { kind: 'queued', tone: 'muted', actions: ['remove'] }
    case 'advancing':
    case 'launching':
      return { kind: 'starting', tone: 'success', actions: ['open-run'] }
    case 'active':
      return { kind: 'active', tone: 'success', actions: ['open-run'] }
    case 'waiting':
      return { kind: 'waiting', tone: 'success', actions: ['open-run'] }
    case 'failed':
      return { kind: 'failed', tone: 'destructive', actions: ['retry', 'edit-workflow'] }
    case 'dropped':
      return { kind: 'dropped', tone: 'muted', actions: [] }
    default:
      return { kind: 'ended', tone: 'muted', actions: [] }
  }
}

function isInFlight(run: WorkflowRunSummary): boolean {
  return WORKFLOW_IN_FLIGHT_RUN_STATES.includes(run.state)
}

/**
 * The run the banner speaks for and the runs that sit beside it. A finished claiming run only
 * speaks when it failed or was dropped and nothing newer replaced it.
 */
export function selectIssueBannerRuns(runs: readonly WorkflowRunSummary[]): {
  primary: WorkflowRunSummary | null
  alsoRuns: WorkflowRunSummary[]
} {
  const newestFirst = runs.toSorted((left, right) => right.updatedAt - left.updatedAt)
  const inFlight = newestFirst.filter(isInFlight)
  const claiming = inFlight.find((run) => run.claiming)
  const alsoRuns = inFlight.filter((run) => run !== claiming)
  if (claiming) {
    return { primary: claiming, alsoRuns }
  }
  const latest = newestFirst.find((run) => run.claiming && !isInFlight(run))
  const speaks = latest?.state === 'failed' || latest?.state === 'dropped'
  return { primary: speaks && latest ? latest : null, alsoRuns }
}
