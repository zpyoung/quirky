/**
 * Host-side verification wakes for parked Pi Durable answers. A checklist publish (checks ran,
 * CI landed) wakes the session's waiter, which signals the worker; the worker never polls the
 * host on a timer. This registry is only the live binding: the durable wait identity (request,
 * revision) is persisted in the session's receipt store, so a restart rebinds from there and
 * reconciles with one wake. Scoped by session and generation; stop unregisters.
 */
const waiters = new Map<string, Map<string, Set<() => void>>>()

/** Registers one wake for a session generation; returns its unregister. */
export function watchDurableVerification(
  sessionId: string,
  scopeKey: string,
  wake: () => void
): () => void {
  let scopes = waiters.get(sessionId)
  if (!scopes) {
    scopes = new Map()
    waiters.set(sessionId, scopes)
  }
  let watches = scopes.get(scopeKey)
  if (!watches) {
    watches = new Set()
    scopes.set(scopeKey, watches)
  }
  watches.add(wake)
  return () => {
    watches.delete(wake)
    if (watches.size === 0) {
      scopes.delete(scopeKey)
    }
    if (scopes.size === 0) {
      waiters.delete(sessionId)
    }
  }
}

/** Wakes every live generation waiter for a session whose checklist just published. */
export function wakeDurableVerification(sessionId: string): void {
  for (const watches of waiters.get(sessionId)?.values() ?? []) {
    for (const wake of watches) {
      wake()
    }
  }
}
