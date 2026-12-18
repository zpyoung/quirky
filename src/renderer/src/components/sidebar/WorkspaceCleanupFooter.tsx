import React, { useEffect } from 'react'
import { Trash2 } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { countDeletableCleanupCandidates } from '../workspace-cleanup/workspace-cleanup-deletable-count'

const BACKGROUND_SCAN_DELAY_MS = 30_000
const backgroundScanState = new Map<'scheduled', boolean>()

/** One idle scan per session, so the footer has something to count before the dialog is ever opened. */
function useCleanupScanForFooter(): void {
  const hydrate = useAppStore((state) => state.hydrateWorkspaceCleanupFromCache)
  const scan = useAppStore((state) => state.scanWorkspaceCleanup)
  useEffect(() => {
    if (backgroundScanState.get('scheduled')) {
      return
    }
    backgroundScanState.set('scheduled', true)
    let timer: number | undefined
    void hydrate()
      .catch(() => false)
      .then((hydrated) => {
        if (hydrated) {
          return
        }
        timer = window.setTimeout(() => {
          const { workspaceCleanupScan, workspaceCleanupLoading } = useAppStore.getState()
          if (workspaceCleanupScan === null && !workspaceCleanupLoading) {
            void scan().catch(() => undefined)
          }
        }, BACKGROUND_SCAN_DELAY_MS)
      })
    return () => {
      window.clearTimeout(timer)
      backgroundScanState.set('scheduled', false)
    }
  }, [hydrate, scan])
}

/** "N worktrees can be deleted · Review", above the toolbar; absent when nothing qualifies. */
export function WorkspaceCleanupFooter(): React.JSX.Element | null {
  useCleanupScanForFooter()
  const count = useAppStore((state) =>
    countDeletableCleanupCandidates(state.workspaceCleanupScan?.candidates)
  )
  const openModal = useAppStore((state) => state.openModal)
  if (count === 0) {
    return null
  }
  return (
    <button
      type="button"
      data-cleanup-footer=""
      onClick={() => openModal('workspace-cleanup')}
      className="flex w-full items-center gap-1.5 border-t border-worktree-sidebar-border px-3 py-1.5 text-left text-[11px] text-muted-foreground hover:bg-worktree-sidebar-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring"
    >
      <Trash2 className="size-3 shrink-0" aria-hidden />
      <span className="min-w-0 truncate">
        {count === 1
          ? translate(
              'auto.components.sidebar.WorkspaceCleanupFooter.canDelete_one',
              '{{count}} worktree can be deleted',
              { count }
            )
          : translate(
              'auto.components.sidebar.WorkspaceCleanupFooter.canDelete_other',
              '{{count}} worktrees can be deleted',
              { count }
            )}
      </span>
      <span aria-hidden>·</span>
      <span className="shrink-0 font-medium text-foreground underline-offset-2 hover:underline">
        {translate('auto.components.sidebar.WorkspaceCleanupFooter.review', 'Review')}
      </span>
    </button>
  )
}
