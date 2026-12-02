export type BeforeWorktreeRemovalArgs = { worktreeId: string; hostId: string; path: string }

export type BeforeWorktreeRemovalHook = (args: BeforeWorktreeRemovalArgs) => Promise<void>

export const BEFORE_WORKTREE_REMOVAL_TIMEOUT_MS = 3_000

let installedHook: BeforeWorktreeRemovalHook = () => Promise.resolve()

/** Installs the one observer that sees a worktree while it still exists; the default does nothing. */
export function setBeforeWorktreeRemovalHook(hook: BeforeWorktreeRemovalHook | null): void {
  installedHook = hook ?? (() => Promise.resolve())
}

/**
 * Runs the installed hook before a worktree is deleted. A slow or failing hook never delays or
 * blocks the removal: it is abandoned after `timeoutMs` and its error is only logged.
 */
export async function runBeforeWorktreeRemovalHook(
  args: BeforeWorktreeRemovalArgs,
  timeoutMs: number = BEFORE_WORKTREE_REMOVAL_TIMEOUT_MS
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs)
  })
  try {
    await Promise.race([Promise.resolve().then(() => installedHook(args)), timedOut])
  } catch (error) {
    console.warn('[worktree-removal] before-removal hook failed', args.worktreeId, error)
  } finally {
    clearTimeout(timer)
  }
}
