import type { ReadSpan } from '../observation/observation-contract'
import type { MatchedSpan, ObservedFailure, Place, StepAttempts } from './match-contract'
import { placeKey } from './span-places'

const SPANS_SHOWN = 8
const REPEATS_SHOWN = 4

type Links = ReadonlyMap<string, readonly string[]>
type Group<Span> = { operation: string; place: Place; spans: Span[] }

/** Spans of one operation in one function. A span without either belongs to no group. */
export function groupsOf<Span extends Pick<ReadSpan, 'operation'>>(
  spans: readonly Span[],
  placeOf: (span: Span) => Place | null
): Group<Span>[] {
  const groups = new Map<string, Group<Span>>()
  for (const span of spans) {
    const { operation } = span
    const place = placeOf(span)
    if (operation === null || !place) {
      continue
    }
    const key = `${operation} ${placeKey(place)}`
    const group = groups.get(key) ?? { operation, place, spans: [] }
    group.spans.push(span)
    groups.set(key, group)
  }
  return [...groups.values()]
}

/** The spans of its group that each one links to and that started before it. */
function repeatsIn({ spans }: Group<MatchedSpan>): Links {
  const ids = new Set(spans.map(({ id }) => id))
  return new Map(
    spans.map(({ id, links, startedAfter }) => {
      // Links that contradict each other aren't in `startedAfter`, so they repeat nothing for sure.
      const earlier = new Set(startedAfter.map(({ span }) => span))
      return [id, [...new Set(links)].filter((link) => ids.has(link) && earlier.has(link))]
    })
  )
}

/** Lists each span after the ones it repeats. */
function byRepeats(spans: readonly MatchedSpan[], repeats: Links): MatchedSpan[] {
  const depths = new Map<string, number>()
  const depth = (id: string): number => {
    const known = depths.get(id)
    if (known !== undefined) {
      return known
    }
    const found = Math.max(0, ...repeats.get(id)!.map((earlier) => depth(earlier) + 1))
    depths.set(id, found)
    return found
  }
  return spans.toSorted((a, b) => depth(a.id) - depth(b.id) || (a.id < b.id ? -1 : 1))
}

function attemptsOf({ operation, place, spans }: Group<MatchedSpan>, repeats: Links): StepAttempts {
  const first = spans.filter(({ id }) => repeats.get(id)!.length === 0)
  const counted = spans.every(
    ({ stream, sequence, gaps }) =>
      stream === spans[0]!.stream &&
      typeof sequence === 'number' &&
      !gaps.includes('repeated_sequence')
  )
  // Those of one program are already in the order of their sequence.
  const listed = counted ? spans : byRepeats(spans, repeats)
  return {
    operation,
    place,
    relation: first.length === 1 ? 'linked' : counted ? 'sequence' : 'unordered',
    spans: listed.slice(0, SPANS_SHOWN).map(({ id, outcome }) => ({
      span: id,
      repeats: repeats.get(id)!.slice(0, REPEATS_SHOWN),
      outcome
    })),
    omitted: Math.max(0, spans.length - SPANS_SHOWN)
  }
}

/** The attempts and the failures in the spans of one question, which are in order of sequence. */
export function attemptsAndFailures(spans: readonly MatchedSpan[]): {
  attempts: StepAttempts[]
  failures: ObservedFailure[]
} {
  const attempts: StepAttempts[] = []
  const repeatedBy = new Map<string, string[]>()
  for (const group of groupsOf(spans, ({ match }) => match.place)) {
    const repeats = repeatsIn(group)
    for (const [id, earlier] of repeats) {
      for (const one of earlier) {
        repeatedBy.set(one, [...(repeatedBy.get(one) ?? []), id])
      }
    }
    if (group.spans.length > 1) {
      attempts.push(attemptsOf(group, repeats))
    }
  }
  const failures = spans.flatMap(({ id, outcome, match }): ObservedFailure[] =>
    outcome === 'reported_error'
      ? [
          {
            span: id,
            steps: match.steps.slice(0, REPEATS_SHOWN),
            effect: 'uncertain',
            repeatedBy: (repeatedBy.get(id) ?? []).slice(0, REPEATS_SHOWN)
          }
        ]
      : []
  )
  return { attempts, failures }
}
