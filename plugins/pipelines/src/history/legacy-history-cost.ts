import type { LegacyCost, LegacyRun, LegacySession } from './legacy-history-schema'

/**
 * Cost rollup ported from the legacy store's aggregateCost/attemptCosts:
 * usage samples are cumulative micros per (session, currency), so a session's
 * cost is the sum of positive deltas between successive samples.
 */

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

export function sessionLegacyCost(session: LegacySession): LegacyCost {
  const high = new Map<string, number>()
  const amounts = [...session.usage]
    .sort((a, b) => a.capturedAt - b.capturedAt)
    .map((sample) => {
      const before = high.get(sample.currency) ?? 0
      high.set(sample.currency, Math.max(before, sample.micros))
      return {
        currency: sample.currency,
        micros: String(Math.max(0, sample.micros - before)),
        quality: sample.quality
      }
    })
  return aggregateLegacyCost(amounts)
}

export function runLegacyCost(run: LegacyRun): LegacyCost {
  return aggregateLegacyCost(
    run.stages.flatMap((stage) => stage.sessions.map((session) => sessionLegacyCost(session)))
  )
}
