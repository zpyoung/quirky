import {
  describeRecoveryState,
  type RecoveryBlock,
  type RecoveryItemDraft,
  type RecoveryState,
  type RecoveryStateDraft
} from '../../packages/plugin-sdk/recovery-state'
import { adaptivePauseDetailCode } from '../../shared/fork-loops/adaptive-loop-text'
import { currentDecisionResult } from '../../shared/fork-loops/adaptive-loop-view'
import {
  loopActionAvailability,
  type LoopUnavailableReason
} from '../../shared/fork-loops/loop-action-availability'
import { isRaceOpen, isRaceWaiting } from '../../shared/fork-loops/loop-race'
import { LOOP_WAIT_TEXT, type LoopWaitCause } from '../../shared/fork-loops/loop-recovery-text'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import { PAUSE_LABEL_TEXT } from '../../shared/fork-loops/pause-reason-text'
import type { StoredIteration, StoredLoop } from './loop-database'
import { isStillAtLimit } from './loop-reached-limit'
import type { UnconfirmedAgent } from './loop-unconfirmed-agents'
import { isTurnUnconfirmed } from './loop-unconfirmed-turn'

export type LoopRecoveryFacts = {
  loop: StoredLoop
  /** The same loop as clients see it. */
  snapshot: LoopSnapshot
  iterations: readonly StoredIteration[]
  /** Null when nobody could read them, undefined on a host that doesn't follow them. */
  unconfirmedAgents: readonly UnconfirmedAgent[] | null | undefined
  now: number
}

const isoTime = (at: number): string => new Date(at).toISOString()

const isEnded = ({ state }: LoopSnapshot): boolean => state === 'completed' || state === 'stopped'

const RESUME_BLOCKS: Partial<Record<LoopUnavailableReason, RecoveryBlock>> = {
  'decision-required': 'answer-loop-decision',
  'decision-running': 'in-progress',
  'race-waiting': 'answer-loop-race',
  'limit-reached': 'raise-loop-limit',
  'loop-ended': 'run-ended'
}

/** What would refuse a resume or pause the loop again at once, as far as a snapshot can tell. */
function resumeBlock(snapshot: LoopSnapshot): RecoveryBlock {
  const resume = loopActionAvailability('resume', {
    loop: snapshot,
    capabilities: [],
    contact: 'live'
  })
  if (!resume.available) {
    return RESUME_BLOCKS[resume.reason] ?? 'not-offered'
  }
  if (snapshot.race?.state === 'applying') {
    return 'in-progress'
  }
  if (snapshot.pauseDetail === 'usage-unmeasured') {
    return 'answer-loop-usage'
  }
  return isStillAtLimit(snapshot) ? 'raise-loop-limit' : 'use-loop-resume'
}

/** Workers of the latest race that no race watches any more and nobody saw end. */
function strayRaceWorkers(snapshot: LoopSnapshot): number {
  const { race, state } = snapshot
  const isUnwatched =
    race && (state === 'paused' || isEnded(snapshot) || isRaceWaiting(race) || !isRaceOpen(race))
  return isUnwatched ? race.workers.working : 0
}

type Wait = Pick<RecoveryItemDraft, 'subject' | 'evidence'> &
  Partial<RecoveryItemDraft> & { cause: string; since: string | null }

function waitsOf(facts: LoopRecoveryFacts): Wait[] {
  const { loop, snapshot, iterations, unconfirmedAgents } = facts
  const { state, pauseReason, unverifiableSince, race } = snapshot
  const waits: Wait[] = []
  const add = (cause: LoopWaitCause, wait: Omit<Wait, 'cause'>): void => {
    waits.push({ cause, text: LOOP_WAIT_TEXT[cause], ...wait })
  }
  const addOpen = (): void => {
    const { pending, last } = snapshot.ownerDecisions ?? {}
    if (pending) {
      add('loop_decision_open', {
        subject: { kind: 'loop-decision', id: pending.id },
        since: isoTime(pending.proposedAt),
        decisionId: pending.id,
        evidence: [{ kind: 'loop-decision', id: pending.id, state: 'available' }]
      })
    }
    const isApplying = last?.state === 'approved'
    if (last && (isApplying || currentDecisionResult(snapshot)?.state === 'unknown')) {
      add(isApplying ? 'loop_decision_applying' : 'loop_decision_unconfirmed', {
        subject: { kind: 'loop-decision', id: last.id },
        since: isoTime(last.at),
        uncertainty: isApplying ? 'none' : 'outcome-unknown',
        nextWake: { kind: isApplying ? 'unknown' : 'none' },
        retryPolicy: isApplying ? 'never' : 'person',
        evidence: [{ kind: 'loop-decision', id: last.id, state: 'available' }]
      })
    }
    if (race && isRaceWaiting(race)) {
      add('loop_race_waiting', {
        subject: { kind: 'loop-race', id: race.id },
        version: `${race.revision}`,
        since: null,
        evidence: [{ kind: 'race', id: race.id, state: 'available' }]
      })
    }
    const turn = iterations.at(-1)
    if (turn && isTurnUnconfirmed(loop, turn)) {
      const id = `${turn.n}.${turn.attempt}`
      add('loop_turn_unconfirmed', {
        subject: { kind: 'loop-turn', id },
        attempt: turn.attempt,
        since: isoTime(turn.endedAt ?? turn.startedAt),
        uncertainty: 'outcome-unknown',
        evidence: [{ kind: 'iteration', id, state: 'available' }]
      })
    }
    const subject = { kind: 'loop' as const, id: loop.id }
    const waitsForUsage = snapshot.pauseDetail === 'usage-unmeasured'
    if (pauseReason && waits.length === 0 && !waitsForUsage) {
      const detail = adaptivePauseDetailCode(snapshot)
      const mayStillRun = detail === 'turn-did-not-stop' || detail === 'agent-did-not-stop'
      waits.push({
        cause: 'loop_paused',
        text: PAUSE_LABEL_TEXT[pauseReason],
        subject,
        since: null,
        uncertainty: mayStillRun ? 'outcome-unknown' : 'none',
        evidence: []
      })
    }
    if (unverifiableSince !== undefined) {
      add('loop_host_unreachable', {
        subject,
        since: isoTime(unverifiableSince),
        uncertainty: 'owner-unreachable',
        nextWake: { kind: 'unknown' },
        retryPolicy: 'never',
        evidence: []
      })
    }
    if (state === 'needs-you') {
      add('loop_agent_waiting', { subject, since: null, evidence: [] })
    }
    // any other pause goes on without that answer
    if (waitsForUsage && !snapshot.budget) {
      add('loop_usage_unmeasured', {
        subject,
        since: null,
        uncertainty: 'unreadable',
        evidence: [{ kind: 'budget', id: loop.id, state: 'inaccessible' }]
      })
    }
    const unmeasured = waitsForUsage ? (snapshot.budget?.unmeasured ?? []) : []
    for (const { operationId, attempt } of unmeasured) {
      add('loop_usage_unmeasured', {
        subject: { kind: 'loop-usage', id: operationId },
        attempt,
        since: null,
        evidence: [{ kind: 'operation', id: operationId, state: 'missing' }]
      })
    }
  }
  if (!isEnded(snapshot)) {
    addOpen()
  }
  if (race && strayRaceWorkers(snapshot) > 0) {
    add('loop_race_worker_unverified', {
      subject: { kind: 'loop-race', id: race.id },
      version: `${race.revision}`,
      since: null,
      uncertainty: 'outcome-unknown',
      nextWake: { kind: 'unknown' },
      retryPolicy: 'after-proof',
      evidence: [{ kind: 'race', id: race.id, state: 'inaccessible' }]
    })
  }
  for (const { opId, attempt, wasAskedToStop } of unconfirmedAgents ?? []) {
    add(wasAskedToStop ? 'loop_started_agent_not_stopped' : 'loop_started_agent_unverified', {
      subject: { kind: 'child-task', id: opId },
      attempt,
      // when it was last seen isn't stored
      since: null,
      uncertainty: 'outcome-unknown',
      nextWake: { kind: 'unknown' },
      retryPolicy: 'after-proof',
      evidence: [{ kind: 'operation', id: opId, state: 'inaccessible' }]
    })
  }
  return waits
}

function fileRecoveryOf({
  loop,
  iterations
}: LoopRecoveryFacts): RecoveryStateDraft['fileRecovery'] {
  const commits = iterations
    .flatMap(({ checkpointCommit, endedAt }) =>
      checkpointCommit === null || endedAt === null
        ? []
        : [
            {
              workspaceId: loop.worktreeId,
              head: checkpointCommit,
              changes: null,
              at: isoTime(endedAt)
            }
          ]
    )
    .toReversed()
  return { state: commits.length > 0 ? 'recorded' : 'not-recorded', commits }
}

/**
 * Why an adaptive loop waits, from what the host has stored. It never carries what a prompt, an
 * answer, a command or a diagnostic says.
 */
export function loopRecoveryStateOf(facts: LoopRecoveryFacts): RecoveryState {
  const { loop, snapshot, iterations, unconfirmedAgents, now } = facts
  const resume = resumeBlock(snapshot)
  const waits = waitsOf(facts)
  const since = waits.map((wait) => wait.since)
  const known = since.filter((at) => at !== null)
  const last = iterations.at(-1)
  const unknownEffects = waits.filter(
    ({ cause, uncertainty }) =>
      uncertainty === 'outcome-unknown' && cause !== 'loop_race_worker_unverified'
  ).length
  const isUnreadable =
    unconfirmedAgents === null || waits.some(({ uncertainty }) => uncertainty === 'unreadable')
  return describeRecoveryState({
    owner: { engine: 'loops', projectKey: loop.worktreeId, runId: loop.id },
    workHostId: loop.executionHostId,
    status: loop.state,
    revision: loop.revisions.action,
    asOf: isoTime(now),
    taskProgress: {
      stageId: null,
      status: last ? (last.endReason ?? 'open') : 'not-started',
      attempt: last?.attempt ?? null,
      round: last?.n ?? null,
      savedAt: isoTime(loop.updatedAt),
      revision: loop.revisions.action
    },
    fileRecovery: fileRecoveryOf(facts),
    conversation: { state: 'not-tracked', sessionId: null },
    requiredChildren: { state: 'not-tracked' },
    counters: {
      blockedSince:
        known.length < since.length
          ? { state: 'unknown' }
          : { state: 'counted', value: known.toSorted()[0] ?? null },
      orphanedChildren:
        unconfirmedAgents === undefined
          ? { state: 'not-tracked' }
          : unconfirmedAgents === null
            ? { state: 'unknown' }
            : { state: 'counted', value: unconfirmedAgents.length },
      unknownEffects: isUnreadable
        ? { state: 'unknown' }
        : { state: 'counted', value: unknownEffects + strayRaceWorkers(snapshot) },
      duplicateSignals: { state: 'not-tracked' }
    },
    items: waits.map((wait) => ({
      id: `${wait.cause}:${wait.subject.id}`,
      attempt: null,
      uncertainty: 'none',
      nextWake: { kind: 'none' },
      scope: { workspaceIds: [loop.worktreeId], held: false },
      retryPolicy: 'person',
      tries: null,
      decisionId: null,
      blocked: {
        reconcile: 'not-offered',
        cancel: isEnded(snapshot) ? 'run-ended' : 'use-loop-stop',
        retry: wait.retryPolicy === 'after-proof' ? 'needs-proof' : resume
      },
      ...wait,
      version: [loop.revisions.action, wait.version ?? wait.uncertainty ?? 'none'].join(':')
    }))
  })
}
