import {
  judgeRecoveryAction,
  recoveryRefusalText,
  type RecoveryCheckResult,
  type RecoveryCommand,
  type RecoveryItem,
  type RecoveryOutcome,
  type RecoveryRefusal,
  type RecoveryState
} from '@quirky/plugin-sdk/recovery-state'
import type { ScopeGetResult } from '../contracts/workstreams-scope-v1'
import { withinScopeSyncDeadline } from '../scope-sync-deadline'
import { syncScopeEvents } from '../worker-scope-events'
import type { BackgroundTickClock } from './background-tick-clock'
import type { PipelineEngine } from './pipeline-engine'
import type { RunRecoveryGuard } from './run-recovery-guard'
import {
  callerRecoveryBlock,
  describeRunRecovery,
  reportedStart,
  type RecoveryCaller
} from './run-recovery-state'
import type { PipelineRunRecord } from './run-state'
import type { PipelineRunStore } from './run-store'
import type { WorkstreamsScopePort } from './scope-port'
import { readStageWaitStatus } from './stage-wait-status'
import { finalizeTerminalRun } from './stage-transitions'
import { resendSavedQuestion, startDueAgent } from './waiting-stage-resume'

const REACH_MS = 5_000
const SYNC_MS = 10_000

const APPLIED_TEXT = {
  reconcile: 'Quirky checked this again. Showing the current state.',
  cancel: 'This run is stopped.',
  retry: 'Quirky ran the check again. Showing the current state.'
}
const CHECK_RESULT_TEXT: Record<RecoveryCheckResult, string> = {
  passed: 'The check passed. Showing the current state.',
  failed: 'The check ran again and did not pass.',
  'needs-approval': APPLIED_TEXT.retry,
  'check-error': 'The check ran again and could not finish.',
  'stale-discarded': 'The run or its workstream changed, so no result was saved.'
}

export type RunRecoveryCommand = RecoveryCommand & {
  runId: string
  action: keyof typeof APPLIED_TEXT
}

export type RunRecoveryDeps = {
  runs: PipelineRunStore
  engine: PipelineEngine
  scope: WorkstreamsScopePort
  clock: BackgroundTickClock
  guard: RunRecoveryGuard
  caller: RecoveryCaller
}

type Judged =
  | { ok: true; item: RecoveryItem; run: PipelineRunRecord }
  | { ok: false; reason: RecoveryRefusal }

function describe(
  { runs, clock, caller }: RunRecoveryDeps,
  run: PipelineRunRecord,
  wait: Awaited<ReturnType<typeof readStageWaitStatus>>
): RecoveryState {
  return describeRunRecovery(runs, run, { caller, wait, clock, nowMs: Date.now() })
}

/** Awaits nothing, so what it allows is still true when the caller acts in the same turn. */
function judge(deps: RunRecoveryDeps, projectKey: string, command: RunRecoveryCommand): Judged {
  const run = deps.runs.getRun(projectKey, command.runId)
  if (!run) {
    return { ok: false, reason: 'wrong-scope' }
  }
  // who a question waits on never decides whether an action is still allowed.
  const judged = judgeRecoveryAction(describe(deps, run, { state: 'none' }), command)
  return judged.ok ? { ...judged, run } : judged
}

/** These only read saved answers or repeat a release, so a workstream that has ended allows them. */
function needsLiveScope({ subject, cause }: RecoveryItem): boolean {
  return (
    cause === 'question_sending' ||
    subject.kind === 'stage-check' ||
    (subject.kind === 'stage-launch' && cause !== 'start_not_confirmed')
  )
}

function holdsScope(run: PipelineRunRecord, fetched: ScopeGetResult): boolean {
  return (
    run.lease !== null &&
    fetched.found &&
    fetched.snapshot.active &&
    (run.oneOff === null || fetched.snapshot.members.length > 0) &&
    fetched.snapshot.lifecycleEpoch === run.scopeEpoch
  )
}

async function retryCheck(
  engine: PipelineEngine,
  run: PipelineRunRecord
): Promise<RecoveryCheckResult> {
  const stageId = run.currentStageId!
  const state = run.stages[stageId]!
  const { outcome } = await engine.advanceStage(run.projectKey, {
    runId: run.runId,
    stageId,
    handoffNote: state.handoffNote ?? undefined,
    handoffId: reportedStart(state),
    expectedRevision: run.revision,
    askedByPerson: true
  })
  return outcome
}

async function dispatch(
  { runs, engine, scope }: RunRecoveryDeps,
  { item, run }: Extract<Judged, { ok: true }>,
  memberKey: string | undefined
): Promise<RecoveryCheckResult | void> {
  if (item.subject.kind === 'stage-check') {
    return retryCheck(engine, run)
  }
  if (item.subject.kind === 'workspace-release') {
    return finalizeTerminalRun(scope, run, runs)
  }
  if (item.cause === 'question_sending') {
    return resendSavedQuestion({ runs, scope }, run)
  }
  if (needsLiveScope(item)) {
    return memberKey === undefined ? undefined : startDueAgent(engine, run, memberKey)
  }
  const deadline = Date.now() + SYNC_MS
  const bounded: WorkstreamsScopePort = {
    ...scope,
    changes: (...args) => withinScopeSyncDeadline(deadline, () => scope.changes(...args))
  }
  return syncScopeEvents(run.projectKey, { runs, engine, scope: bounded }, deadline)
}

const REFUSED_BY_ENGINE: Record<string, RecoveryRefusal> = {
  stale_run_revision: 'stale-revision',
  stage_gate_in_progress: 'in-progress',
  stage_worker_unconfirmed: 'unsupported-capability'
}

function engineRefusal(error: unknown): RecoveryRefusal {
  const code = error instanceof Error ? error.message.split(':')[0]! : ''
  if (!Object.hasOwn(REFUSED_BY_ENGINE, code)) {
    throw error
  }
  return REFUSED_BY_ENGINE[code]!
}

type Attempted = { refusal: RecoveryRefusal | null; checkResult?: RecoveryCheckResult }

async function act(
  deps: RunRecoveryDeps,
  projectKey: string,
  command: RunRecoveryCommand
): Promise<Attempted> {
  const { guard, scope } = deps
  const { runId, itemId } = command
  const first = judge(deps, projectKey, command)
  if (!first.ok) {
    return { refusal: first.reason }
  }
  if (guard.wasJustTried(runId, itemId, Date.now())) {
    return { refusal: 'recently-tried' }
  }
  const fetched = await withinScopeSyncDeadline(Date.now() + REACH_MS, () =>
    scope.get(projectKey, first.run.scopeId)
  ).catch(() => null)
  if (!fetched) {
    return { refusal: 'owner-unreachable' }
  }
  const judged = judge(deps, projectKey, command)
  if (!judged.ok) {
    return { refusal: judged.reason }
  }
  if (needsLiveScope(judged.item) && !holdsScope(judged.run, fetched)) {
    return { refusal: 'lease-lost' }
  }
  guard.noteTry(runId, itemId, Date.now())
  const memberKey = fetched.found ? fetched.snapshot.members[0]?.memberKey : undefined
  try {
    const checkResult = await dispatch(deps, judged, memberKey)
    return checkResult ? { refusal: null, checkResult } : { refusal: null }
  } catch (error) {
    return { refusal: engineRefusal(error) }
  }
}

/** Stops at once, without asking the workstream first, because it may be what can't be reached. */
async function cancel(
  deps: RunRecoveryDeps,
  projectKey: string,
  command: RunRecoveryCommand
): Promise<RecoveryRefusal | null> {
  const judged = judge(deps, projectKey, command)
  if (!judged.ok) {
    return judged.reason
  }
  await deps.engine.stopRun(projectKey, command.runId, 'stopped')
  return null
}

/**
 * Does what a person asked about one item of a run, if that item is still what they saw. Every
 * answer carries the state read afterwards, so a refused device shows what is true now.
 */
export async function recoverRun(
  deps: RunRecoveryDeps,
  projectKey: string,
  command: RunRecoveryCommand
): Promise<RecoveryOutcome> {
  const { action, runId } = command
  let attempted: Attempted
  if (callerRecoveryBlock(deps.caller, action)) {
    attempted = { refusal: 'not-permitted' }
  } else if (action === 'cancel') {
    attempted = { refusal: await cancel(deps, projectKey, command) }
  } else {
    const held = await deps.guard.hold(projectKey, runId, () => act(deps, projectKey, command))
    attempted = held?.value ?? {
      refusal: judgedRefusal(deps, projectKey, command) ?? 'in-progress'
    }
  }
  const { refusal, checkResult } = attempted
  const wait = await readStageWaitStatus(deps.scope, deps.runs.getRun(projectKey, runId))
  const run = deps.runs.getRun(projectKey, runId)
  const recovery = run && describe(deps, run, wait)
  return refusal
    ? { status: 'refused', reason: refusal, text: recoveryRefusalText(refusal), recovery }
    : checkResult
      ? { status: 'applied', checkResult, text: CHECK_RESULT_TEXT[checkResult], recovery }
      : { status: 'applied', text: APPLIED_TEXT[action], recovery }
}

/** Something stale stays stale, however busy the run is. */
function judgedRefusal(
  deps: RunRecoveryDeps,
  projectKey: string,
  command: RunRecoveryCommand
): RecoveryRefusal | null {
  const judged = judge(deps, projectKey, command)
  return judged.ok ? null : judged.reason
}
