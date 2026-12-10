import { useCallback, useSyncExternalStore } from 'react'

function createPromptPresence() {
  const counts = new Map<string, number>()
  const listeners = new Map<string, Set<() => void>>()

  return {
    has: (id: string): boolean => counts.has(id),
    adjust: (id: string, delta: -1 | 1): void => {
      const before = counts.get(id) ?? 0
      const after = before + delta
      if (after === 0) {
        counts.delete(id)
      } else {
        counts.set(id, after)
      }
      if (before === 0 || after === 0) {
        listeners.get(id)?.forEach((listener) => listener())
      }
    },
    subscribe: (id: string, listener: () => void): (() => void) => {
      let bucket = listeners.get(id)
      if (!bucket) {
        bucket = new Set()
        listeners.set(id, bucket)
      }
      const subscriptions = bucket
      subscriptions.add(listener)
      return () => {
        subscriptions.delete(listener)
        if (subscriptions.size === 0) {
          listeners.delete(id)
        }
      }
    }
  }
}

const heldPages = createPromptPresence()
const heldWorktrees = createPromptPresence()
const noHeldPrompt = (): boolean => false

/** Undefined means not held; null means held before a workspace owns the page. */
export function updateHeldBrowserPagePrompt(
  pageId: string,
  previousWorktreeId: string | null | undefined,
  worktreeId: string | null | undefined
): void {
  if (previousWorktreeId === worktreeId) {
    return
  }
  if (previousWorktreeId === undefined) {
    heldPages.adjust(pageId, 1)
  } else if (worktreeId === undefined) {
    heldPages.adjust(pageId, -1)
  }
  if (previousWorktreeId) {
    heldWorktrees.adjust(previousWorktreeId, -1)
  }
  if (worktreeId) {
    heldWorktrees.adjust(worktreeId, 1)
  }
}

export function useBrowserPagesHaveHeldPrompt(pageIds: readonly string[]): boolean {
  const subscribe = useCallback(
    (listener: () => void) => {
      const unsubscribes = pageIds.map((id) => heldPages.subscribe(id, listener))
      return () => {
        for (const unsubscribe of unsubscribes) {
          unsubscribe()
        }
      }
    },
    [pageIds]
  )
  return useSyncExternalStore(subscribe, () => pageIds.some(heldPages.has), noHeldPrompt)
}

export function useWorktreeHasHeldBrowserPrompt(worktreeId: string): boolean {
  const subscribe = useCallback(
    (listener: () => void) => heldWorktrees.subscribe(worktreeId, listener),
    [worktreeId]
  )
  return useSyncExternalStore(subscribe, () => heldWorktrees.has(worktreeId), noHeldPrompt)
}
