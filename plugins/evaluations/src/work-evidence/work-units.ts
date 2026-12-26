// One unit is one piece of work that can say whether it was verified: a chat, a pipeline's run or
// one try at a benchmark task. It repeats what its source recorded and decides nothing about delivery.

import type { WorkClaim } from '@quirky/plugin-sdk'
import type { Charge } from '../outcomes/issue-outcomes'
import type { OutcomeObservation } from '../outcomes/outcome-rows'
import type { StoredLoop } from '../loops/loop-store'
import type { ObservedCost, ProviderStage } from '../pipeline-run-client'
import type { ObservedRun } from '../store/run-observations'
import type { HeldAttempt, HeldRecord } from './work-evidence-store'
import { isKnown } from './work-record'

export type WorkState = 'verified' | 'failed' | 'unknown'
export type WorkReason =
  | 'checks-passed'
  | 'checks-failed'
  | 'checks-open'
  | 'nothing-checked'
  | 'input-unknown'
  | 'not-claimed'
  | 'not-claimed-since'
  | 'claims-unknown'
  | 'running'
  | 'interrupted'
  | 'conflict'
  | 'did-not-finish'
  | 'order-unknown'
  | 'loop-not-judged'
export type Verdict = { state: WorkState; reason: WorkReason }

export type UnitAttempt = {
  id: string
  startedAt: number | null
  end: string | null
  /** Only the last attempt of a unit can carry what the unit came to. */
  verdict: Verdict | null
  configuration: string | null
  trace: HeldAttempt['trace']['state'] | null
  charges: Charge[]
}

export type WorkUnit = {
  id: string
  kind: 'chat' | 'run' | 'benchmark'
  /** When it last said something about its work, to tell which of a task's units is the newest.
   *  Zero when nothing says. */
  at: number
  startedAt: number | null
  verifiedAt: number | null
  verdict: Verdict
  /** Passed the first time, without another attempt or a correction. Null when that isn't known. */
  firstPass: boolean | null
  attempts: UnitAttempt[]
  charges: Charge[]
  interventions: number | null
  corrections: number | null
  elapsedMs: number | null
}

const NO_COST: ObservedCost = { currency: null, micros: null, quality: 'unavailable' }

/**
 * How the claim's checks stand on the contents it was made on. A result for other contents never
 * changes it: it neither repairs a failure nor withdraws a pass.
 */
export function claimVerdict(claim: WorkClaim): Verdict {
  const { id } = claim.input
  if (id === null) {
    return { state: 'unknown', reason: 'input-unknown' }
  }
  const standings = new Map(claim.standings.map(({ check, status }) => [check, status]))
  for (const { check, status, input } of claim.updates) {
    if (isKnown(input) && input.id === id) {
      standings.set(check, status)
    } else if (!isKnown(input) && status !== 'stale') {
      // An older build didn't say what this was judged on, so it can only take certainty away.
      standings.set(check, status === 'failed' ? 'failed' : 'unverified')
    }
  }
  const all = [...standings.values()]
  if (all.length === 0) {
    return { state: 'unknown', reason: 'nothing-checked' }
  }
  if (all.includes('failed')) {
    return { state: 'failed', reason: 'checks-failed' }
  }
  return all.every((status) => status === 'passed')
    ? { state: 'verified', reason: 'checks-passed' }
    : { state: 'unknown', reason: 'checks-open' }
}

/** The last attempt can be an agent the chat came back to, which began before the one it replaces. */
const lastStart = ({ attempts }: HeldRecord): number =>
  Math.max(0, ...attempts.flatMap(({ startedAt }) => (isKnown(startedAt) ? startedAt : [])))

function recordVerdict(record: HeldRecord): Verdict {
  const { source, claims, attempts, conflicts } = record
  const last = attempts.at(-1)
  if (conflicts > 0) {
    return { state: 'unknown', reason: 'conflict' }
  }
  if (!isKnown(claims.newest)) {
    return { state: 'unknown', reason: 'claims-unknown' }
  }
  if (claims.newest === null) {
    // A benchmark's runner checks whatever ends, so these are failures and not a missing check.
    if (source === 'benchmark' && (last?.end === 'failed' || last?.end === 'timed-out')) {
      return { state: 'failed', reason: 'did-not-finish' }
    }
    return last?.end === 'interrupted'
      ? { state: 'unknown', reason: 'interrupted' }
      : { state: 'unknown', reason: last?.end === 'open' ? 'running' : 'not-claimed' }
  }
  if (claims.newest.at < lastStart(record)) {
    return { state: 'unknown', reason: 'not-claimed-since' }
  }
  return claimVerdict(claims.newest)
}

function firstPassOf({
  run,
  claims,
  attempts,
  corrections,
  conflicts
}: HeldRecord): boolean | null {
  // An earlier chat didn't get there, also when that chat is gone.
  const isAnotherTry = attempts.length > 1 || run.startedFreshFrom !== null
  if (isAnotherTry || (isKnown(corrections) && corrections.length > 0)) {
    return false
  }
  if (conflicts > 0 || !isKnown(corrections) || !isKnown(claims.first) || !claims.first) {
    return null
  }
  const { state } = claimVerdict(claims.first)
  return state === 'unknown' ? null : state === 'verified'
}

/** An attempt whose spend isn't known still has a charge, so its cost is missing and never zero. */
function attemptCharges(recordId: string, attempt: HeldAttempt): Charge[] {
  const { trace } = attempt
  const isTraced = 'collection' in trace
  const spend = isTraced ? trace.spend : isKnown(attempt.spend) ? attempt.spend : null
  const at = isKnown(attempt.startedAt) ? attempt.startedAt : null
  const charge = (name: string, cost: ObservedCost): Charge => ({
    id: `${recordId}:${attempt.id}:${name}`,
    at,
    kind: 'attempt',
    cost
  })
  // No request was seen, although an agent can't work without one.
  if (!spend || (spend.requests === 0 && spend.prices.length === 0)) {
    return [charge('unknown', NO_COST)]
  }
  const isPartial = isTraced && trace.state === 'partial'
  const priced = spend.prices.map(({ currency, micros, basis, table }) =>
    charge([currency, basis, table ?? ''].join(' '), {
      currency,
      micros: String(micros),
      quality: isPartial ? 'partial' : basis === 'charge' ? 'reported' : 'estimated'
    })
  )
  const isMissing = spend.unpriced > 0 || (isPartial && priced.length === 0)
  return isMissing ? [...priced, charge('unpriced', NO_COST)] : priced
}

function sumKnown(values: readonly (number | null)[]): number | null {
  return values.includes(null) ? null : values.reduce<number>((sum, value) => sum + (value ?? 0), 0)
}

/** What a specialist cost, on the attempt of its lead that was at work when it was asked. */
function withSpecialists(
  attempts: readonly UnitAttempt[],
  specialists: readonly HeldRecord[],
  isOfLead: (index: number, lead: string | null) => boolean = () => true
): UnitAttempt[] {
  const added = specialists.map((specialist) => {
    const { startedAt, charges } = recordUnit(specialist)
    const { delegatedBy } = specialist.run
    const own = attempts.flatMap((_attempt, index) => (isOfLead(index, delegatedBy) ? index : []))
    const index = own.findLast(
      (at) => (attempts[at]?.startedAt ?? 0) <= (startedAt ?? Number.POSITIVE_INFINITY)
    )
    return { index: index ?? own[0], charges }
  })
  return attempts.map((attempt, at) => ({
    ...attempt,
    charges: [
      ...attempt.charges,
      ...added.flatMap(({ index, charges }) => (index === at ? charges : []))
    ]
  }))
}

/** `specialists` are the chats that this one delegated to. Their work and its cost are its own. */
export function recordUnit(record: HeldRecord, specialists: readonly HeldRecord[] = []): WorkUnit {
  const verdict = recordVerdict(record)
  const held = record.attempts.map((attempt, index): UnitAttempt => ({
    id: attempt.id,
    startedAt: isKnown(attempt.startedAt) ? attempt.startedAt : null,
    end: isKnown(attempt.end) ? attempt.end : null,
    verdict: index === record.attempts.length - 1 ? verdict : null,
    configuration: isKnown(attempt.configuration) ? attempt.configuration : null,
    trace: record.source === 'chat' ? attempt.trace.state : null,
    charges: attemptCharges(record.id, attempt)
  }))
  const { newest } = record.claims
  const claimedAt = isKnown(newest) && newest ? newest.at : null
  const startedAt = isKnown(record.run.createdAt) ? record.run.createdAt : null
  // Someone asked for this work, so a program that never got to it is still one attempt.
  const attempts = withSpecialists(
    held.length > 0
      ? held
      : [
          {
            id: record.id,
            startedAt,
            end: null,
            verdict,
            configuration: null,
            trace: null,
            charges: [{ id: record.id, at: startedAt, kind: 'attempt', cost: NO_COST }]
          }
        ],
    specialists
  )
  return {
    id: record.id,
    kind: record.source,
    at: Math.max(claimedAt ?? 0, lastStart(record) || (startedAt ?? 0)),
    startedAt,
    verifiedAt: verdict.state === 'verified' ? claimedAt : null,
    verdict,
    firstPass: verdict.reason === 'did-not-finish' ? false : firstPassOf(record),
    attempts,
    charges: attempts.flatMap(({ charges }) => charges),
    interventions: isKnown(record.interventions)
      ? record.interventions
      : record.attempts.length === 0
        ? null
        : sumKnown(
            record.attempts.map(({ trace }) =>
              'collection' in trace && isKnown(trace.interventions) ? trace.interventions : null
            )
          ),
    corrections: isKnown(record.corrections) ? record.corrections.length : null,
    elapsedMs: isKnown(record.elapsedMs) ? record.elapsedMs : null
  }
}

type RunInput = {
  run: ObservedRun
  stages: readonly ProviderStage[]
  facts: readonly OutcomeObservation[]
  /** What the hosts exported of the chats that this run started. */
  chats: readonly HeldRecord[]
  /** The chats that those delegated to, whose cost Pipelines doesn't know. */
  specialists: readonly HeldRecord[]
}

function runVerdict({ run, facts }: RunInput): Verdict {
  if (run.status === 'running') {
    return { state: 'unknown', reason: 'running' }
  }
  const said = facts.findLast(({ fact }) => fact === 'verification')?.value
  if (said === 'failed') {
    return { state: 'failed', reason: 'checks-failed' }
  }
  if (run.status === 'stopped') {
    return { state: 'unknown', reason: 'interrupted' }
  }
  return said === 'verified'
    ? { state: 'verified', reason: 'checks-passed' }
    : { state: 'unknown', reason: said === 'none' ? 'nothing-checked' : 'claims-unknown' }
}

/** Pipelines gives the verdict and the cost of its runs. Its chats only add what it doesn't know. */
export function runUnit(input: RunInput): WorkUnit {
  const { run, stages, facts, chats, specialists } = input
  const verdict = runVerdict(input)
  const byName = new Map(chats.map((chat) => [chat.run.sessionId, recordUnit(chat)]))
  const sessions = stages
    .flatMap((stage) => stage.sessions)
    .toSorted((left, right) => left.startedAt.localeCompare(right.startedAt))
  const held = sessions.map((session, index): UnitAttempt => {
    const last = byName.get(session.sessionId)?.attempts.at(-1)
    return {
      id: `run:${run.runId}:${session.chargeId ?? session.sessionId}`,
      startedAt: Date.parse(session.startedAt),
      end: session.outcome,
      verdict: index === sessions.length - 1 ? verdict : null,
      configuration: last?.configuration ?? null,
      trace: last?.trace ?? null,
      charges: [
        {
          id: `run:${run.runId}:${session.chargeId ?? session.sessionId}`,
          at: Date.parse(session.startedAt),
          kind: 'attempt',
          cost: session.cost
        }
      ]
    }
  })
  const attempts = withSpecialists(
    held,
    specialists,
    (index, lead) => sessions[index]?.sessionId === lead
  )
  const isWhole = run.detailState === 'loaded' && !run.detailTruncated
  const wasRetried = stages.some((stage) => stage.attempts > 1)
  const hadWorker = facts.findLast(({ fact }) => fact === 'worker')?.value !== 'none'
  return {
    id: `run:${run.runId}`,
    kind: 'run',
    at: run.startedMs ?? 0,
    startedAt: run.startedMs,
    verifiedAt: verdict.state === 'verified' ? run.finishedMs : null,
    verdict,
    firstPass:
      wasRetried || verdict.state === 'failed'
        ? false
        : isWhole && verdict.state === 'verified'
          ? true
          : null,
    attempts:
      attempts.length > 0 || !hadWorker
        ? attempts
        : [
            {
              id: `run:${run.runId}`,
              startedAt: run.startedMs,
              end: run.status,
              verdict,
              configuration: null,
              trace: null,
              charges: runCharges(run, [])
            }
          ],
    charges: [
      ...(hadWorker || run.cost.micros !== null ? runCharges(run, [...byName.values()]) : []),
      ...specialists.flatMap((specialist) => recordUnit(specialist).charges)
    ],
    interventions: isWhole ? run.interventions : null,
    corrections: null,
    elapsedMs: null
  }
}

/** One cost for the run. Only when Pipelines has none does that of its chats stand in, as a part. */
function runCharges(run: ObservedRun, chats: readonly WorkUnit[]): Charge[] {
  const own = { id: `run:${run.runId}`, at: run.startedMs, kind: 'run' }
  if (run.cost.micros !== null) {
    const { cost } = run
    return [{ ...own, cost: run.status === 'running' ? { ...cost, quality: 'partial' } : cost }]
  }
  return [...chats.flatMap(({ charges }) => charges), { ...own, cost: NO_COST }]
}

/** A loop's own checks settle nothing. What it says of its end isn't repeated here as a success. */
function loopEnd(summary: StoredLoop['summary']): string | null {
  if (summary?.state === 'open') {
    return 'open'
  }
  const outcome = summary?.outcome ?? null
  return outcome === null || outcome === 'stopped' ? outcome : 'completed'
}

/** A loop that a person linked to the issue of a task. One that can't be read has a missing cost. */
export function loopAttempt({ loopId, summary }: StoredLoop): UnitAttempt {
  const id = `loop:${loopId}`
  const at = summary?.startedAt ?? null
  const spent = summary?.total.cost
  const isPriced = spent !== undefined && spent.micros !== null
  const charge = { id, at, kind: 'loop' }
  const priced: Charge[] = isPriced
    ? [
        {
          ...charge,
          cost: {
            currency: 'USD',
            micros: String(spent.micros),
            quality: summary?.state === 'open' ? 'partial' : spent.quality
          }
        }
      ]
    : []
  // An amount that its owner typed in isn't in the cost, and isn't what it cost either.
  const isMissing = !isPriced || (summary?.total.assumedMicros ?? 0) > 0
  return {
    id,
    startedAt: at,
    end: loopEnd(summary),
    verdict: { state: 'unknown', reason: 'loop-not-judged' },
    configuration: null,
    trace: null,
    charges: isMissing ? [...priced, { ...charge, id: `${id}:unpriced`, cost: NO_COST }] : priced
  }
}
