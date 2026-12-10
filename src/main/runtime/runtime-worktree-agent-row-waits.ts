import type {
  RuntimeTerminalInteractiveWait,
  RuntimeWorktreePsSummary
} from '../../shared/runtime-types'
import type { RuntimeWorktreeAgentSource } from './runtime-worktree-agent-source'

export async function attachRuntimeWorktreeAgentRowWaits<
  TPage extends { worktrees: readonly RuntimeWorktreePsSummary[] }
>(
  page: TPage,
  rowSources: ReadonlyMap<string, RuntimeWorktreeAgentSource>,
  connectedPaneKeys: ReadonlySet<string>,
  terminals: {
    getTerminalInteractiveWait(
      handle: string
    ): Promise<RuntimeTerminalInteractiveWait | null | undefined>
    getTerminalHandleForPaneKey(paneKey: string): string | null
  }
): Promise<TPage> {
  await Promise.all(
    page.worktrees.flatMap((summary) =>
      summary.agents.map(async (row) => {
        const source = rowSources.get(row.paneKey)
        const handle =
          (source?.ptyId !== undefined ? source.terminalHandle : undefined) ??
          (source?.hasLivePty && connectedPaneKeys.has(row.paneKey)
            ? terminals.getTerminalHandleForPaneKey(row.paneKey)
            : null)
        if (!handle) {
          return
        }
        const agentWait = await terminals.getTerminalInteractiveWait(handle)
        if (agentWait !== undefined) {
          row.agentWait = agentWait
        }
      })
    )
  )
  return page
}
