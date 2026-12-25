import type { FlowStep } from '../flow/flow-contract'
import type { ReadSpan } from '../observation/observation-contract'
import type { MatchBasis, SpanMatch } from './match-contract'
import { placeKey, type SpanPlaces } from './span-places'

const SHOWN = 20

/** The function a step leads to: for a caller, the caller itself. */
export function placeOfStep({ direction, from, to }: FlowStep): string | null {
  const place = direction === 'upstream' ? from : to
  return place && placeKey(place)
}

/** The steps of one flow, by the function each of them leads to. */
function stepsByPlace(steps: readonly FlowStep[]): Map<string, FlowStep[]> {
  const byPlace = new Map<string, FlowStep[]>()
  for (const step of steps) {
    const place = placeOfStep(step)
    if (place !== null) {
      byPlace.set(place, [...(byPlace.get(place) ?? []), step])
    }
  }
  return byPlace
}

/** The functions each function of a flow calls. */
function callsByPlace(steps: readonly FlowStep[]): Map<string, string[]> {
  const calls = new Map<string, string[]>()
  for (const { direction, from, to } of steps) {
    if (direction === 'downstream' && from && to) {
      const caller = placeKey(from)
      calls.set(caller, [...(calls.get(caller) ?? []), placeKey(to)])
    }
  }
  return calls
}

/** Where a call to `target` can come from inside `start`. `target` records itself, so it ends a path. */
function callersInside(
  start: string,
  target: string,
  calls: ReadonlyMap<string, readonly string[]>
): Set<string> {
  const reached = new Set([start])
  for (const one of reached) {
    for (const next of calls.get(one) ?? []) {
      if (next !== target) {
        reached.add(next)
      }
    }
  }
  return reached
}

/** The one place that the evidence of a span settles. */
export const onlyPlace = ({ places: [first, ...others], reason }: SpanPlaces) =>
  first && others.length === 0 && reason === undefined ? first : null

function matched(
  places: SpanPlaces,
  parent: SpanPlaces | undefined,
  byPlace: ReadonlyMap<string, readonly FlowStep[]>,
  calls: ReadonlyMap<string, readonly string[]>
): SpanMatch {
  const { basis, places: found, reason, stated } = places
  if (found.length === 0) {
    return { status: 'unmatched', basis, reason, place: null, steps: [] }
  }
  const place = onlyPlace(places)
  const steps = found.flatMap((one) => byPlace.get(placeKey(one)) ?? [])
  const kept = steps.slice(0, SHOWN).map(({ id }) => id)
  if (!place) {
    const omitted = Math.max(found.length, steps.length) - SHOWN
    return {
      status: 'ambiguous',
      basis,
      reason,
      place: null,
      steps: kept,
      candidates: found.slice(0, SHOWN),
      ...(omitted > 0 ? { omitted } : {})
    }
  }
  const [step, ...others] = steps
  if (!step) {
    return { status: 'unmatched', basis, reason: 'outside_flow', place, steps: [] }
  }
  if (others.length === 0) {
    return { status: stated ? 'explicit' : 'inferred', basis, place, steps: [step.id] }
  }
  // Several steps lead here. The span says which one only through the span it started in.
  const caller = parent && onlyPlace(parent)
  const inside = caller && callersInside(placeKey(caller), placeKey(place), calls)
  const [only, ...more] = steps.filter(
    ({ direction, from }) => direction === 'downstream' && from && inside?.has(placeKey(from))
  )
  const all: MatchBasis[] = [...basis, 'parent_span']
  // A function in between that records nothing would have the same parent span.
  return only?.from && caller && more.length === 0 && placeKey(only.from) === placeKey(caller)
    ? { status: 'inferred', basis: all, place, steps: [only.id] }
    : {
        status: 'ambiguous',
        basis,
        reason: 'several_steps',
        place,
        steps: kept,
        ...(steps.length > SHOWN ? { omitted: steps.length - SHOWN } : {})
      }
}

/** Matches each span to the steps of one flow. Nothing is chosen where several fit. */
export function matchSteps(
  spans: readonly ReadSpan[],
  places: ReadonlyMap<string, SpanPlaces>,
  steps: readonly FlowStep[]
): Map<string, SpanMatch> {
  const byPlace = stepsByPlace(steps)
  const calls = callsByPlace(steps)
  return new Map(
    spans.map(({ id, parent }) => [
      id,
      matched(places.get(id)!, parent === null ? undefined : places.get(parent), byPlace, calls)
    ])
  )
}
