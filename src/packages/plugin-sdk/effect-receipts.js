import { canonicalJson } from './canonical-json.js'

const POLICIES = ['never', 'after-failure', 'same-operation']
const TARGET = ['kind', 'operationId', 'hostId', 'workspaceId', 'taskId', 'inputDigest']

function withoutUndefined(value) {
  if (Array.isArray(value)) {
    return value.map(withoutUndefined)
  }
  if (typeof value !== 'object' || value === null || value.constructor !== Object) {
    return value
  }
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, entry]) =>
      entry === undefined ? [] : [[key, withoutUndefined(entry)]]
    )
  )
}

export function canonicalEffectInput(value) {
  return canonicalJson(withoutUndefined(value))
}

export function decideEffect({ stored, current, observed }) {
  if (!stored) {
    return 'execute'
  }
  const { identity, state } = stored
  if (TARGET.some((key) => identity[key] !== current[key])) {
    return 'conflict'
  }
  if (state === 'succeeded' || state === 'canceled') {
    return 'replay'
  }
  // The stricter side wins, and a policy this version doesn't know counts as the strictest.
  const rank = Math.min(POLICIES.indexOf(identity.policy), POLICIES.indexOf(current.policy))
  const policy = POLICIES[Math.max(rank, 0)]
  if (state === 'failed') {
    return policy === 'never' ? 'replay' : 'execute'
  }
  if (observed === undefined) {
    return 'reconcile'
  }
  if (observed === 'started') {
    return 'replay'
  }
  if (observed === 'not-started') {
    return policy === 'never' ? 'hold' : 'execute'
  }
  return policy === 'same-operation' ? 'execute' : 'hold'
}
