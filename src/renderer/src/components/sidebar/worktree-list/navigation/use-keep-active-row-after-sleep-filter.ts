import { useEffect, type RefObject } from 'react'
import { useAppStore } from '@/store'

export function useKeepActiveRowAfterSleepFilter(
  scrollRef: RefObject<HTMLDivElement | null>
): void {
  useEffect(
    () =>
      useAppStore.subscribe((state, previous) => {
        if (!state.showSleepingWorkspaces || previous.showSleepingWorkspaces) {
          return
        }
        const list = scrollRef.current
        if (!list || list.clientHeight === 0) {
          return
        }
        const bounds = list.getBoundingClientRect()
        const outer = list.closest('[data-sidebar-content-viewport]')?.getBoundingClientRect()
        const top = Math.max(bounds.top, outer?.top ?? bounds.top)
        const bottom = Math.min(bounds.bottom, outer?.bottom ?? bounds.bottom)
        const rows = list.querySelectorAll<HTMLElement>(
          '[role="option"][aria-current="page"][data-worktree-row-key]'
        )
        for (const row of rows) {
          const rect = row.getBoundingClientRect()
          const key = row.dataset.worktreeRowKey
          if (key && Math.min(rect.bottom, bottom) > Math.max(rect.top, top)) {
            state.revealSidebarRow(key, { behavior: 'auto', highlight: false })
            break
          }
        }
      }),
    [scrollRef]
  )
}
