import {
  createMemoryTrajectory,
  TRAJECTORY_BATCH_LIMIT
} from '../../../src/packages/plugin-sdk/trajectory.js'
import { matchTrajectories, sortMatches } from './trajectory-pattern-matcher.mjs'
import { TRIAL_PATTERNS, TRIAL_SCOPES } from './trial-corpus.mjs'

export function batchesOf(deliveries) {
  return Array.from({ length: Math.ceil(deliveries.length / TRAJECTORY_BATCH_LIMIT) }, (_, index) =>
    deliveries.slice(index * TRAJECTORY_BATCH_LIMIT, (index + 1) * TRAJECTORY_BATCH_LIMIT)
  )
}

export async function readHistory(history, scope, limit = TRAJECTORY_BATCH_LIMIT) {
  const events = []
  let cursor = null
  let more = true
  while (more) {
    const page = await history.read({ ...scope, cursor, limit })
    if (page.status !== 'page') {
      throw new Error(`History reset: ${page.reason}`)
    }
    events.push(...page.events)
    cursor = page.cursor
    more = page.more
  }
  return { events, cursor }
}

const inScope = (scope) => (hole) => hole.project === scope.project && hole.host === scope.host

/** What every read must answer for these events, by the reference matcher. */
export function answersFor(
  events,
  missing,
  { scopes = TRIAL_SCOPES, patterns = () => TRIAL_PATTERNS } = {}
) {
  return scopes.map((scope, index) => ({
    scope,
    events: events[index],
    matches: Object.fromEntries(
      Object.entries(patterns(events[index])).map(([name, pattern]) => [
        name,
        matchTrajectories(events[index], pattern, {
          host: scope.host,
          missing: missing.filter(inScope(scope))
        })
      ])
    )
  }))
}

/**
 * The contract's in-memory consumer decides receipts, history and coverage. `corpus` names other
 * scopes than the synthetic ones, and the patterns to ask of each scope's events.
 */
export async function referenceFor(deliveries, corpus = {}) {
  const memory = createMemoryTrajectory({ maxEvents: deliveries.length + 1 })
  const receipts = []
  for (const batch of batchesOf(deliveries)) {
    receipts.push(...(await memory.accept(batch)))
  }
  const coverage = await memory.coverage()
  const events = []
  for (const scope of corpus.scopes ?? TRIAL_SCOPES) {
    events.push((await readHistory(memory.history, scope)).events)
  }
  return { receipts, coverage, answers: answersFor(events, coverage.missing, corpus) }
}

/** The records the generator planted, which the reference matcher must find and nothing else. */
export function plantedMatches(planted, scopeIndex, pattern) {
  return sortMatches(
    planted.filter((entry) => entry.scope === scopeIndex && entry.pattern === pattern)
  )
}
