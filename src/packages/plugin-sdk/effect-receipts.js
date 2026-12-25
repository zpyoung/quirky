const POLICIES = ['never', 'after-failure', 'same-operation']
const TARGET = ['kind', 'operationId', 'hostId', 'workspaceId', 'taskId', 'inputDigest']

function sortedKeys(_key, value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return value
  }
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, value[key]])
  )
}

/** The same text for the same value whatever its key order, for the owner to hash. */
export function canonicalEffectInput(value) {
  return JSON.stringify(value, sortedKeys) ?? 'null'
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
