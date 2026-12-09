import { useEffect, useMemo, useState } from 'react'
import { useAppStore } from '@/store'
import { getWorktreeExecutionHostId } from '../../../../shared/execution-host'
import type { Repo } from '../../../../shared/repo-types'
import type { WorktreeAtRiskLocalFiles } from '../../../../shared/worktree-at-risk-local-files'
import { WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT } from '../../../../shared/workspace-cleanup'
import { getWorkspaceCleanupCandidateHostId } from '../../../../shared/workspace-cleanup-host-identity'
import {
  composeWorktreeHostIdentity,
  getWorktreeHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../shared/worktree/types'
import { isFolderWorkspaceDelete } from './delete-worktree-dialog-copy'

const EMPTY = new Map<string, WorktreeAtRiskLocalFiles>()

export function useDeleteWorktreeLocalFiles(
  open: boolean,
  targets: readonly Worktree[],
  repos: ReadonlyMap<string, Repo>
): ReadonlyMap<string, WorktreeAtRiskLocalFiles> {
  const scan = useAppStore((state) => state.scanWorkspaceCleanup)
  const input = useMemo(() => {
    const identityByHost = new Map<string, string>()
    const ids = new Set<string>()
    if (open) {
      for (const target of targets) {
        if (target.isMainWorktree || isFolderWorkspaceDelete(repos, target)) {
          continue
        }
        ids.add(target.id)
        const host = getWorktreeExecutionHostId(target, repos.get(target.repoId))
        identityByHost.set(
          composeWorktreeHostIdentity(host, target.id),
          getWorktreeHostIdentity(target)
        )
      }
    }
    return { ids: [...ids], identityByHost }
  }, [open, targets, repos])
  const [result, setResult] = useState<{
    input: typeof input
    files: ReadonlyMap<string, WorktreeAtRiskLocalFiles>
  }>()
  useEffect(() => {
    if (!input.ids.length) {
      return
    }
    let active = true
    void (async () => {
      const files = new Map<string, WorktreeAtRiskLocalFiles>()
      for (
        let from = 0;
        active && from < input.ids.length;
        from += WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT
      ) {
        const evidence = await scan({
          worktreeIds: input.ids.slice(from, from + WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT)
        })
        for (const row of evidence.candidates) {
          const key = input.identityByHost.get(
            composeWorktreeHostIdentity(getWorkspaceCleanupCandidateHostId(row), row.worktreeId)
          )
          if (key && row.git.atRiskLocalFiles) {
            files.set(key, row.git.atRiskLocalFiles)
          }
        }
      }
      if (active) {
        setResult({ input, files })
      }
    })().catch((error: unknown) => console.warn('Could not read local-only workspace files', error))
    return () => {
      active = false
    }
  }, [input, scan])
  return result?.input === input ? result.files : EMPTY
}
