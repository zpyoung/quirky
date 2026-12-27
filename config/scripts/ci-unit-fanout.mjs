import { readFileSync } from 'node:fs'
import { FULL_SHARD_COUNT } from './ci-unit-selection.mjs'

// 24 shards finished no sooner than 14 in 34 PR runs and cost 17 more runner minutes.
export const FULL_SHARD_CHOICES = [8, 10, 14]
const PINNED_SHARD_COUNTS = ['5', '8', '10', '14', '20', '22', '24']

// Fitted to 34 full x64 runs, and within 10% of ARM shards at 14 wide.
const WORKERS_PER_SHARD = 3
const ADDED_SHARD_MS = 102_000
const SLOWEST_SHARD_FACTOR = 1.28
const ACCEPTED_DELAY = 1.1

/** Estimate finish and runner time for each width when at most `slots` shards run together. */
export function estimateFullWidths(workMs, slots) {
  return FULL_SHARD_CHOICES.map((count) => {
    const shardMs = ADDED_SHARD_MS + workMs / WORKERS_PER_SHARD / count
    return {
      count,
      finishMs: Math.round(Math.ceil(count / slots) * shardMs * SLOWEST_SHARD_FACTOR),
      runnerMs: Math.round(shardMs * count)
    }
  })
}

/** The cheapest width expected to finish within 10% of the fastest one. */
export function chooseFullWidth(estimates) {
  const fastest = Math.min(...estimates.map(({ finishMs }) => finishMs))
  return estimates
    .filter(({ finishMs }) => finishMs <= fastest * ACCEPTED_DELAY)
    .reduce((best, width) => (width.runnerMs < best.runnerMs ? width : best)).count
}

/**
 * Resolve the full-suite width: a number always wins, `auto` follows measured demand, and missing
 * or invalid demand uses the fixed default.
 */
export function resolveFullShardCount({ requested, workMs, sharePath }) {
  const request = requested || String(FULL_SHARD_COUNT)
  if (request !== 'auto') {
    if (!PINNED_SHARD_COUNTS.includes(request)) {
      throw new Error(
        `QUIRKY_UNIT_FULL_SHARD_COUNT must be auto or one of ${PINNED_SHARD_COUNTS.join(', ')}`
      )
    }
    return { count: Number(request), source: 'pinned' }
  }
  try {
    const share = JSON.parse(readFileSync(sharePath, 'utf8'))
    // Zero slots is a real grant, not bad evidence: narrowest width, not the default.
    if (!Number.isInteger(share.slots) || Math.sign(share.slots) === -1) {
      throw new Error('Invalid runner share')
    }
    const estimates = estimateFullWidths(workMs, Math.max(1, share.slots))
    return { count: chooseFullWidth(estimates), source: 'demand', share, estimates }
  } catch (error) {
    return { count: FULL_SHARD_COUNT, source: 'fallback', reason: String(error) }
  }
}
