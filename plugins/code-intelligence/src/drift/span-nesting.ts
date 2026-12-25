import type { ReadSpan } from '../observation/observation-contract'

/** The outermost held span around another one, or that span itself. */
type Outermost = {
  id: string
  /** Whether it is a root, so that nothing unknown lies around it. */
  rooted: boolean
}

/** Spans whose parents lead back to themselves. At least one of those parents is wrong. */
function onCircles(spans: ReadonlyMap<string, ReadSpan>): Set<string> {
  const circles = new Set<string>()
  const seenFrom = new Map<string, string>()
  const parentOf = (id: string): string | null => spans.get(id)?.parent ?? null
  for (const start of spans.keys()) {
    let at: string | null = start
    while (at !== null && spans.has(at) && !seenFrom.has(at)) {
      seenFrom.set(at, start)
      at = parentOf(at)
    }
    if (at !== null && seenFrom.get(at) === start) {
      for (let id: string | null = at; id !== null && !circles.has(id); id = parentOf(id)) {
        circles.add(id)
      }
    }
  }
  return circles
}

/** Which spans of one run lie inside others, as far as their parents are held and make sense. */
export class SpanNesting {
  private readonly circles: ReadonlySet<string>
  private readonly known = new Map<string, Outermost>()

  constructor(private readonly spans: ReadonlyMap<string, ReadSpan>) {
    this.circles = onCircles(spans)
  }

  outermost(id: string): Outermost {
    const path: string[] = []
    let at = id
    let found = this.known.get(at)
    while (!found) {
      path.push(at)
      const parent = this.parentOf(at)
      found = parent ? this.known.get(parent) : { id: at, rooted: parent === null }
      at = parent ?? at
    }
    for (const one of path) {
      this.known.set(one, found)
    }
    return found
  }

  /** Every span that has at least one of these inside it. */
  around(ids: Iterable<string>): Set<string> {
    const found = new Set<string>()
    for (const id of ids) {
      for (let one = this.parentOf(id); one && !found.has(one); one = this.parentOf(one)) {
        found.add(one)
      }
    }
    return found
  }

  /** Null for a root, and undefined for a parent that isn't held or can't be right. */
  private parentOf(id: string): string | null | undefined {
    const parent = this.circles.has(id) ? undefined : this.spans.get(id)?.parent
    return parent && !this.spans.has(parent) ? undefined : parent
  }
}
