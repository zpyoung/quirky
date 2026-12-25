import type { Known } from '@quirky/plugin-sdk/trajectory'
import type { ReadSpan } from '../observation/observation-contract'
import type { ObservedRun } from '../observation/observations'
import type { Place, SpanOutcome, StartedAfter } from '../observed-flow/match-contract'
import { runCoverage } from '../observed-flow/match-coverage'
import { orderOf, type SpanOrder } from '../observed-flow/span-order'
import { outcomeOf } from '../observed-flow/span-outcome'
import { placeKey, type SpanPlaces } from '../observed-flow/span-places'
import { groupsOf } from '../observed-flow/step-attempts'
import { onlyPlace } from '../observed-flow/step-matching'
import { SpanNesting } from './span-nesting'

const ATTEMPTS_SHOWN = 8

/** One run with the code that each of its spans ran in, as far as its own evidence goes. */
export type PlacedRun = {
  run: Pick<ObservedRun, 'spans' | 'unread' | 'repeatedStreams' | 'summary'>
  places: ReadonlyMap<string, SpanPlaces>
}

type AttemptDoubt =
  | 'nesting_unknown'
  | 'outcome_unknown'
  | 'nested_attempts'
  | 'several_steps'
  | 'attempt_order_unknown'
  | 'failed_after_completion'
  | 'retried'
  | 'attempts_failed'
type RunDoubt =
  | 'no_span'
  | 'place_unknown'
  | 'place_ambiguous'
  | 'no_operation_id'
  | 'run_incomplete'
  | 'spans_left_out'
  | 'limit_reached'

/** Why a run can't show that nothing completed twice. */
export type OnceDoubt = {
  reason: AttemptDoubt | RunDoubt
  /** Spans it is about. */
  count?: number
  held?: number
  expected?: Known<number>
}

type ShownAttempt = {
  span: string
  sequence: ReadSpan['sequence']
  outcome: SpanOutcome
  /** Other attempts shown here that started earlier for sure, and what proves it. */
  startedAfter: { span: string; basis: StartedAfter['basis'][] }[]
}

/** One operation that completed more than once. Whether each completion had the effect isn't known. */
export type RepeatedCompletion = {
  operation: string
  /** Completions of which none can be a part of another. */
  completions: number
  attempts: ShownAttempt[]
  omitted: number
}

export type RetriedOperation = {
  operation: string
  failed: string[]
  completed: string
  /** Whether a span inside a failed attempt reported success. */
  insideCompleted: boolean
  effectOfFailure: 'uncertain'
}

export type OnceJudgement = {
  /** `none_seen` is no proof, and says nothing about code that records no spans. */
  result: 'counterexample' | 'none_seen' | 'unknown'
  repeated: RepeatedCompletion[]
  retries: RetriedOperation[]
  doubts: OnceDoubt[]
}

type Attempt = {
  id: string
  trace: string
  /** The step that the program names. */
  step: string | null
  /** Where the program says that it was started. */
  position: string | null
  outcome: SpanOutcome
  outermost: ReturnType<SpanNesting['outermost']>
}

/** What was proven about the order in one run, forwards and backwards. */
type ProvenOrder = {
  earlier: ReadonlyMap<string, readonly StartedAfter[]>
  later: ReadonlyMap<string, readonly StartedAfter[]>
}

type Location = 'here' | 'ambiguous' | 'elsewhere' | 'unplaced' | 'unread'

function positionOf({ source }: ReadSpan): string | null {
  const { file, position } = source ?? {}
  return position ? `${file} ${position.line}:${position.column}` : null
}

function locationOf(places: SpanPlaces, here: string): Location {
  const { places: found, reason } = places
  // What runs in a callback of the function can be its work, and can be a part of one call.
  const isAround = (one: Place) => placeKey(one) === here || placeKey(one).startsWith(`${here}>`)
  if (reason === 'limit_reached') {
    return 'unread'
  }
  const only = onlyPlace(places)
  if (only) {
    return placeKey(only) === here ? 'here' : isAround(only) ? 'ambiguous' : 'elsewhere'
  }
  if (found.some(isAround)) {
    return 'ambiguous'
  }
  // The linked function is in the index, so a place that isn't there can't be this one. A manifest
  // that was given is taken to name every step of it.
  const provenElsewhere =
    reason === 'step_not_declared' || (reason === 'several_places' && found.length > 0)
  return provenElsewhere ? 'elsewhere' : 'unplaced'
}

function provenOrder(order: ReadonlyMap<string, SpanOrder>): ProvenOrder {
  const earlier = new Map([...order].map(([id, { startedAfter }]) => [id, startedAfter]))
  const later = new Map<string, StartedAfter[]>()
  for (const [id, before] of earlier) {
    for (const { span, basis } of before) {
      const known = later.get(span) ?? []
      known.push({ span: id, basis })
      later.set(span, known)
    }
  }
  return { earlier, later }
}

/** Every span that a path of claims leads to, with the kinds of claims on the shortest path. */
function reachedFrom(
  start: string,
  next: ReadonlyMap<string, readonly StartedAfter[]>
): Map<string, ReadonlySet<StartedAfter['basis']>> {
  const reached = new Map<string, ReadonlySet<StartedAfter['basis']>>([[start, new Set()]])
  for (const [id, path] of reached) {
    for (const { span, basis } of next.get(id) ?? []) {
      if (!reached.has(span)) {
        reached.set(span, path.has(basis) ? path : new Set([...path, basis]))
      }
    }
  }
  reached.delete(start)
  return reached
}

/** Whether two attempts, of which neither is known to be around the other, are two pieces of work. */
function areSeparate(a: Attempt, b: Attempt): boolean {
  // A parent always belongs to the trace of its span.
  return (
    a.trace !== b.trace ||
    a.outermost.id === b.outermost.id ||
    (a.outermost.rooted && b.outermost.rooted)
  )
}

/** One call can record several steps of a function, each with a span of its own. */
function areOfTwoSteps(a: Attempt, b: Attempt): boolean {
  const name = a.step !== null && b.step !== null ? 'step' : 'position'
  return a[name] !== null && b[name] !== null && a[name] !== b[name]
}

/** Completions that no single call can have made, or none when that isn't sure of any two. */
function separateCompletions(attempts: readonly Attempt[]): Attempt[] {
  const steps = [...new Set(attempts.map(({ step }) => step))]
  const [most = []] = steps
    .map((name) => separateAmong(attempts.filter(({ step }) => step === name || step === null)))
    .toSorted((a, b) => b.length - a.length)
  return most
}

function separateAmong(attempts: readonly Attempt[]): Attempt[] {
  const areTwoCalls = (a: Attempt, b: Attempt) => areSeparate(a, b) && !areOfTwoSteps(a, b)
  const first = attempts.find((one) =>
    attempts.some((other) => other !== one && areTwoCalls(one, other))
  )
  const chosen = first ? [first] : []
  for (const one of first ? attempts : []) {
    if (one !== first && chosen.every((other) => areTwoCalls(one, other))) {
      chosen.push(one)
    }
  }
  return chosen
}

/** Why the attempts of one operation, of which no two completed for sure, leave it open. */
function doubtAbout(
  attempts: readonly Attempt[],
  innermost: readonly Attempt[],
  nesting: SpanNesting,
  order: ProvenOrder
): OnceDoubt | null {
  if (innermost.length > 1) {
    const canBeNested = innermost.some((one, at) =>
      innermost.slice(at + 1).some((other) => !areSeparate(one, other))
    )
    return { reason: canBeNested ? 'nesting_unknown' : 'several_steps' }
  }
  const unended = attempts.filter(({ outcome }) => outcome === 'unknown').length
  if (unended > 0) {
    return { reason: 'outcome_unknown', count: unended }
  }
  const around = nesting.around(attempts.map(({ id }) => id))
  if (attempts.some(({ id }) => around.has(id))) {
    return { reason: 'nested_attempts' }
  }
  const open = attempts.some((one, at) =>
    attempts.slice(at + 1).some((other) => !areSeparate(one, other))
  )
  if (open) {
    return { reason: 'nesting_unknown' }
  }
  const failed = attempts.filter(({ outcome }) => outcome === 'reported_error')
  const [completed] = innermost
  if (!completed) {
    return failed.length > 1 ? { reason: 'attempts_failed', count: failed.length } : null
  }
  if (failed.length === 0) {
    return null
  }
  if (failed.some((one) => areOfTwoSteps(one, completed))) {
    return { reason: 'several_steps' }
  }
  const before = reachedFrom(completed.id, order.earlier)
  const after = reachedFrom(completed.id, order.later)
  if (failed.some(({ id }) => !before.has(id) && !after.has(id))) {
    return { reason: 'attempt_order_unknown' }
  }
  return { reason: failed.some(({ id }) => after.has(id)) ? 'failed_after_completion' : 'retried' }
}

function shownAttempts(
  spans: readonly ReadSpan[],
  counted: readonly Attempt[],
  { earlier }: ProvenOrder
): ShownAttempt[] {
  const first = [...counted, ...spans].map(({ id }) => id)
  const kept = new Set([...new Set(first)].slice(0, ATTEMPTS_SHOWN))
  return spans.flatMap((span) => {
    if (!kept.has(span.id)) {
      return []
    }
    const before = [...reachedFrom(span.id, earlier)].filter(([id]) => kept.has(id))
    return [
      {
        span: span.id,
        sequence: span.sequence,
        outcome: outcomeOf(span),
        startedAfter: before.map(([id, basis]) => ({ span: id, basis: [...basis] }))
      }
    ]
  })
}

/** The doubts about where the spans ran, which can hide an attempt from every other test. */
function locationDoubts(
  { run, places }: PlacedRun,
  here: string
): { found: ReadSpan[]; doubts: OnceDoubt[] } {
  const spans: Record<Location, ReadSpan[]> = {
    here: [],
    ambiguous: [],
    elsewhere: [],
    unplaced: [],
    unread: []
  }
  for (const span of run.spans) {
    spans[locationOf(places.get(span.id)!, here)].push(span)
  }
  const possible = [...spans.here, ...spans.ambiguous, ...spans.unplaced]
  const sharing = new Map<string | null, number>()
  for (const { operation } of possible) {
    sharing.set(operation, (sharing.get(operation) ?? 0) + 1)
  }
  // Alone with its operation, a span is one attempt wherever it ran.
  const counted = (some: readonly ReadSpan[]) =>
    some.filter(
      ({ operation }) =>
        spans.here.length === 0 || operation === null || (sharing.get(operation) ?? 0) > 1
    ).length
  const unnamed = spans.here.filter(({ operation }) => operation === null).length
  const doubts: [RunDoubt, number][] = [
    ['place_unknown', counted(spans.unplaced)],
    ['place_ambiguous', counted(spans.ambiguous)],
    ['no_operation_id', unnamed],
    ['spans_left_out', run.unread],
    ['limit_reached', spans.unread.length]
  ]
  const nowhere = possible.length + spans.unread.length + run.unread === 0
  return {
    found: spans.here,
    doubts: [
      ...(nowhere ? [{ reason: 'no_span' as const }] : []),
      ...doubts.flatMap(([reason, count]) => (count > 0 ? [{ reason, count }] : []))
    ]
  }
}

/** One doubt for each reason, about all the operations that have it. */
function byReason(doubts: readonly OnceDoubt[]): OnceDoubt[] {
  const merged = new Map<OnceDoubt['reason'], OnceDoubt>()
  for (const doubt of doubts) {
    const known = merged.get(doubt.reason)
    const count = (known?.count ?? 0) + (doubt.count ?? 0)
    merged.set(doubt.reason, count > 0 ? { ...doubt, count } : doubt)
  }
  return [...merged.values()]
}

/**
 * Whether an operation completed more than once in one function, as far as one run shows it. No time
 * and no span name takes part, and whatever isn't proven stays a doubt.
 */
export function judgeOnce(placed: PlacedRun, here: Place): OnceJudgement {
  const { run } = placed
  const byId = new Map(run.spans.map((span) => [span.id, span]))
  const nesting = new SpanNesting(byId)
  const order = provenOrder(orderOf(run.spans, run.repeatedStreams))
  const { found, doubts } = locationDoubts(placed, placeKey(here))
  const repeated: RepeatedCompletion[] = []
  const retries: RetriedOperation[] = []
  const ofAttempts: OnceDoubt[] = []
  let completedInside: ReadonlySet<string> | null = null

  for (const { operation, spans } of groupsOf(found, () => here)) {
    const attempts = spans
      .map((span): Attempt => ({
        id: span.id,
        trace: span.trace,
        step: span.step,
        position: positionOf(span),
        outcome: outcomeOf(span),
        outermost: nesting.outermost(span.id)
      }))
      .sort((a, b) => (a.id < b.id ? -1 : 1))
    const completed = attempts.filter(({ outcome }) => outcome === 'reported_ok')
    // A completion around another one can be the same work, recorded twice.
    const wrappers = nesting.around(completed.map(({ id }) => id))
    const innermost = completed.filter(({ id }) => !wrappers.has(id))
    const separate = separateCompletions(innermost)
    if (separate.length > 0) {
      const shown = shownAttempts(spans, separate, order)
      repeated.push({
        operation,
        completions: separate.length,
        attempts: shown,
        omitted: spans.length - shown.length
      })
      continue
    }
    const doubt = doubtAbout(attempts, innermost, nesting, order)
    if (doubt) {
      ofAttempts.push(doubt)
    }
    if (doubt?.reason === 'retried') {
      const failed = spans.filter((span) => outcomeOf(span) === 'reported_error')
      completedInside ??= nesting.around(
        run.spans.flatMap((span) => (outcomeOf(span) === 'reported_ok' ? [span.id] : []))
      )
      retries.push({
        operation,
        failed: failed.map(({ id }) => id),
        completed: innermost[0]!.id,
        insideCompleted: failed.some(({ id }) => completedInside?.has(id)),
        effectOfFailure: 'uncertain'
      })
    }
  }

  const { whole, spans } = runCoverage(run)
  const all = [
    ...doubts,
    ...byReason(ofAttempts),
    ...(whole ? [] : [{ reason: 'run_incomplete' as const, ...spans }])
  ]
  const result = repeated.length > 0 ? 'counterexample' : all.length > 0 ? 'unknown' : 'none_seen'
  return { result, repeated, retries, doubts: all }
}
