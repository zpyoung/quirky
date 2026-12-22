import { PromiseSettlementWaiters } from '../../shared/promise-settlement-waiters'

function getAbortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new Error('Auth filesystem operation aborted')
}

function scheduleAuthFilesystemOperation<T>(
  neededSignal: AbortSignal,
  operation: () => Promise<T>
): Promise<T> {
  return Promise.resolve().then(() => {
    if (neededSignal.aborted) {
      throw getAbortReason(neededSignal)
    }
    return operation()
  })
}

export type SharedAuthFilesystemOperation<T> = {
  result: Promise<T>
  wait: (signal: AbortSignal) => Promise<T>
}

/** Shares one raw operation with all callers for an auth path. */
export function createAuthFilesystemOperation<T>(
  operation: () => Promise<T>
): SharedAuthFilesystemOperation<T> {
  const neededController = new AbortController()
  const waiters = new Set<symbol>()
  let settled = false
  const result = scheduleAuthFilesystemOperation(neededController.signal, operation)
  const settlementWaiters = new PromiseSettlementWaiters(result, () => {
    settled = true
  })

  return {
    result,
    wait(signal) {
      if (signal.aborted) {
        if (!settled && waiters.size === 0) {
          neededController.abort(getAbortReason(signal))
        }
        return Promise.reject(getAbortReason(signal))
      }

      const waiter = Symbol('auth-filesystem-waiter')
      waiters.add(waiter)
      return settlementWaiters
        .wait({
          signal,
          abortInMicrotask: true,
          createAbortError: () => getAbortReason(signal)
        })
        .finally(() => {
          waiters.delete(waiter)
          if (!settled && waiters.size === 0) {
            neededController.abort(getAbortReason(signal))
          }
        })
    }
  }
}
