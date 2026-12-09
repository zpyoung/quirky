// Why: a slept workspace keeps its panes mounted with only dead PTYs behind them.
// Any pane connect that runs while the marker is set waits here, and the clear
// that marks the workspace awake resumes every waiting connect.
const sleepingWorktreeIds = new Set<string>()
const teardownCountByWorktreeId = new Map<string, number>()
const wakeRequestedDuringTeardown = new Set<string>()
const wakeListenersByWorktreeId = new Map<string, Set<() => void>>()

export function markWorktreeSleepIntent(worktreeId: string): void {
  sleepingWorktreeIds.add(worktreeId)
  wakeRequestedDuringTeardown.delete(worktreeId)
}

/**
 * Why: a spawn that resolves while the sleep teardown is still awaiting its host
 * would bind a PTY and clear the marker, waking every waiting pane mid-sleep.
 * Binds during the teardown window are not wakes.
 */
export async function withWorktreeSleepTeardown<T>(
  worktreeId: string,
  teardown: () => Promise<T>
): Promise<T> {
  teardownCountByWorktreeId.set(worktreeId, (teardownCountByWorktreeId.get(worktreeId) ?? 0) + 1)
  try {
    return await teardown()
  } finally {
    const remaining = (teardownCountByWorktreeId.get(worktreeId) ?? 1) - 1
    if (remaining > 0) {
      teardownCountByWorktreeId.set(worktreeId, remaining)
    } else {
      teardownCountByWorktreeId.delete(worktreeId)
      if (wakeRequestedDuringTeardown.delete(worktreeId)) {
        clearWorktreeSleepIntent(worktreeId)
      }
    }
  }
}

export function requestWorktreeWake(worktreeId: string | null): void {
  if (worktreeId && teardownCountByWorktreeId.has(worktreeId)) {
    wakeRequestedDuringTeardown.add(worktreeId)
    return
  }
  clearWorktreeSleepIntent(worktreeId)
}

export function clearWorktreeSleepIntent(worktreeId: string | null): void {
  if (!worktreeId || teardownCountByWorktreeId.has(worktreeId)) {
    return
  }
  if (!sleepingWorktreeIds.delete(worktreeId)) {
    return
  }
  const listeners = wakeListenersByWorktreeId.get(worktreeId)
  wakeListenersByWorktreeId.delete(worktreeId)
  for (const listener of listeners ?? []) {
    try {
      listener()
    } catch (error) {
      // Why: one pane's connect failure must not strand its siblings or throw out of a store action.
      console.error('[sleep-intent] wake listener failed', { worktreeId, error })
    }
  }
}

// Why: a purged worktree must not wake its panes; they are being unmounted.
export function forgetWorktreeSleepIntent(worktreeId: string): void {
  sleepingWorktreeIds.delete(worktreeId)
  teardownCountByWorktreeId.delete(worktreeId)
  wakeRequestedDuringTeardown.delete(worktreeId)
  wakeListenersByWorktreeId.delete(worktreeId)
}

export function hasWorktreeSleepIntent(worktreeId: string | null): boolean {
  return worktreeId !== null && sleepingWorktreeIds.has(worktreeId)
}

export function onWorktreeSleepIntentCleared(worktreeId: string, listener: () => void): () => void {
  const listeners = wakeListenersByWorktreeId.get(worktreeId) ?? new Set<() => void>()
  listeners.add(listener)
  wakeListenersByWorktreeId.set(worktreeId, listeners)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && wakeListenersByWorktreeId.get(worktreeId) === listeners) {
      wakeListenersByWorktreeId.delete(worktreeId)
    }
  }
}
