import { createHash } from 'node:crypto'

/** The ID that `agentUsage@1` uses for a session that `sessions@1` returned. */
export function usageSessionId(projectKey, sessionId) {
  return createHash('sha256')
    .update(JSON.stringify([projectKey, sessionId]))
    .digest('hex')
}

/** What each sample added to its session's cost. A total below the last one is a restarted count. */
export function addedCosts(samples) {
  const totals = new Map()
  return samples.map(({ sessionId, micros, currency, quality }) => {
    if (micros === null || currency === null || quality === 'unavailable') {
      return null
    }
    const key = JSON.stringify([sessionId, currency])
    const total = BigInt(micros)
    const before = totals.get(key) ?? 0n
    totals.set(key, total)
    return total >= before ? total - before : total
  })
}
