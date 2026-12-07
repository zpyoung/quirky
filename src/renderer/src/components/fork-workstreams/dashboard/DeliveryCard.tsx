import { useMemo } from 'react'
import { GitBranch } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import type { WorkstreamMemberSession } from '@/fork-workstreams/workstream-selectors'
import { useWorkspaceReferenceDetails } from '@/components/sidebar/use-workspace-reference-details'
import type { WorktreeCardPrDisplay } from '@/components/sidebar/worktree-card-pr-display'
import {
  WorkspaceReviewChecksIndicator,
  workspaceReviewChecksLabel
} from '@/components/sidebar/WorkspaceReviewChecksIndicator'
import type { Workstream } from '../../../../../shared/fork-workstreams/workstream-types'
import type { Repo } from '../../../../../shared/repo-types'
import { selectWorkstreamHomeHostId } from '@/fork-workstreams/workstream-selectors'
import { parseWorkspaceKey } from '../../../../../shared/workspace-scope'
import type { Worktree } from '../../../../../shared/worktree/types'
import { buildWorkstreamMemberRows } from '../workstream-sidebar-rows'
import {
  resolveMemberCheckout,
  summarizeDeliveryReviews,
  useMemberBranchReviews
} from './use-member-branch-review'

export type DeliveryRowModel = {
  key: string
  repoName: string
  branch: string | null
  worktree: Worktree | null
  repo: Repo | undefined
  branchReview: WorktreeCardPrDisplay | null
  reviewCount: number
}

/** One row per member workspace with its repo, branch and the reviews attached to or open on its branch. */
export function useWorkstreamDeliveryRows(
  workstream: Workstream,
  sessions: readonly WorkstreamMemberSession[]
): DeliveryRowModel[] {
  const repos = useAppStore((s) => s.repos)
  const worktreesByRepo = useAppStore((s) => s.worktreesByRepo)
  const folderWorkspaces = useAppStore((s) => s.folderWorkspaces)
  const ownerEnvironmentById = useAppStore((s) => s.workstreamOwnerEnvironmentById)
  const baseRows = useMemo(() => {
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
    return memberRows.map((row): Omit<DeliveryRowModel, 'branchReview' | 'reviewCount'> => {
      const member = workstream.members.find(
        (candidate) =>
          candidate.workspaceKey === row.workspaceKey && candidate.hostId === row.hostId
      )
      const scope = parseWorkspaceKey(row.workspaceKey)
      const { worktree, repo } =
        scope?.type === 'worktree'
          ? resolveMemberCheckout({
              worktreeId: scope.worktreeId,
              memberHostId: row.hostId,
              ownerHostId: ownerEnvironmentById?.[workstream.id]
                ? selectWorkstreamHomeHostId(
                    { workstreamOwnerEnvironmentById: ownerEnvironmentById },
                    workstream
                  )
                : null,
              worktreesByRepo,
              repos
            })
          : { worktree: null, repo: undefined }
      return {
        key: row.key,
        repoName: repo?.displayName ?? row.repoName,
        branch: member?.branch ?? null,
        worktree,
        repo
      }
    })
  }, [workstream, sessions, repos, worktreesByRepo, folderWorkspaces, ownerEnvironmentById])
  const branchReviews = useMemberBranchReviews(baseRows)
  return useMemo(
    () =>
      baseRows.map((row, index): DeliveryRowModel => ({
        ...row,
        branchReview: branchReviews[index] ?? null,
        reviewCount: row.worktree
          ? summarizeDeliveryReviews(row.worktree, branchReviews[index] ?? null, {}).total
          : 0
      })),
    [baseRows, branchReviews]
  )
}

function ReviewChecksStatus({
  worktree,
  repo,
  branchReview
}: {
  worktree: Worktree
  repo: Repo | undefined
  branchReview: WorktreeCardPrDisplay | null
}): React.JSX.Element {
  const details = useWorkspaceReferenceDetails(worktree, repo, branchReview, true)
  const summary = summarizeDeliveryReviews(worktree, branchReview, details)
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
      {branchReview ? (
        <span>
          {branchReview.provider === 'gitlab' ? '!' : '#'}
          {branchReview.number}
        </span>
      ) : null}
      {branchReview?.state === 'draft' ? (
        <Badge variant="outline">
          {translate('components.fork-workstreams.dashboard.deliveryReviewDraft', 'Draft')}
        </Badge>
      ) : null}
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
                  <ReviewChecksStatus
                    worktree={row.worktree}
                    repo={row.repo}
                    branchReview={row.branchReview}
                  />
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
