// Validates a PTY working directory before spawn, so node-pty cannot fail with
// an opaque ENOENT. Split from local-pty-utils to keep that file under its line
// cap; the async path carries the cancellation contract described below.

import { existsSync, statSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { release } from 'node:os'

const pendingWorkingDirectoryValidations = new Map<string, Promise<void>>()

/** Thrown when the caller gave up on a probe that is still running. */
export class WorkingDirectoryValidationAbortedError extends Error {
  constructor(cwd: string) {
    super(`Working directory validation for "${cwd}" was canceled.`)
    this.name = 'WorkingDirectoryValidationAbortedError'
  }
}

/** Test seam: the map is module-level, so an unsettled probe would leak across tests. */
export function _resetWorkingDirectoryValidationStateForTest(): void {
  pendingWorkingDirectoryValidations.clear()
}

export function formatLocalPtyEnvironmentDiag(extra: Record<string, string> = {}): string {
  const systemVersion =
    (process as NodeJS.Process & { getSystemVersion?: () => string }).getSystemVersion?.() ||
    release()
  const parts = {
    ...extra,
    arch: process.arch,
    platform: `${process.platform} ${systemVersion}`,
    quirky: process.env.QUIRKY_APP_VERSION?.trim() || '0.0.0-dev'
  }
  return Object.entries(parts)
    .map(([key, value]) => `${key}: ${value}`)
    .join(', ')
}

function throwMissingWorkingDirectory(cwd: string): never {
  throw new Error(
    `Working directory "${cwd}" does not exist. ` +
      `It may have been deleted or is on an unmounted volume ` +
      `(${formatLocalPtyEnvironmentDiag({ cwd })}).`
  )
}

/**
 * Validate that a working directory exists and is a directory.
 * Rejects with a descriptive Error if not.
 */
export async function validateWorkingDirectory(cwd: string): Promise<void> {
  if (!existsSync(cwd)) {
    throwMissingWorkingDirectory(cwd)
  }
  if (!statSync(cwd).isDirectory()) {
    throw new Error(`Working directory "${cwd}" is not a directory.`)
  }
}

/**
 * Validate a cwd without blocking the daemon's shared event loop.
 *
 * `fs.stat` takes no AbortSignal and a dead SMB/NFS mount can hang it for
 * minutes, so an aborted caller abandons the shared probe rather than
 * interrupting it: the probe stays shared for whoever is still waiting, and the
 * caller stops holding a create in flight.
 */
export function validateWorkingDirectoryAsync(
  cwd: string,
  options: { signal?: AbortSignal } = {}
): Promise<void> {
  const key = cwd
  let validation = pendingWorkingDirectoryValidations.get(key)
  if (!validation) {
    validation = probeWorkingDirectory(cwd)
    pendingWorkingDirectoryValidations.set(key, validation)
    const started = validation
    // Why: dropped only on settle. `fs.stat` is uninterruptible, so retiring a
    // still-running probe on a timer frees no libuv thread — it only lets the
    // next caller pin a second one. Callers escape through `signal` instead, so
    // sharing one hung probe no longer strands them.
    const forget = (): void => {
      if (pendingWorkingDirectoryValidations.get(key) === started) {
        pendingWorkingDirectoryValidations.delete(key)
      }
    }
    void validation.then(forget, forget)
  }
  const signal = options.signal
  if (!signal) {
    return validation
  }
  return waitForWorkingDirectoryValidation(validation, cwd, signal)
}

async function probeWorkingDirectory(cwd: string): Promise<void> {
  let stats: Awaited<ReturnType<typeof stat>>
  try {
    stats = await stat(cwd)
  } catch {
    // One stat avoids paying an unreachable filesystem timeout twice.
    throwMissingWorkingDirectory(cwd)
  }
  if (!stats.isDirectory()) {
    throw new Error(`Working directory "${cwd}" is not a directory.`)
  }
}

type WorkingDirectoryWaiterHolder = {
  waiter: {
    signal: AbortSignal
    onAbort: () => void
    resolve: () => void
    reject: (error: unknown) => void
  } | null
}

function takeWorkingDirectoryWaiter(
  holder: WorkingDirectoryWaiterHolder
): WorkingDirectoryWaiterHolder['waiter'] {
  const waiter = holder.waiter
  holder.waiter = null
  waiter?.signal.removeEventListener('abort', waiter.onAbort)
  return waiter
}

// Keep reaction order while an abandoned caller's signal and resolver become collectible.
function observeWorkingDirectoryValidation(
  promise: Promise<void>,
  holder: WorkingDirectoryWaiterHolder
): void {
  void promise.then(
    () => takeWorkingDirectoryWaiter(holder)?.resolve(),
    (error: unknown) => takeWorkingDirectoryWaiter(holder)?.reject(error)
  )
}

function waitForWorkingDirectoryValidation(
  shared: Promise<void>,
  cwd: string,
  signal: AbortSignal
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const holder: WorkingDirectoryWaiterHolder = { waiter: null }
    const onAbort = (): void => {
      takeWorkingDirectoryWaiter(holder)?.reject(new WorkingDirectoryValidationAbortedError(cwd))
    }
    holder.waiter = { signal, onAbort, resolve, reject }
    if (signal.aborted) {
      onAbort()
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
    observeWorkingDirectoryValidation(shared, holder)
  })
}
