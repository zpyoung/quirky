import type { ReadSpan } from '../observation/observation-contract'
import type { StartedAfter } from './match-contract'

export type SpanOrder = {
  startedAfter: StartedAfter[]
  /** What makes a claim about the order of this span impossible. */
  gaps: ('repeated_sequence' | 'conflicting_order')[]
}

/** Spans on a circle of claims, or behind one. Their parents and links can't all be right. */
function contradicted(claims: ReadonlyMap<string, readonly StartedAfter[]>): Set<string> {
  const waiting = new Map([...claims].map(([id, earlier]) => [id, earlier.length]))
  const later = new Map<string, string[]>()
  for (const [id, earlier] of claims) {
    for (const { span } of earlier) {
      const known = later.get(span)
      if (known) {
        known.push(id)
      } else {
        later.set(span, [id])
      }
    }
  }
  const ready = [...waiting].flatMap(([id, count]) => (count === 0 ? [id] : []))
  for (const id of ready) {
    waiting.delete(id)
    for (const next of later.get(id) ?? []) {
      const count = waiting.get(next)! - 1
      waiting.set(next, count)
      if (count === 0) {
        ready.push(next)
      }
    }
  }
  return new Set(waiting.keys())
}

/**
 * What the spans say about which of them started first. A clock and the end of a span say nothing,
 * so two spans without a claim between them have no known order.
 */
export function orderOf(
  spans: readonly ReadSpan[],
  repeatedStreams: ReadonlySet<string>
): Map<string, SpanOrder> {
  const held = new Set(spans.map(({ id }) => id))
  const previous = new Map<string, string>()
  const claims = new Map<string, StartedAfter[]>()
  for (const { id, stream, sequence, parent, links } of spans) {
    const earlier: StartedAfter[] = []
    const claim = (span: string | null | undefined, basis: StartedAfter['basis']): void => {
      if (span && held.has(span) && !earlier.some((one) => one.span === span)) {
        earlier.push({ span, basis })
      }
    }
    if (typeof sequence === 'number' && !repeatedStreams.has(stream)) {
      claim(previous.get(stream), 'sequence')
      previous.set(stream, id)
    }
    claim(parent, 'parent')
    for (const link of links) {
      claim(link, 'link')
    }
    claims.set(id, earlier)
  }
  const conflicting = contradicted(claims)
  return new Map(
    spans.map(({ id, stream, sequence }): [string, SpanOrder] => [
      id,
      {
        startedAfter: claims
          .get(id)!
          .filter(({ basis }) => basis === 'sequence' || !conflicting.has(id)),
        gaps: [
          ...(typeof sequence === 'number' && repeatedStreams.has(stream)
            ? (['repeated_sequence'] as const)
            : []),
          ...(conflicting.has(id) ? (['conflicting_order'] as const) : [])
        ]
      }
    ])
  )
}
