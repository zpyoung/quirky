import { useMemo } from 'react'
import { GitBranch } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import type { WorkstreamMemberSession } from '@/fork-workstreams/workstream-selectors'
import { useWorkspaceReferenceDetails } from '@/components/sidebar/use-workspace-reference-details'
import {
  WorkspaceReviewChecksIndicator,
  workspaceReviewChecksLabel
} from '@/components/sidebar/WorkspaceReviewChecksIndicator'
import type { Workstream } from '../../../../../shared/fork-workstreams/workstream-types'
import type { Repo } from '../../../../../shared/repo-types'
import { getWorkspaceAttachments } from '../../../../../shared/workspace-attachments'
import { summarizeWorkspaceReviewChecks } from '../../../../../shared/workspace-review-checks'
import { parseWorkspaceKey } from '../../../../../shared/workspace-scope'
import type { Worktree } from '../../../../../shared/worktree/types'
import { buildWorkstreamMemberRows } from '../workstream-sidebar-rows'

export type DeliveryRowModel = {
  key: string
  repoName: string
  branch: string | null
  worktree: Worktree | null
  repo: Repo | undefined
  reviewCount: number
}

/** One row per member workspace with its repo, branch and the reviews attached to its worktree. */
export function useWorkstreamDeliveryRows(
  workstream: Workstream,
  sessions: readonly WorkstreamMemberSession[]
): DeliveryRowModel[] {
  const repos = useAppStore((s) => s.repos)
  const worktreesByRepo = useAppStore((s) => s.worktreesByRepo)
  const folderWorkspaces = useAppStore((s) => s.folderWorkspaces)
  return useMemo(() => {
    const repoById = new Map<string, Repo>(repos.map((repo) => [repo.id, repo]))
    const worktreeById = new Map<string, Worktree>()
    for (const worktrees of Object.values(worktreesByRepo)) {
      for (const worktree of worktrees) {
        worktreeById.set(worktree.id, worktree)
      }
    }
    const memberRows = buildWorkstreamMemberRows({
      workstream,
      sessions,
      repoById,
      worktreeById,
      folderWorkspaces
    })
    return memberRows.map((row): DeliveryRowModel => {
      const member = workstream.members.find(
        (candidate) =>
          candidate.workspaceKey === row.workspaceKey && candidate.hostId === row.hostId
      )
      const scope = parseWorkspaceKey(row.workspaceKey)
      const worktree =
        scope?.type === 'worktree' ? (worktreeById.get(scope.worktreeId) ?? null) : null
      return {
        key: row.key,
        repoName: row.repoName,
        branch: member?.branch ?? null,
        worktree,
        repo: worktree ? repoById.get(worktree.repoId) : undefined,
        reviewCount: worktree
          ? summarizeWorkspaceReviewChecks(getWorkspaceAttachments(worktree), {}).total
          : 0
      }
    })
  }, [workstream, sessions, repos, worktreesByRepo, folderWorkspaces])
}

function ReviewChecksStatus({
  worktree,
  repo
}: {
  worktree: Worktree
  repo: Repo | undefined
}): React.JSX.Element {
  const details = useWorkspaceReferenceDetails(worktree, repo, null, false)
  const summary = summarizeWorkspaceReviewChecks(getWorkspaceAttachments(worktree), details)
  if (summary.total === 0) {
    return (
      <span className="shrink-0 text-xs text-muted-foreground">
        {translate('components.fork-workstreams.dashboard.deliveryNoPr', 'no PR yet')}
      </span>
    )
  }
  return (
    <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
      <WorkspaceReviewChecksIndicator summary={summary} className="size-3.5" />
      {workspaceReviewChecksLabel(summary)}
    </span>
  )
}

/** Branch, pull request and check state for each repo the workstream touches. */
export function DeliveryCard({ rows }: { rows: readonly DeliveryRowModel[] }): React.JSX.Element {
  return (
    <Card data-testid="delivery-card">
      <CardHeader>
        <CardTitle>
          {translate('components.fork-workstreams.dashboard.deliveryTitle', 'Delivery')}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {translate(
              'components.fork-workstreams.dashboard.deliveryEmpty',
              'No repositories yet.'
            )}
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {rows.map((row) => (
              <li
                key={row.key}
                data-testid="delivery-row"
                className="flex items-center gap-2 py-1.5 text-sm"
              >
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-medium">{row.repoName}</span>
                  {row.branch ? (
                    <span className="text-muted-foreground">
                      {' · '}
                      <GitBranch className="inline size-3" aria-hidden="true" /> {row.branch}
                    </span>
                  ) : null}
                </span>
                {row.worktree ? (
                  <ReviewChecksStatus worktree={row.worktree} repo={row.repo} />
                ) : (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {translate('components.fork-workstreams.dashboard.deliveryNoPr', 'no PR yet')}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
