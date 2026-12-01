import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { getRepoExecutionHostId, parseExecutionHostId } from '../../../../shared/execution-host'
import type { IssuesPageData } from '@/store/slices/ui/ui-slice-contract-issues-page'

/** The active worktree's project (or folder workspace) as an Issues target; null with no active worktree. */
export function useIssuesDefaultTarget(): IssuesPageData | null {
  const activeWorktreeId = useAppStore((s) => s.activeWorktreeId)
  const repo = useAppStore((s) => {
    const repoId = s.activeWorktreeId
      ? (s.getKnownWorktreeById(s.activeWorktreeId)?.repoId ?? null)
      : null
    return repoId ? s.repos.find((candidate) => candidate.id === repoId) : undefined
  })
  const hostId = repo ? getRepoExecutionHostId(repo) : null
  const displayName = repo?.displayName
  return useMemo(() => {
    if (!activeWorktreeId) {
      return null
    }
    const host = hostId ? parseExecutionHostId(hostId) : null
    return {
      target: { workspace: activeWorktreeId },
      ...(host?.kind === 'runtime' ? { environmentId: host.environmentId } : {}),
      ...(displayName ? { title: displayName } : {})
    }
  }, [activeWorktreeId, hostId, displayName])
}
