// The avoidable-token rule, as docs/reference/trace-observation.md states it. It estimates what was
// sent twice. It doesn't say what would have been paid without the second read.

import {
  isTrajectoryUnknown,
  type Known,
  type TrajectoryContext,
  type TrajectoryEvent
} from '../../packages/plugin-sdk/trajectory'
import {
  AVOIDABLE_TOKEN_RULE,
  CHARACTERS_PER_TOKEN,
  type TraceReadSum,
  type TraceRepeatedReads
} from '../../shared/trace-cost'

type ReadContent = NonNullable<TrajectoryContext['result']>
type Read = { output: Known<string>; revision: string; compactions: number }

const nothing = (): TraceReadSum => ({ reads: 0, tokens: 0, unknownSize: 0 })

function add(sum: TraceReadSum, characters: Known<number>): void {
  sum.reads += 1
  if (typeof characters === 'number') {
    sum.tokens += Math.ceil(characters / CHARACTERS_PER_TOKEN)
  } else {
    sum.unknownSize += 1
  }
}

const isFileRead = (event: TrajectoryEvent): boolean =>
  event.type === 'tool' &&
  event.phase === 'ended' &&
  event.outcome === 'success' &&
  event.name === 'read'

/** The outputs each request was the first to leave out, or null where no request says. */
function evictionsAfter(
  history: readonly TrajectoryEvent[],
  at: number
): ReadonlySet<string> | null {
  for (let next = at + 1; next < history.length; next += 1) {
    const context = history[next]?.context
    if (context && !isTrajectoryUnknown(context) && context.request) {
      return new Set(context.request.evicted)
    }
  }
  return null
}

/** `histories` has the events of each conversation, oldest first. */
export function repeatedReads(histories: Iterable<readonly TrajectoryEvent[]>): TraceRepeatedReads {
  const found: TraceRepeatedReads = {
    rule: AVOIDABLE_TOKEN_RULE,
    compared: 0,
    notRecorded: 0,
    avoidable: nothing(),
    revised: nothing(),
    afterCompaction: nothing(),
    afterEviction: nothing(),
    leftOut: nothing(),
    recalled: nothing()
  }
  for (const history of histories) {
    const latest = new Map<string, Read>()
    const evicted = new Set<string>()
    let compactions = 0
    const isEvicted = (output: Known<string>) => typeof output === 'string' && evicted.has(output)

    const sumFor = (
      { output, revision }: ReadContent,
      previous: Read,
      at: number
    ): TraceReadSum => {
      if (previous.revision !== revision) {
        return found.revised
      }
      if (previous.compactions !== compactions) {
        return found.afterCompaction
      }
      if (isEvicted(previous.output)) {
        return found.afterEviction
      }
      const next = evictionsAfter(history, at)
      return typeof output === 'string' && next?.has(output) ? found.leftOut : found.avoidable
    }

    for (const [at, event] of history.entries()) {
      if (event.type === 'compaction' && event.outcome === 'success') {
        compactions += 1
      }
      const context = event.context && !isTrajectoryUnknown(event.context) ? event.context : null
      context?.request?.evicted.forEach((output) => evicted.add(output))
      const content = context?.result
      if (content?.kind === 'recall') {
        add(found.recalled, content.characters)
      } else if (
        content &&
        typeof content.source === 'string' &&
        typeof content.revision === 'string'
      ) {
        const { source, revision, output, characters } = content
        found.compared += 1
        // A branch that was left has reads this one never saw.
        const lines = JSON.stringify([event.scope.branch, source])
        const previous = latest.get(lines)
        if (previous) {
          add(sumFor(content, previous, at), characters)
        }
        latest.set(lines, { output, revision, compactions })
      } else if (isFileRead(event)) {
        found.notRecorded += 1
      }
    }
  }
  return found
}
