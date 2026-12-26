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
import { isRaceWaiting } from '../../shared/fork-loops/loop-race'
import { LOOP_WAIT_TEXT, type LoopWaitCause } from '../../shared/fork-loops/loop-recovery-text'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import { PAUSE_LABEL_TEXT } from '../../shared/fork-loops/pause-reason-text'
import type { StoredIteration, StoredLoop } from './loop-database'
import type { UnconfirmedAgent } from './loop-unconfirmed-agents'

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
  'loop-ended': 'run-ended'
}

/** The checks that `LoopService.resume` makes, as far as a snapshot can tell. */
function resumeBlock(snapshot: LoopSnapshot): RecoveryBlock {
  const resume = loopActionAvailability('resume', {
    loop: snapshot,
    capabilities: [],
    contact: 'live'
  })
  if (!resume.available) {
    return RESUME_BLOCKS[resume.reason] ?? 'not-offered'
  }
  return snapshot.budget?.unmeasured.length ? 'answer-loop-usage' : 'use-loop-resume'
}

type Wait = Pick<RecoveryItemDraft, 'subject' | 'evidence'> &
  Partial<RecoveryItemDraft> & { cause: string; since: string | null }

/** Its prompt reached the agent, or may have, and nothing says what came of it. */
function unconfirmedTurn({ loop, iterations }: LoopRecoveryFacts): StoredIteration | undefined {
  const last = iterations.at(-1)
  const isLost =
    (loop.pauseReason === 'unverifiable' && last?.endReason !== 'settled') ||
    (loop.pauseReason === 'interrupted-by-restart' && last?.endReason === 'interrupted')
  return loop.state === 'paused' && isLost && last && last.promptSent !== '' ? last : undefined
}

function waitsOf(facts: LoopRecoveryFacts): Wait[] {
  const { loop, snapshot, unconfirmedAgents } = facts
  const { state, pauseReason, unverifiableSince } = snapshot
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
    const { race } = snapshot
    if (race && isRaceWaiting(race)) {
      add('loop_race_waiting', {
        subject: { kind: 'loop-race', id: race.id },
        version: `${race.revision}`,
        since: null,
        evidence: [{ kind: 'race', id: race.id, state: 'available' }]
      })
    }
    const turn = unconfirmedTurn(facts)
    if (turn) {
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
    // usage explains a pause only when the loop paused for it
    if (pauseReason && waits.length === 0 && snapshot.pauseDetail !== 'usage-unmeasured') {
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
    // a running loop asks for it only once it can't go on
    for (const { operationId, attempt } of pauseReason ? (snapshot.budget?.unmeasured ?? []) : []) {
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
  for (const { opId, attempt, startedAt, wasAskedToStop } of unconfirmedAgents ?? []) {
    add(wasAskedToStop ? 'loop_started_agent_not_stopped' : 'loop_started_agent_unverified', {
      subject: { kind: 'child-task', id: opId },
      attempt,
      since: isoTime(startedAt),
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
      unknownEffects:
        unconfirmedAgents === null
          ? { state: 'unknown' }
          : {
              state: 'counted',
              value: waits.filter(({ uncertainty }) => uncertainty === 'outcome-unknown').length
            },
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
        retry: wait.subject.kind === 'child-task' ? 'needs-proof' : resume
      },
      ...wait,
      version: [loop.revisions.action, wait.version ?? wait.uncertainty ?? 'none'].join(':')
    }))
  })
}
