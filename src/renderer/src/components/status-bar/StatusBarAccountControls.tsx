import React, { useMemo } from 'react'
import { DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useAppStore } from '../../store'
import { summarizeCodexRestartStatus } from './codex-restart-status-summary'
import { translate } from '@/i18n/i18n'

export function CodexRestartStatusPrompt(): React.JSX.Element | null {
  const tabsByWorktree = useAppStore((s) => s.tabsByWorktree)
  const ptyIdsByTabId = useAppStore((s) => s.ptyIdsByTabId)
  const codexRestartNoticeByPtyId = useAppStore((s) => s.codexRestartNoticeByPtyId)
  const queuePaneAccountRestarts = useAppStore((s) => s.queuePaneAccountRestarts)

  const staleCodexStatus = useMemo(
    () =>
      summarizeCodexRestartStatus({
        tabsByWorktree,
        ptyIdsByTabId,
        codexRestartNoticeByPtyId
      }),
    [codexRestartNoticeByPtyId, ptyIdsByTabId, tabsByWorktree]
  )

  if (staleCodexStatus.staleTabCount === 0) {
    return null
  }

  return (
    <>
      <DropdownMenuSeparator />
      <div className="px-2 py-2">
        <div className="text-[11px] text-muted-foreground">
          {/* Why: notices are per-PTY-session but restart is per-pane; show both counts so split panes don't look wrong. */}
          {staleCodexStatus.staleSessionCount === 1
            ? translate(
                'auto.components.status.bar.StatusBar.605901a495',
                '1 Codex session is still on the old account'
              )
            : translate(
                'auto.components.status.bar.StatusBar.1446d0d8a0',
                '{{value0}} Codex sessions are still on the old account.',
                { value0: staleCodexStatus.staleSessionCount }
              )}
          {staleCodexStatus.staleWorktreeCount > 1 ? (
            <span className="mt-0.5 block">
              {translate(
                'auto.components.status.bar.StatusBar.59c6e7b4e0',
                'Visible sessions restart now. Others restart when their worktree becomes active.'
              )}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          onClick={() => queuePaneAccountRestarts(staleCodexStatus.stalePtyIds, 'codex')}
          className="mt-2 inline-flex w-full items-center justify-center rounded-md border border-border/70 px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent/60"
        >
          {staleCodexStatus.staleSessionCount === 1
            ? translate('auto.components.status.bar.StatusBar.6cd6650b4c', 'Restart Session')
            : translate(
                'auto.components.status.bar.StatusBar.cd9d7b40ff',
                'Restart {{value0}} Sessions',
                { value0: staleCodexStatus.staleSessionCount }
              )}
        </button>
      </div>
    </>
  )
}

// Exported so its account-switch/reset logic is preserved for row drill-in even
