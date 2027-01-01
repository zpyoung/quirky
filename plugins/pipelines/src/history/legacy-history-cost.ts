import { addedCosts } from '@quirky/plugin-sdk/agent-usage'
import type { LegacyCost, LegacyRun, LegacySession } from './legacy-history-schema'

/** Totals costs the way the legacy store's aggregateCost did. */
export function aggregateLegacyCost(costs: readonly LegacyCost[]): LegacyCost {
  const known = costs.filter((c) => c.micros !== null)
  const currency = known[0]?.currency ?? null
  if (!currency || known.some((c) => c.currency !== currency)) {
    return {
      micros: null,
      currency: null,
      quality:
        known.length || costs.some((c) => c.quality === 'partial') ? 'partial' : 'unavailable'
    }
  }
  return {
    currency,
    micros: known.reduce((sum, c) => sum + BigInt(c.micros ?? '0'), 0n).toString(),
    quality:
      known.length !== costs.length || known.some((c) => c.quality === 'partial')
        ? 'partial'
        : known.some((c) => c.quality === 'estimated')
          ? 'estimated'
          : 'reported'
  }
}

/**
 * What each session's part in a stage cost. Its samples carry the running total of the whole agent
 * session, so one that went on into a later stage or round must not count its earlier cost again.
 */
export function legacySessionCosts(runs: readonly LegacyRun[]): Map<LegacySession, LegacyCost> {
  const sessions = runs.flatMap((run) => run.stages.flatMap((stage) => stage.sessions))
  const samples = sessions
    .flatMap((session) => session.usage.map((sample) => ({ session, sample })))
    .sort((a, b) => a.sample.capturedAt - b.sample.capturedAt)
  const added = addedCosts(
    samples.map(({ session, sample }) => ({
      sessionId: session.sessionId,
      micros: String(sample.micros),
      currency: sample.currency,
      quality: sample.quality
    }))
  )
  const amounts = new Map<LegacySession, LegacyCost[]>(sessions.map((session) => [session, []]))
  samples.forEach(({ session, sample }, index) => {
    const micros = added[index]?.toString() ?? null
    amounts.get(session)?.push({ currency: sample.currency, micros, quality: sample.quality })
  })
  return new Map([...amounts].map(([session, costs]) => [session, aggregateLegacyCost(costs)]))
}
