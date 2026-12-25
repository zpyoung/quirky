import { isQueueItemScoped } from '../../shared/fork-loops/adaptive-evidence-groups'
import {
  amendLoopAttempt,
  createLoopAttempt,
  type LoopAttempt
} from '../../shared/fork-loops/loop-attempt'
import {
  parseAgentTailClaims,
  parseAttemptClaims
} from '../../shared/fork-loops/loop-attempt-claims'
import {
  LOOP_ATTEMPT_REPORT_LIMIT,
  type LoopAttemptReport
} from '../../shared/fork-loops/loop-attempt-report'
import { findLoopAttemptSignals } from '../../shared/fork-loops/loop-attempt-signals'
import {
  measureDefinitionOf,
  verifyLoopAttempt
} from '../../shared/fork-loops/loop-attempt-verification'
import { CRITIC_SIGNAL_ID } from '../../shared/fork-loops/loop-critic-hold'
import type { AllocationAttempt } from '../../shared/fork-loops/loop-budget-allocation'
import type { LoopAction } from '../../shared/fork-loops/loop-decision'
import {
  restoreBeforeAttempt,
  wasRestoredSince,
  type LoopRestoreRecords
} from './loop-applied-restores'
import { UNKNOWN_ORIGIN, type AttemptOrigin } from './loop-attempt-input'
import type { LoopAttemptStore } from './loop-attempt-store'
import type { LoopBudgetLedger } from './loop-budget-ledger'
import type { AttemptSlot } from './loop-budget-requests'
import type { StoredRestore } from './loop-checkpoint-store'
import type { StoredIteration, StoredLoop } from './loop-database'
import { isLoopFile } from './loop-iteration-evidence'
import type { LoopStore } from './loop-store'

const ALLOCATION_WINDOW = 20

type LoopAttemptEnding = {
  /** As stored, with its ending. */
  iteration: StoredIteration
  /** Null when the process died before it could be measured. */
  activeMs: number | null
  externalWaitMs: number
  lastAssistantMessage?: string
  origin?: AttemptOrigin
}

const NOTHING_SENT = { micros: 0, quality: 'reported' as const, operationIds: [] }

const ENDED_AS = {
  settled: 'unverified',
  crashed: 'crashed',
  stopped: 'stopped',
  interrupted: 'interrupted'
} as const

/** What the loop did after an attempt, from the action alone: a detail can quote the agent. */
function actionText(action: LoopAction): string | null {
  switch (action.kind) {
    case 'observe':
    case 'wait':
      return null
    case 'pause':
      return `paused: ${action.reason}`
    case 'complete':
      return 'completed the loop'
    case 'finish-item':
      return 'finished the queue item'
    case 'retry-crashed':
      return 'retried after a crash'
    case 'start-iteration':
      return 'started another attempt'
  }
}

/** Compares claims by their words, so punctuation doesn't make one approach look like two. */
function comparableApproach(claim: string | null): string | null {
  return claim === null || claim.includes('[redacted')
    ? null
    : claim
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim() || null
}

function sameScope(attempt: LoopAttempt, scope: LoopAttempt['scope']): boolean {
  return (
    attempt.scope.objectiveRevision === scope.objectiveRevision &&
    attempt.scope.queueItemId === scope.queueItemId &&
    attempt.scope.measureDefinition === scope.measureDefinition
  )
}

function isVerified({ disposition }: LoopAttempt): boolean {
  return ['advanced', 'unchanged', 'regressed'].includes(disposition)
}

/** Files what each attempt of an adaptive loop tried, cost and achieved. It decides nothing. */
export class LoopAttemptRecorder {
  /** Forgotten on a restart, which then misses only that the settings were edited meanwhile. */
  private readonly configSeen = new Map<string, number>()

  constructor(
    private readonly deps: {
      store: Pick<LoopStore, 'listIterations' | 'listObservations'>
      attempts: LoopAttemptStore
      ledger: Pick<LoopBudgetLedger, 'attemptCost'>
      restores?: LoopRestoreRecords
      now(): number
    }
  ) {}

  /** Call it in the transaction that ends the iteration. */
  recordEnding(loop: StoredLoop, ending: LoopAttemptEnding): void {
    const { adaptive } = loop.config
    const { iteration, activeMs, origin = UNKNOWN_ORIGIN } = ending
    if (!adaptive || iteration.endedAt === null || iteration.endReason === null) {
      return
    }
    const { n, attempt, diff } = iteration
    const configBefore = this.configSeen.get(loop.id)
    this.configSeen.set(loop.id, loop.revisions.config)
    const restored = this.restoreBefore(loop.id, { n, attempt })
    this.save({
      loopId: loop.id,
      n,
      attempt,
      scope: {
        objectiveRevision: String(loop.objective?.revision ?? 1),
        queueItemId: isQueueItemScoped(loop.config) ? iteration.queueClaim : null,
        measureDefinition: measureDefinitionOf(adaptive)
      },
      input: {
        identity: origin.identity,
        parentCheckpoint: restored ? `checkpoint:${restored.checkpoint}` : iteration.treeBefore,
        restored: restored !== null,
        steered:
          this.deps.attempts.countSteerNotes(loop.id, n) > 0 ||
          (configBefore !== undefined && configBefore !== loop.revisions.config)
      },
      claimed: ending.lastAssistantMessage
        ? parseAttemptClaims(ending.lastAssistantMessage)
        : parseAgentTailClaims(iteration.outputTail ?? '', iteration.promptSent),
      verified: {
        observations: [],
        measurement: null,
        delta: null,
        failureSignature: null,
        treeAfter: iteration.treeAfter,
        changedPaths: diff ? diff.files.filter((file) => !isLoopFile(file)).length : null,
        inScope: origin.inScope
      },
      activity: 'work',
      time: {
        startedAt: iteration.startedAt,
        endedAt: iteration.endedAt,
        activeMs: Math.round(activeMs ?? 0),
        ...(activeMs === null ? { activeMsUnknown: true as const } : {}),
        externalWaitMs: Math.round(ending.externalWaitMs)
      },
      cost: this.costOf(
        loop,
        { n, attempt },
        iteration.promptSent === ''
          ? NOTHING_SENT
          : { micros: null, quality: 'unavailable', operationIds: [] }
      ),
      disposition: ENDED_AS[iteration.endReason],
      actionTaken: null,
      evidence: [
        { kind: 'output', ref: `iteration:${n}.${attempt}` },
        ...(iteration.treeAfter ? [{ kind: 'tree' as const, ref: iteration.treeAfter }] : []),
        ...(iteration.checkpointCommit
          ? [{ kind: 'checkpoint' as const, ref: iteration.checkpointCommit }]
          : [])
      ]
    })
  }

  /** The attempts that name what a new one builds on. */
  recent(loopId: string): LoopAttempt[] {
    return this.deps.attempts.list(loopId, LOOP_ATTEMPT_REPORT_LIMIT).attempts
  }

  /** Adds what the host has measured since the last settled attempt ended. */
  recordVerification(loop: StoredLoop): void {
    const { adaptive } = loop.config
    const { attempts } = this.deps.attempts.list(loop.id, LOOP_ATTEMPT_REPORT_LIMIT)
    const last = attempts.at(-1)
    if (!adaptive || !last || (last.disposition !== 'unverified' && !isVerified(last))) {
      return
    }
    // an edited goal says nothing about work done for the one before it
    if (last.scope.objectiveRevision !== String(loop.objective?.revision ?? 1)) {
      return
    }
    // what is measured now is the restored state, not what the attempt left behind
    if (wasRestoredSince(this.deps.restores, loop.id, last.time.endedAt)) {
      return
    }
    const all = this.deps.store
      .listObservations(loop.id)
      .filter(({ signalId }) => signalId !== CRITIC_SIGNAL_ID)
    const own = all.filter(
      ({ iteration, objectiveRevision }) =>
        iteration?.n === last.n &&
        iteration.attempt === last.attempt &&
        String(objectiveRevision) === last.scope.objectiveRevision
    )
    const input = own.at(-1)?.input ?? null
    const observations = own.filter((observation) => observation.input === input)
    const inScope = observations[0]?.scope
    if (observations.length === 0) {
      return
    }
    // measured before any attempt, or after work from when the loop had no objective
    const before = all.filter(
      ({ iteration, scope, objectiveRevision }) =>
        scope === inScope &&
        String(objectiveRevision) === last.scope.objectiveRevision &&
        !attempts.some(({ n, attempt }) => n === iteration?.n && attempt === iteration.attempt)
    )
    const earlier = attempts
      .slice(0, -1)
      .filter((attempt) => sameScope(attempt, last.scope) && isVerified(attempt))
    const { verified, disposition } = verifyLoopAttempt({
      adaptive,
      observations,
      baseline: before.filter((observation) => observation.input === before.at(-1)?.input),
      earlier,
      ...(last.input.restored ? { startedFrom: this.restoredAttempt(loop.id, last, earlier) } : {})
    })
    this.save({
      ...last,
      verified: { ...last.verified, ...verified },
      disposition,
      cost: this.costOf(loop, last, last.cost),
      evidence: [
        ...last.evidence.filter(({ kind }) => kind !== 'check' && kind !== 'evaluator'),
        ...observations.map(({ seq, source }) => ({
          kind:
            source.kind === 'evaluator' || source.kind === 'rubric'
              ? ('evaluator' as const)
              : ('check' as const),
          ref: `observation:${seq}`
        }))
      ]
    })
  }

  /** Answers whether the last attempt now has its follow-up. */
  recordAction(loopId: string, action: LoopAction): boolean {
    const text = actionText(action)
    if (text === null) {
      return false
    }
    const last = this.deps.attempts.list(loopId, 1).attempts.at(-1)
    if (last && last.actionTaken === null) {
      this.deps.attempts.save(amendLoopAttempt(last, { actionTaken: text }), this.deps.now())
    }
    return true
  }

  /** The current scope's attempts as the budget weighs them. */
  allocationAttempts(loop: StoredLoop): AllocationAttempt[] {
    const { attempts } = this.deps.attempts.list(loop.id, ALLOCATION_WINDOW)
    const last = attempts.at(-1)
    const revision = String(loop.objective?.revision ?? 1)
    if (!last || last.scope.objectiveRevision !== revision) {
      return []
    }
    return attempts
      .filter((attempt) => sameScope(attempt, last.scope))
      .map(({ activity, disposition, verified, claimed, cost }) => ({
        activity,
        gain:
          disposition === 'advanced'
            ? 'gained'
            : disposition === 'unchanged' || disposition === 'regressed'
              ? 'none'
              : 'unmeasured',
        gainValue: verified.delta && Math.abs(verified.delta.value),
        approach: comparableApproach(claimed.approach),
        costMicros: cost.micros
      }))
  }

  report(loop: StoredLoop, limit: number = LOOP_ATTEMPT_REPORT_LIMIT): LoopAttemptReport {
    const { attempts, omitted } = this.deps.attempts.list(loop.id, LOOP_ATTEMPT_REPORT_LIMIT)
    const shown = attempts.slice(-limit)
    return {
      version: 1,
      // usage read after the attempt was filed belongs in what a person sees now
      attempts: shown.map((attempt) => {
        const cost = this.deps.ledger.attemptCost(loop, attempt)
        return cost.operationIds.length === 0 ? attempt : amendLoopAttempt(attempt, { cost })
      }),
      omitted: omitted + attempts.length - shown.length,
      findings: findLoopAttemptSignals({ attempts, droppedAttempts: omitted })
    }
  }

  private restoreBefore(loopId: string, slot: AttemptSlot): StoredRestore | null {
    const { store, restores } = this.deps
    return restoreBeforeAttempt(restores, loopId, store.listIterations(loopId), slot)
  }

  /** The attempt that left behind the files `slot` started from, when it is among `earlier`. */
  private restoredAttempt(
    loopId: string,
    slot: AttemptSlot,
    earlier: readonly LoopAttempt[]
  ): LoopAttempt | null {
    const restore = this.restoreBefore(loopId, slot)
    const made = restore && this.deps.restores?.get(loopId, restore.checkpoint)?.iteration
    return earlier.find(({ n, attempt }) => n === made?.n && attempt === made.attempt) ?? null
  }

  /** What the budget says an attempt cost, or `unpaid` when it never paid for that attempt. */
  private costOf(
    loop: StoredLoop,
    slot: AttemptSlot,
    unpaid: LoopAttempt['cost']
  ): LoopAttempt['cost'] {
    const cost = this.deps.ledger.attemptCost(loop, slot)
    return cost.operationIds.length === 0 ? unpaid : cost
  }

  private save(draft: Parameters<typeof createLoopAttempt>[0]): void {
    this.deps.attempts.save(createLoopAttempt(draft), this.deps.now())
  }
}
