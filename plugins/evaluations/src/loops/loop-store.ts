import { z } from 'zod'
import { EvaluationRecords, type StateKey } from '../records/evaluation-records'
import type { EvaluationsDb } from '../store/evaluations-db'
import { RunObservations } from '../store/run-observations'
import {
  loopChoiceScope,
  loopRecommendationSchema,
  loopRecommendationScope,
  type LoopConditions,
  type LoopRecommendation
} from './loop-recommendation'
import {
  loopPolicyCandidateDigest,
  loopPolicyCandidateSchema,
  type LoopPolicyCandidate
} from './loop-policy-candidate'
import {
  loopPairedComparisonSchema,
  loopPairedRunSchema,
  type LoopPairedComparison,
  type LoopPairedRun
} from './loop-paired-run'
import { loopSummarySchema } from './loop-record'

const LOOP = 'loop'
const LOOP_SYNC = 'loop-sync'
const LOOP_RECOMMENDATION = 'loop-recommendation'
const LOOP_POLICY_WITHDRAWAL = 'loop-policy-withdrawal'
const LOOP_POLICY_CHOICE = 'loop-policy-choice'
const LOOP_POLICY_CANDIDATE = 'loop-policy-candidate'
const LOOP_PAIRED_RUN = 'loop-paired-run'
const LOOP_PAIRED_COMPARISON = 'loop-paired-comparison'

const time = z.number()
const linkSchema = z.object({
  /** Null once a person took the link back. */
  issueKey: z.string().nullable(),
  by: z.string(),
  at: time,
  note: z.string()
})
const loopStateSchema = z.object({
  summary: loopSummarySchema.nullable().catch(null),
  /** Compare it only for equality. */
  revision: z.string().catch(''),
  readAt: time.catch(0),
  /** The host has it but couldn't read it. What was read before stays. */
  isUnreadable: z.boolean().catch(false),
  /** A complete list no longer has it. Only its links stay, for when it comes back. */
  isGone: z.boolean().catch(false),
  /** Oldest first, and never changed. */
  links: z.array(linkSchema).catch([])
})
const syncSchema = z.object({
  checkedAt: time,
  /** When the last list that was read to its end began. */
  completeAt: time.nullable(),
  /** The last list stopped before its end. The next one goes on from there. */
  isPartial: z.boolean(),
  /** Listed but not read yet. */
  waiting: z.number(),
  /** Oldest first: long times between two complete lists. What was deleted then is missing here. */
  gaps: z.array(z.object({ from: time, to: time })),
  problem: z.string().nullable()
})

type LoopState = z.infer<typeof loopStateSchema>
export type LoopLink = z.infer<typeof linkSchema>
export type StoredLoop = LoopState & { loopId: string; link: LoopLink | null }
export type LoopSyncState = z.infer<typeof syncSchema>

const choiceSchema = z.object({
  policyDigest: z.string().nullable(),
  by: z.string(),
  at: time
})

const NEW_LOOP: LoopState = {
  summary: null,
  revision: '',
  readAt: 0,
  isUnreadable: false,
  isGone: false,
  links: []
}

function storedLoop(loopId: string, state: LoopState): StoredLoop {
  const link = state.links.at(-1)
  return { ...state, loopId, link: link?.issueKey ? link : null }
}

/** A project's loops. They tell nothing about a case, so losing the key must not hide them. */
export class StoredLoops {
  private readonly records: EvaluationRecords

  constructor(
    private readonly store: EvaluationsDb,
    private readonly projectKey: string
  ) {
    this.records = new EvaluationRecords(store, {
      seal: (text) => text,
      unseal: (stored) => stored
    })
  }

  private key(stateId: string, kind = LOOP): StateKey {
    return { projectKey: this.projectKey, kind, stateId }
  }

  private put(key: StateKey, state: unknown, isOpen: boolean, at: number): void {
    const stored = this.records.state(key)
    if (!stored) {
      this.records.openState(key, { documentDigest: null, state, at })
    }
    if (stored || !isOpen) {
      this.records.saveState(key, stored?.revision ?? 1, { state, isOpen, at })
    }
  }

  private change(loopId: string, at: number, next: (before: LoopState) => LoopState): void {
    const key = this.key(loopId)
    const stored = this.records.state(key)
    const state = next(stored ? loopStateSchema.parse(stored.state) : NEW_LOOP)
    this.put(key, state, state.summary?.state !== 'ended', at)
  }

  isObserving(): boolean {
    return new RunObservations(this.store).observation(this.projectKey).observing
  }

  /** Writes nothing once a person paused or deleted the project, even for a pass under way. */
  private whileObserving(work: () => void): void {
    this.store.transaction(() => {
      if (this.isObserving()) {
        work()
      }
    })
  }

  get(loopId: string): StoredLoop | null {
    const stored = this.records.state(this.key(loopId))
    const loop = stored && storedLoop(loopId, loopStateSchema.parse(stored.state))
    return loop && !loop.isGone ? loop : null
  }

  private all(): StoredLoop[] {
    const { projectKey, records } = this
    return [
      ...records.openStates(projectKey, LOOP),
      ...records.closedStates(projectKey, LOOP)
    ].flatMap((key) => {
      const stored = records.state(key)
      return stored ? [storedLoop(key.stateId, loopStateSchema.parse(stored.state))] : []
    })
  }

  list(): StoredLoop[] {
    return this.all()
      .filter(({ isGone }) => !isGone)
      .sort((a, b) => (b.summary?.startedAt ?? 0) - (a.summary?.startedAt ?? 0))
  }

  /** The loops that a person linked to each issue. One that is gone worked on its issue too. */
  loopsByIssue(): Map<string, StoredLoop[]> {
    const linked = this.all().flatMap((loop) =>
      loop.link?.issueKey ? [{ loop, issueKey: loop.link.issueKey }] : []
    )
    const groups = Map.groupBy(linked, ({ issueKey }) => issueKey)
    return new Map(
      [...groups].map(([issueKey, found]) => [issueKey, found.map(({ loop }) => loop)])
    )
  }

  saveRead(loopId: string, revision: string, summary: LoopState['summary'], at: number): void {
    this.whileObserving(() =>
      this.change(loopId, at, (before) => ({
        ...before,
        revision,
        readAt: at,
        summary: summary ?? before.summary,
        isUnreadable: summary === null,
        isGone: false
      }))
    )
  }

  /** Only a list that was read to its end can say that a loop is gone. */
  keepOnly(listed: ReadonlySet<string>): void {
    this.whileObserving(() => {
      for (const { loopId, links, readAt } of this.list()) {
        if (listed.has(loopId)) {
          continue
        }
        if (links.length > 0) {
          this.change(loopId, readAt, () => ({ ...NEW_LOOP, isGone: true, links }))
        } else {
          this.records.removeState(this.key(loopId))
        }
      }
    })
  }

  link(loopId: string, link: LoopLink): void {
    this.change(loopId, link.at, (before) => ({ ...before, links: [...before.links, link] }))
  }

  sync(): LoopSyncState | null {
    const stored = this.records.state(this.key(LOOP_SYNC, LOOP_SYNC))
    return stored ? (syncSchema.safeParse(stored.state).data ?? null) : null
  }

  saveSync(state: LoopSyncState): void {
    this.whileObserving(() =>
      this.put(this.key(LOOP_SYNC, LOOP_SYNC), state, true, state.checkedAt)
    )
  }

  /** An inactive hypothesis somebody asked for. Storing it applies and starts nothing. */
  saveRecommendation(recommendation: LoopRecommendation, at: number): void {
    this.whileObserving(() =>
      this.put(
        this.key(
          loopRecommendationScope(recommendation.conditions, recommendation.policyDigest),
          LOOP_RECOMMENDATION
        ),
        recommendation,
        true,
        at
      )
    )
  }

  /** A pinned native candidate. Storing it executes and promotes nothing. */
  saveCandidate(candidate: LoopPolicyCandidate, at: number): void {
    this.whileObserving(() =>
      this.put(
        this.key(loopPolicyCandidateDigest(candidate), LOOP_POLICY_CANDIDATE),
        candidate,
        true,
        at
      )
    )
  }

  candidates(): LoopPolicyCandidate[] {
    const { projectKey, records } = this
    return [
      ...records.openStates(projectKey, LOOP_POLICY_CANDIDATE),
      ...records.closedStates(projectKey, LOOP_POLICY_CANDIDATE)
    ].flatMap((key) => {
      const stored = records.state(key)
      if (!stored) {
        return []
      }
      const parsed = loopPolicyCandidateSchema.safeParse(stored.state)
      return parsed.success ? [parsed.data] : []
    })
  }

  /** A frozen paired run. Storing it starts no trial by itself. */
  savePairedRun(run: LoopPairedRun, at: number): void {
    this.whileObserving(() => this.put(this.key(run.runId, LOOP_PAIRED_RUN), run, true, at))
  }

  pairedRuns(): LoopPairedRun[] {
    const { projectKey, records } = this
    return [
      ...records.openStates(projectKey, LOOP_PAIRED_RUN),
      ...records.closedStates(projectKey, LOOP_PAIRED_RUN)
    ].flatMap((key) => {
      const stored = records.state(key)
      if (!stored) {
        return []
      }
      const parsed = loopPairedRunSchema.safeParse(stored.state)
      return parsed.success ? [parsed.data] : []
    })
  }

  /** A run ends with its comparison, or when a person deletes the stored runs. */
  isPairedRunOver(runId: string): boolean {
    return (
      this.records.state(this.key(runId, LOOP_PAIRED_RUN)) === null ||
      this.records.state(this.key(runId, LOOP_PAIRED_COMPARISON)) !== null
    )
  }

  /**
   * The nonacting comparison derived from one run's recorded pairs. Immutable:
   * the first derivation for a run is kept, later saves for that run are ignored.
   */
  saveComparison(comparison: LoopPairedComparison, at: number): void {
    this.whileObserving(() => {
      if (this.records.state(this.key(comparison.runId, LOOP_PAIRED_COMPARISON)) !== null) {
        return
      }
      this.put(this.key(comparison.runId, LOOP_PAIRED_COMPARISON), comparison, true, at)
    })
  }

  comparisons(): LoopPairedComparison[] {
    const { projectKey, records } = this
    return [
      ...records.openStates(projectKey, LOOP_PAIRED_COMPARISON),
      ...records.closedStates(projectKey, LOOP_PAIRED_COMPARISON)
    ].flatMap((key) => {
      const stored = records.state(key)
      if (!stored) {
        return []
      }
      const parsed = loopPairedComparisonSchema.safeParse(stored.state)
      return parsed.success ? [parsed.data] : []
    })
  }

  recommendations(): LoopRecommendation[] {
    const { projectKey, records } = this
    return [
      ...records.openStates(projectKey, LOOP_RECOMMENDATION),
      ...records.closedStates(projectKey, LOOP_RECOMMENDATION)
    ].flatMap((key) => {
      const stored = records.state(key)
      if (!stored) {
        return []
      }
      const parsed = loopRecommendationSchema.safeParse(stored.state)
      return parsed.success ? [parsed.data] : []
    })
  }

  /**
   * The setup the owner recorded as their choice. This stored record, never a
   * value a caller supplies with a request, is what a recommendation must keep.
   */
  setPolicyChoice(
    policyDigest: string | null,
    conditions: LoopConditions,
    by: string,
    at: number
  ): void {
    this.put(
      this.key(loopChoiceScope(conditions), LOOP_POLICY_CHOICE),
      { policyDigest, by, at },
      true,
      at
    )
  }

  policyChoiceDigest(conditions: LoopConditions): string | null {
    const stored = this.records.state(this.key(loopChoiceScope(conditions), LOOP_POLICY_CHOICE))
    if (!stored) {
      return null
    }
    const parsed = choiceSchema.safeParse(stored.state)
    return parsed.success ? parsed.data.policyDigest : null
  }

  /** Every cohort's recorded choice, keyed by that cohort's choice scope. */
  policyChoices(): ReadonlyMap<string, string> {
    const { projectKey, records } = this
    const choices = new Map<string, string>()
    for (const key of [
      ...records.openStates(projectKey, LOOP_POLICY_CHOICE),
      ...records.closedStates(projectKey, LOOP_POLICY_CHOICE)
    ]) {
      const stored = records.state(key)
      const parsed = stored === null ? null : choiceSchema.safeParse(stored.state)
      if (parsed?.success && parsed.data.policyDigest !== null) {
        choices.set(key.stateId, parsed.data.policyDigest)
      }
    }
    return choices
  }

  /**
   * Withdrawing a setup is the owner's local act, so it lands even while observing is
   * paused. The stored hypothesis goes with it: nothing stale stays to be read back.
   */
  withdrawPolicy(policyDigest: string, conditions: LoopConditions, by: string, at: number): void {
    const scope = loopRecommendationScope(conditions, policyDigest)
    this.store.transaction(() => {
      this.records.removeState(this.key(scope, LOOP_RECOMMENDATION))
      this.put(
        this.key(scope, LOOP_POLICY_WITHDRAWAL),
        { policyDigest, conditions, by, at },
        true,
        at
      )
    })
  }

  /** Scopes (conditions + policy) the owner withdrew, newest state of each. */
  withdrawnScopes(): string[] {
    const { projectKey, records } = this
    return [
      ...records.openStates(projectKey, LOOP_POLICY_WITHDRAWAL),
      ...records.closedStates(projectKey, LOOP_POLICY_WITHDRAWAL)
    ].map((key) => key.stateId)
  }
}

/** Reads nothing, and joins the transaction that deletes the stored runs. */
export function deleteLoops({ db }: Pick<EvaluationsDb, 'db'>, projectKey: string): void {
  db.prepare(
    'DELETE FROM evaluation_states WHERE project_key = ? AND kind IN (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    projectKey,
    LOOP,
    LOOP_SYNC,
    LOOP_RECOMMENDATION,
    LOOP_POLICY_WITHDRAWAL,
    LOOP_POLICY_CHOICE,
    LOOP_POLICY_CANDIDATE,
    LOOP_PAIRED_RUN,
    LOOP_PAIRED_COMPARISON
  )
}
