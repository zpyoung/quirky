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
import { currentBrokenProof } from './broken-proof'
import {
  brokenInUnreportedCheck,
  earlierCheckCause,
  earlierCheckEvidence,
  recheckEvidence
} from './earlier-check-wait'
import { isHeldByCopies } from './launch-copies'
import type { PipelineRunRecord, StageRunState } from './run-state'
import type { PipelineRunStore } from './run-store'
import { isStageAgentUnproven, isStageCheckRunning } from './stage-advance'
import {
  lastRefusedLaunch,
  mayHaveUnheardAgent,
  STAGE_LAUNCH,
  startHoldingNextAgent,
  unresolvedStageLaunch
} from './stage-launch-intent'
import type { StageWait, StageWaitRead } from './stage-wait-status'
import { START_ASK_LIMIT } from './unconfirmed-start'

/** Who asks. An agent tool can't prove that a person called it, whichever computer it came from. */
export type RecoveryCaller = 'desktop' | 'paired-device' | 'tool' | 'reader'
type ChangingAction = Exclude<RecoveryAction, 'inspect'>
type Blocks = RecoveryItemDraft['blocked']

export type RunRecoverySources = {
  caller: RecoveryCaller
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

const CALLER_BLOCKS: Record<RecoveryCaller, Blocks> = {
  desktop: {},
  'paired-device': { cancel: 'owner-computer-only' },
  tool: { cancel: 'use-runs-stop', retry: 'person-only' },
  reader: { reconcile: 'read-only', cancel: 'read-only', retry: 'read-only' }
}

/** Why this caller can never take an action, whatever the run's state. */
export function callerRecoveryBlock(
  caller: RecoveryCaller,
  action: ChangingAction
): RecoveryBlock | undefined {
  return CALLER_BLOCKS[caller][action]
}

function blocksFor(caller: RecoveryCaller, blocked: Blocks): Blocks {
  // what the work itself rules out says more than who is asking, unless they may only read.
  return caller === 'reader' ? CALLER_BLOCKS.reader : { ...CALLER_BLOCKS[caller], ...blocked }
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
  caller: RecoveryCaller,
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

/** Why a question that waits on the owner has no card in Needs You. */
function undeliveredCause({ state, delivery }: StageWait): RecoveryCause | null {
  if (state !== 'waiting-on-you' || delivery === 'sent') {
    return null
  }
  return delivery === 'refused'
    ? 'question_not_allowed'
    : delivery === 'unreachable'
      ? 'question_unsent'
      : 'question_in_workstreams'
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
    { kind: 'question', id: correlationId, state },
    ...earlierCheckEvidence(run, question.covers ?? [])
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
  const isAboutStart =
    pending.kind === 'handoff-paused' && !!pending.degradedReasons?.includes('start_not_confirmed')
  const askedStageId = question.startAsked?.stageId ?? stage.id
  const isEarlier = askedStageId !== stage.id
  const unconfirmed = isEarlier ? 'earlier_start_not_confirmed' : 'start_not_confirmed'
  const about = isAboutStart
    ? {
        ...facts,
        subject: { kind: 'stage-launch' as const, id: askedStageId },
        ...(isEarlier
          ? { attempt: run.stages[askedStageId]?.startingHandoff?.attempt ?? null }
          : {}),
        uncertainty: 'outcome-unknown' as const,
        retryPolicy: 'after-proof' as const
      }
    : facts
  if (isAboutStart && wait.state !== 'read') {
    return item(run, caller, {
      ...about,
      cause: unconfirmed,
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
      ...about,
      cause: 'question_answered',
      nextWake: tick,
      evidence: evidence('available'),
      blocked: { retry: 'not-offered' }
    })
  }
  const { responder, respondBy } = wait.wait
  const isWithLiaison = responder === 'liaison' && respondBy !== null
  const undelivered = undeliveredCause(wait.wait)
  return item(run, caller, {
    ...about,
    cause: isWithLiaison
      ? 'question_with_liaison'
      : (undelivered ??
        (isAboutStart ? unconfirmed : (earlierCheckCause(state, question) ?? 'question_open'))),
    nextWake: isWithLiaison
      ? { kind: 'scheduled', at: new Date(respondBy).toISOString() }
      : { kind: undelivered === 'question_unsent' ? 'unknown' : 'none' },
    evidence: evidence('available'),
    blocked: isWithLiaison || undelivered ? { retry: 'not-offered' } : answer
  })
}

/** A check a person asked for that settled nothing, on a stage no later agent has taken up. */
function unreportedCheckAt(
  run: PipelineRunRecord,
  stage: PipelineStage,
  { status, sessions, unreportedCheck: check }: StageRunState
): string | null {
  const isOpen = status === 'open' || status === 'in-round'
  const isAgentDue = run.oneOff !== null && oneOffStageAgentRole(run, stage) !== null
  return check && isOpen && !isAgentDue && check.sessions === sessions.length ? check.at : null
}

function checkItem({ runs, run, stage, state, sources }: CurrentStage): RecoveryItemDraft | null {
  const unreportedAt = unreportedCheckAt(run, stage, state)
  if (state.status !== 'checking-gate' && unreportedAt === null) {
    return null
  }
  const isRunning =
    state.status === 'checking-gate' && isStageCheckRunning(run.projectKey, run.runId)
  // the engine refuses the same retry, since a second agent could be at work.
  const isAgentUnproven = isStageAgentUnproven(runs, run, stage.id)
  const rechecks = recheckEvidence(run)
  const broken = brokenInUnreportedCheck(state)
  const step = isRunning
    ? 'check_running'
    : unreportedAt === null
      ? 'check_interrupted'
      : 'check_unreported'
  const cause =
    isRunning && rechecks.length > 0
      ? 'recheck_running'
      : step === 'check_unreported' && broken.length > 0
        ? 'earlier_check_unreported'
        : step
  return item(run, sources.caller, {
    id: `check:${stage.id}:${state.attempts}`,
    // a repeat that begins or ends inside the check must not take away what its reader may do.
    basis: ['check', step],
    cause,
    subject: { kind: 'stage-check', id: stage.id },
    attempt: state.attempts + 1,
    since: unreportedAt ?? run.updatedAt,
    uncertainty: cause === 'check_interrupted' ? 'outcome-unknown' : 'none',
    nextWake: { kind: 'none' },
    retryPolicy: 'person',
    evidence:
      unreportedAt === null
        ? [{ kind: 'check-result', id: null, state: 'missing' }, ...rechecks]
        : earlierCheckEvidence(
            run,
            broken.map(({ stageId }) => stageId)
          ),
    blocked: isRunning
      ? { reconcile: 'in-progress', retry: 'in-progress' }
      : {
          reconcile: 'nothing-to-check',
          ...(isAgentUnproven ? { retry: 'needs-proof' as const } : {})
        }
  })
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
    const cause = isSending
      ? 'launch_pending'
      : isHeldByCopies(saved)
        ? 'launch_copies_unconfirmed'
        : 'launch_unconfirmed'
    const reconcile = isSending ? 'in-progress' : isDue ? undefined : 'nothing-to-check'
    return item(run, caller, {
      ...facts,
      cause,
      basis: ['launch', operationId, saved?.status ?? null, asks, cause],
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
  const holding = startHoldingNextAgent(runs, run)
  if (holding) {
    const { operationId } = holding.request
    const saved = runs.readEffect(run.projectKey, operationId, STAGE_LAUNCH)
    const copyTries = run.stages[holding.stageId]?.givenUpStart?.copyTries ?? 0
    const isHeld = isHeldByCopies(saved)
    return item(run, caller, {
      ...facts,
      cause: isHeld ? 'launch_copies_unconfirmed' : 'earlier_launch_unconfirmed',
      tries: isHeld && copyTries > 0 ? { used: copyTries, limit: START_ASK_LIMIT } : null,
      subject: { kind: 'stage-launch', id: holding.stageId },
      attempt: holding.attempts + 1,
      basis: ['launch', operationId, saved?.updatedAt ?? null],
      since: saved ? new Date(saved.createdAt).toISOString() : null,
      uncertainty: 'outcome-unknown',
      nextWake: tick,
      evidence: [{ kind: 'launch-receipt', id: operationId, state: 'available' }]
    })
  }
  const refused = lastRefusedLaunch(runs, run, stage.id)
  return item(run, caller, {
    ...facts,
    cause: refused ? 'launch_refused' : 'launch_pending',
    basis: ['launch', refused?.operationId ?? null, refused?.updatedAt ?? null],
    since: refused ? new Date(refused.createdAt).toISOString() : run.updatedAt,
    nextWake: tick,
    // starting the next agent ends the earlier one, which may be the one calling this tool.
    blocked: { ...facts.blocked, ...(caller === 'tool' ? { reconcile: 'in-progress' } : {}) },
    evidence: [
      ...(refused
        ? [{ kind: 'launch-receipt', id: refused.operationId, state: 'available' as const }]
        : []),
      ...earlierCheckEvidence(
        run,
        currentBrokenProof(state).map(({ stageId }) => stageId)
      )
    ]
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
  // ending a run doesn't answer its launch, so an agent may still have the conversation.
  if (mayHaveUnheardAgent(runs, run)) {
    return { state: 'unconfirmed', sessionId: null }
  }
  const last = run.definition.stages.flatMap(({ id }) => run.stages[id]?.sessions ?? []).at(-1)
  if (!last) {
    return { state: 'none', sessionId: null }
  }
  return { state: 'bound', sessionId: last.sessionId }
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
