import type { Invocation } from '@quirky/plugin-sdk'
import {
  describeRecoveryState,
  type RecoveryAction,
  type RecoveryBlock,
  type RecoveryCause,
  type RecoveryCounter,
  type RecoveryItemDraft,
  type RecoveryState
} from '@quirky/plugin-sdk/recovery-state'
import type { PipelineStage } from '../domain/pipeline-schema'
import { stageUsesHandoffs } from '../domain/stage-sides'
import { oneOffStageAgentRole } from '../one-off/one-off-stage-launch'
import { sha256Hex } from '../store/pipelines-db'
import type { BackgroundTickClock } from './background-tick-clock'
import type { PipelineRunRecord, StageRunState } from './run-state'
import type { PipelineRunStore } from './run-store'
import { isStageCheckRunning } from './stage-advance'
import { provesUnansweredStart } from './stage-handoff-late-results'
import { STAGE_LAUNCH, unresolvedStageLaunch } from './stage-launch-intent'
import type { StageWaitRead } from './stage-wait-status'
import { isUnnamedSession, START_ASK_LIMIT } from './unconfirmed-start'

type CallerKind = Invocation['kind'] | undefined
type ChangingAction = Exclude<RecoveryAction, 'inspect'>
type Blocks = RecoveryItemDraft['blocked']

export type RunRecoverySources = {
  caller: CallerKind
  wait: StageWaitRead
  clock: BackgroundTickClock
  nowMs: number
}

type CurrentStage = {
  runs: PipelineRunStore
  run: PipelineRunRecord
  stage: PipelineStage
  state: StageRunState
  sources: RunRecoverySources
}

const CALLER_BLOCKS: Partial<Record<NonNullable<CallerKind>, Blocks>> = {
  desktop: {},
  'paired-device': { cancel: 'owner-computer-only' },
  'local-cli': { cancel: 'use-runs-stop', retry: 'person-only' }
}
const READER_BLOCKS: Blocks = {
  reconcile: 'read-only',
  cancel: 'read-only',
  retry: 'read-only'
}

/** Why this caller can never take an action, whatever the run's state. */
export function callerRecoveryBlock(
  caller: CallerKind,
  action: ChangingAction
): RecoveryBlock | undefined {
  return ((caller && CALLER_BLOCKS[caller]) ?? READER_BLOCKS)[action]
}

function blocksFor(caller: CallerKind, blocked: Blocks): Blocks {
  const allowed = caller && CALLER_BLOCKS[caller]
  // what the work itself rules out says more than who is asking.
  return allowed ? { ...allowed, ...blocked } : READER_BLOCKS
}

/** Changes whenever the item does. The basis leaves out what only a slow workstream read can move. */
function itemVersion(run: PipelineRunRecord, id: string, basis: readonly unknown[]): string {
  return sha256Hex(JSON.stringify([run.revision, id, ...basis])).slice(0, 24)
}

type ItemFacts = Pick<RecoveryItemDraft, 'id' | 'cause' | 'subject' | 'nextWake' | 'evidence'> & {
  cause: RecoveryCause
  basis: readonly unknown[]
  since: string | null
  retryPolicy: RecoveryItemDraft['retryPolicy']
  blocked: Blocks
} & Partial<Pick<RecoveryItemDraft, 'uncertainty' | 'tries' | 'decisionId' | 'attempt'>>

function item(
  run: PipelineRunRecord,
  caller: CallerKind,
  { basis, ...facts }: ItemFacts
): RecoveryItemDraft {
  return {
    attempt: null,
    uncertainty: 'none',
    tries: null,
    decisionId: null,
    ...facts,
    version: itemVersion(run, facts.id, basis),
    scope: { workspaceIds: run.oneOff ? [run.oneOff.workspaceId] : null, held: run.lease !== null },
    blocked: blocksFor(caller, facts.blocked)
  }
}

function questionItem({ run, stage, state, sources }: CurrentStage): RecoveryItemDraft | null {
  const { caller, clock, nowMs } = sources
  const pending = state.decisions.find((decision) => decision.state === 'pending')
  const question = pending ?? state.filing?.decision
  if (!question) {
    return null
  }
  const { correlationId } = question
  const isAsked = (read: StageWaitRead) =>
    read.state === 'read'
      ? read.wait.correlationId === correlationId
      : read.state === 'unreadable' && read.correlationId === correlationId
  const wait: StageWaitRead = isAsked(sources.wait) ? sources.wait : { state: 'none' }
  const facts = {
    id: `question:${correlationId}`,
    subject: { kind: 'question' as const, id: correlationId },
    attempt: state.attempts + 1,
    since: question.at,
    basis: ['question', pending?.decisionId ?? null],
    decisionId: pending?.decisionId ?? (wait.state === 'read' ? wait.wait.decisionId : null),
    retryPolicy: 'never' as const
  }
  const evidence = (state: 'available' | 'inaccessible' | 'missing') => [
    { kind: 'question', id: correlationId, state }
  ]
  const answer: Blocks = { retry: 'answer-in-needs-you' }
  const tick = clock.nextWake(nowMs)
  if (!pending) {
    return item(run, caller, {
      ...facts,
      cause: 'question_sending',
      retryPolicy: 'same-operation',
      nextWake: tick,
      evidence: evidence(wait.state === 'read' ? 'available' : 'missing'),
      blocked: { retry: 'not-offered' }
    })
  }
  if (
    pending.kind === 'handoff-paused' &&
    pending.degradedReasons?.includes('start_not_confirmed')
  ) {
    return item(run, caller, {
      ...facts,
      cause: 'start_not_confirmed',
      subject: { kind: 'stage-launch', id: stage.id },
      uncertainty: 'outcome-unknown',
      retryPolicy: 'after-proof',
      nextWake: { kind: 'none' },
      evidence: evidence('available'),
      blocked: answer
    })
  }
  if (wait.state !== 'read') {
    const reason = wait.state === 'unreadable' ? wait.reason : 'unreachable'
    return item(run, caller, {
      ...facts,
      cause: 'question_unreadable',
      uncertainty: reason === 'unreachable' ? 'owner-unreachable' : 'unreadable',
      nextWake: { kind: 'unknown' },
      evidence: evidence(reason === 'not_found' ? 'missing' : 'inaccessible'),
      blocked: answer
    })
  }
  if (wait.wait.state === 'settled') {
    return item(run, caller, {
      ...facts,
      cause: 'question_answered',
      nextWake: tick,
      evidence: evidence('available'),
      blocked: { retry: 'not-offered' }
    })
  }
  const { responder, respondBy } = wait.wait
  const isWithLiaison = responder === 'liaison' && respondBy !== null
  return item(run, caller, {
    ...facts,
    cause: isWithLiaison ? 'question_with_liaison' : 'question_open',
    nextWake: isWithLiaison
      ? { kind: 'scheduled', at: new Date(respondBy).toISOString() }
      : { kind: 'none' },
    evidence: evidence('available'),
    blocked: isWithLiaison ? { retry: 'not-offered' } : answer
  })
}

function checkItem({ runs, run, stage, state, sources }: CurrentStage): RecoveryItemDraft | null {
  if (state.status !== 'checking-gate') {
    return null
  }
  const isRunning = isStageCheckRunning(run.projectKey, run.runId)
  // the engine refuses the same retry, since a second agent could be at work.
  const isAgentUnproven =
    run.oneOff !== null &&
    unresolvedStageLaunch(runs, run, stage.id) !== null &&
    !provesUnansweredStart(state, reportedStart(state))
  return item(run, sources.caller, {
    id: `check:${stage.id}:${state.attempts}`,
    basis: ['check', isRunning],
    cause: isRunning ? 'check_running' : 'check_interrupted',
    subject: { kind: 'stage-check', id: stage.id },
    attempt: state.attempts + 1,
    since: run.updatedAt,
    uncertainty: isRunning ? 'none' : 'outcome-unknown',
    nextWake: { kind: 'none' },
    retryPolicy: 'person',
    evidence: [{ kind: 'check-result', id: null, state: 'missing' }],
    blocked: isRunning
      ? { reconcile: 'in-progress', retry: 'in-progress' }
      : {
          reconcile: 'nothing-to-check',
          ...(isAgentUnproven ? { retry: 'needs-proof' as const } : {})
        }
  })
}

/** The start whose agent already handed the stage over, though nothing confirmed it. */
export function reportedStart({ startingHandoff }: StageRunState): string | undefined {
  return startingHandoff?.unanswered && startingHandoff.reported && !startingHandoff.reportKey
    ? startingHandoff.id
    : undefined
}

function launchItem({ runs, run, stage, state, sources }: CurrentStage): RecoveryItemDraft | null {
  if (!run.oneOff) {
    return null
  }
  const { caller, clock, nowMs } = sources
  const tick = clock.nextWake(nowMs)
  const isDue = oneOffStageAgentRole(run, stage) !== null
  const facts = {
    id: `launch:${stage.id}:${state.attempts}:${state.round}`,
    subject: { kind: 'stage-launch' as const, id: stage.id },
    attempt: state.attempts + 1,
    retryPolicy: 'same-operation' as const,
    blocked: { retry: 'needs-proof' as const }
  }
  const unresolved = unresolvedStageLaunch(runs, run, stage.id)
  if (unresolved && !unresolved.intent) {
    const asksOwner = stageUsesHandoffs(stage) && isDue
    return item(run, caller, {
      ...facts,
      cause: 'launch_unreadable',
      basis: ['launch_unreadable'],
      since: null,
      uncertainty: 'unreadable',
      retryPolicy: 'after-proof',
      nextWake: asksOwner ? tick : { kind: 'none' },
      evidence: [{ kind: 'launch-receipt', id: null, state: 'inaccessible' }],
      blocked: { ...facts.blocked, reconcile: 'nothing-to-check' }
    })
  }
  if (unresolved?.intent) {
    const { operationId } = unresolved.intent.request
    const saved = runs.readEffect(run.projectKey, operationId, STAGE_LAUNCH)
    const isSending = saved?.status === 'executing' && saved.updatedAt >= clock.workerStartedAt
    const asks = state.startingHandoff?.unanswered ? state.startingHandoff.asks : null
    const reconcile = isSending ? 'in-progress' : isDue ? undefined : 'nothing-to-check'
    return item(run, caller, {
      ...facts,
      cause: isSending ? 'launch_pending' : 'launch_unconfirmed',
      basis: ['launch', operationId, saved?.status ?? null, asks],
      since: saved ? new Date(saved.createdAt).toISOString() : null,
      uncertainty: isSending ? 'none' : 'outcome-unknown',
      nextWake: isDue ? tick : { kind: 'none' },
      tries: asks === null ? null : { used: asks, limit: START_ASK_LIMIT },
      evidence: [{ kind: 'launch-receipt', id: operationId, state: 'available' }],
      blocked: { ...facts.blocked, ...(reconcile ? { reconcile } : {}) }
    })
  }
  if (!isDue) {
    return null
  }
  const last = runs.findStageEffect(
    run.projectKey,
    STAGE_LAUNCH,
    { runId: run.runId, stageId: stage.id },
    ['failed', 'succeeded']
  )
  const refused = last?.status === 'failed' ? last : null
  return item(run, caller, {
    ...facts,
    cause: refused ? 'launch_refused' : 'launch_pending',
    basis: ['launch', refused?.operationId ?? null, refused?.updatedAt ?? null],
    since: refused ? new Date(refused.createdAt).toISOString() : run.updatedAt,
    nextWake: tick,
    evidence: refused
      ? [{ kind: 'launch-receipt', id: refused.operationId, state: 'available' }]
      : []
  })
}

function releaseItem(
  runs: PipelineRunStore,
  run: PipelineRunRecord,
  { caller, clock, nowMs }: RunRecoverySources
): RecoveryItemDraft | null {
  const receipt = runs.getReceipt(run.projectKey, run.runId, 'engine.finalize')
  if (!run.lease || (receipt && receipt.status !== 'pending')) {
    return null
  }
  return item(run, caller, {
    id: `release:${run.runId}`,
    basis: ['release'],
    cause: 'workspace_release_pending',
    subject: { kind: 'workspace-release', id: run.runId },
    since: run.finishedAt,
    nextWake: clock.nextWake(nowMs),
    retryPolicy: 'same-operation',
    evidence: [
      { kind: 'release-receipt', id: run.runId, state: receipt ? 'available' : 'missing' }
    ],
    blocked: { cancel: 'run-ended', retry: 'run-ended' }
  })
}

function recoveryItems(
  runs: PipelineRunStore,
  run: PipelineRunRecord,
  sources: RunRecoverySources
): RecoveryItemDraft[] {
  if (run.status !== 'running') {
    return [releaseItem(runs, run, sources) ?? []].flat()
  }
  const stage = run.definition.stages.find(({ id }) => id === run.currentStageId)
  const state = stage && run.stages[stage.id]
  if (!stage || !state) {
    return []
  }
  const current = { runs, run, stage, state, sources }
  const question = questionItem(current)
  // the question about an unconfirmed start stands for it, and any other holds back the next one.
  return question ? [question] : [checkItem(current) ?? [], launchItem(current) ?? []].flat()
}

function conversationOf(
  runs: PipelineRunStore,
  run: PipelineRunRecord
): RecoveryState['conversation'] {
  if (!run.oneOff) {
    return { state: 'not-tracked', sessionId: null }
  }
  const stageId = run.currentStageId
  if (run.status === 'running' && stageId && unresolvedStageLaunch(runs, run, stageId)) {
    return { state: 'unconfirmed', sessionId: null }
  }
  const last = run.definition.stages.flatMap(({ id }) => run.stages[id]?.sessions ?? []).at(-1)
  if (!last) {
    return { state: 'none', sessionId: null }
  }
  return isUnnamedSession(last.sessionId)
    ? { state: 'unconfirmed', sessionId: null }
    : { state: 'bound', sessionId: last.sessionId }
}

function filesOf(run: PipelineRunRecord): RecoveryState['fileRecovery'] {
  const newest = new Map<string, RecoveryState['fileRecovery']['commits'][number]>()
  const saved = Object.values(run.stages).flatMap(({ outputSnapshots }) => outputSnapshots ?? [])
  for (const { workspaceId, head, changes, at } of saved.sort((a, b) => b.at.localeCompare(a.at))) {
    if (!newest.has(workspaceId)) {
      newest.set(workspaceId, { workspaceId, head, changes, at })
    }
  }
  const commits = [...newest.values()]
  return { state: commits.length > 0 ? 'recorded' : 'not-recorded', commits }
}

function blockedSince(items: readonly RecoveryItemDraft[]): RecoveryCounter<string | null> {
  const known = items.flatMap(({ since }) => since ?? []).sort()
  return known.length < items.length
    ? { state: 'unknown' }
    : { state: 'counted', value: known[0] ?? null }
}

/**
 * Why a run is waiting and what this caller may do about it. Reads only what is saved, without
 * awaiting, so a judgement on it can be followed by the effect. Never holds a prompt, a title, an
 * answer, a refusal's own words or the lease.
 */
export function describeRunRecovery(
  runs: PipelineRunStore,
  run: PipelineRunRecord,
  sources: RunRecoverySources
): RecoveryState {
  const items = recoveryItems(runs, run, sources)
  const state = run.currentStageId ? run.stages[run.currentStageId] : undefined
  return describeRecoveryState({
    owner: { engine: 'quirky.pipelines', projectKey: run.projectKey, runId: run.runId },
    workHostId: run.oneOff?.hostId ?? null,
    status: run.status,
    revision: run.revision,
    asOf: new Date(sources.nowMs).toISOString(),
    taskProgress: {
      stageId: run.currentStageId,
      status: state?.status ?? run.status,
      attempt: state ? state.attempts + 1 : null,
      round: state?.round ?? null,
      savedAt: run.updatedAt,
      revision: run.revision
    },
    fileRecovery: filesOf(run),
    conversation: conversationOf(runs, run),
    requiredChildren: { state: 'not-tracked' },
    counters: {
      blockedSince: blockedSince(items),
      orphanedChildren: { state: 'not-tracked' },
      unknownEffects: {
        state: 'counted',
        value: runs.countUnknownEffects(run.projectKey, run.runId, sources.clock.workerStartedAt)
      },
      duplicateSignals:
        run.duplicateSignals === undefined
          ? { state: 'unknown' }
          : { state: 'counted', value: run.duplicateSignals }
    },
    items
  })
}
