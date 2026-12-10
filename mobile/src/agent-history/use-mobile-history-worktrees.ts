import { useEffect, useState } from 'react'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import { worktreeCatalogRead } from '../worktree/worktree-catalog-operations'
import type { Worktree } from '../worktree/workspace-list-types'

/** Seeds History's scope and workspace labels without delaying a scan if the catalog fails. */
export function useMobileHistoryWorktrees(client: RpcClient | null, connState: ConnectionState) {
  const [worktrees, setWorktrees] = useState<Worktree[]>([])
  const [worktreesLoaded, setWorktreesLoaded] = useState(false)
  useEffect(() => {
    if (!client || connState !== 'connected') {
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const reply = await worktreeCatalogRead.request(client, { limit: 10000 })
        if (!cancelled) {
          const catalog = worktreeCatalogRead.interpret(reply)
          if (catalog.accepted) {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog keeps rows opaque; History reads the workspace identity and path from them.
            setWorktrees((catalog.value.worktrees ?? []) as Worktree[])
          }
        }
      } catch {
        // Catalog failure permits an unscoped History read.
      } finally {
        if (!cancelled) {
          setWorktreesLoaded(true)
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [client, connState])
  return { worktrees, worktreesLoaded }
}
