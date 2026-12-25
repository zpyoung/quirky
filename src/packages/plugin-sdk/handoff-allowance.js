import { nullable, record } from './wire-values.js'

export const ALLOWANCE_LIMITS = ['attempts', 'activeMs', 'costUsd']

const isAmount = nullable((value) => Number.isFinite(value) && value >= 0)
const isLimit = record({ limit: isAmount, spent: isAmount })

/** The allowance a handoff and a referee input carry in the same shape. */
export const isAllowance = record(
  Object.fromEntries(ALLOWANCE_LIMITS.map((name) => [name, isLimit]))
)

/** The first limit that rules out more spending: used up, or nobody knows how much of it is. */
export function blockingLimit(allowance) {
  for (const name of ALLOWANCE_LIMITS) {
    const { limit, spent } = allowance[name]
    if (limit !== null && (spent === null || spent >= limit)) {
      return { name, reason: spent === null ? 'allowance_unknown' : 'allowance_spent' }
    }
  }
  return null
}
