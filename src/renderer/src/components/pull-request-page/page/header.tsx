import React from 'react'
import {
  ArrowLeft,
  ChevronLeft,
  FolderKanban,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { WorkspaceStartButton } from '@/components/workspace-start-button'
import { GitHubLinkButtons } from '@/components/github/work-item-detail/link-buttons'
import { GitHubUserAvatar } from '@/components/github/github-user-avatar'
import { parseOwnerRepoFromItemUrl } from '@/components/github/github-work-item-identity'
import { formatRelativeTime, getStateLabel } from '@/components/github/work-item-state-presentation'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import type { GitHubWorkItem } from '../../../../../shared/github/work-item-types'
import { getSolidStateTone } from '../presentation/state-badge'

const STATE_ICONS = {
  open: GitPullRequest,
  draft: GitPullRequestDraft,
  closed: GitPullRequestClosed,
  merged: GitMerge
} satisfies Record<GitHubWorkItem['state'], typeof GitPullRequest>

export function PullRequestPageHeader({
  workItem,
  displayWorkItem,
  backLabel,
  onClose,
  attachedWorkspaceLabel,
  localState,
  onOpenOrStartWorkspace,
  onStartWorkspace,
  statusActions
}: {
  workItem: GitHubWorkItem
  displayWorkItem: GitHubWorkItem | null
  backLabel: string
  onClose: () => void
  attachedWorkspaceLabel: string | null
  localState: GitHubWorkItem['state']
  onOpenOrStartWorkspace: () => void
  onStartWorkspace: () => void
  statusActions?: React.ReactNode
}): React.JSX.Element {
  const ownerRepo = parseOwnerRepoFromItemUrl(workItem.url)
  const headBranch = workItem.branchName
  const baseBranch = workItem.baseRefName
  const Icon = STATE_ICONS[localState]
  const stateBadgeItem = { ...workItem, state: localState }
  const stateBadgeTone = getSolidStateTone(stateBadgeItem)
  const stateBadgeLabel = getStateLabel(stateBadgeItem)

  return (
    <>
      <header className="flex min-w-0 shrink-0 items-center gap-2 border-b border-border px-4 py-1.5">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onClose}
          className="shrink-0 text-muted-foreground hover:text-foreground"
          aria-label={backLabel}
          title={backLabel}
        >
          <ChevronLeft className="size-4" />
        </Button>
        {ownerRepo ? (
          <span
            className="max-w-44 min-w-0 truncate text-xs"
            title={`${ownerRepo.owner}/${ownerRepo.repo}`}
          >
            <span className="text-muted-foreground">{ownerRepo.owner}</span>
            <span className="mx-1 text-muted-foreground/40">/</span>
            <span className="font-medium text-foreground">{ownerRepo.repo}</span>
          </span>
        ) : null}
        <span className="shrink-0 font-mono text-xs text-muted-foreground">#{workItem.number}</span>
        <h1
          className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground"
          title={displayWorkItem?.title ?? workItem.title}
        >
          {displayWorkItem?.title ?? workItem.title}
        </h1>
        <div className="flex shrink-0 items-center gap-1">
          <GitHubLinkButtons key={workItem.id} item={workItem} />
          <WorkspaceStartButton
            attached={attachedWorkspaceLabel !== null}
            labels={{
              open: translate('auto.components.PullRequestPage.c9e7094a7b', 'Resume workspace'),
              openAria: translate(
                'auto.components.PullRequestPage.a459866967',
                'Resume workspace attached to PR'
              ),
              start: translate('auto.components.PullRequestPage.71a3c0f9d2', 'Start workspace'),
              startAria: translate(
                'auto.components.PullRequestPage.25690a3855',
                'Start workspace from PR'
              ),
              startNew: translate(
                'auto.components.PullRequestPage.1a2570e18e',
                'Start new workspace'
              ),
              more: translate(
                'auto.components.PullRequestPage.57c13a5aa4',
                'More PR workspace actions'
              )
            }}
            external={{
              label: translate('auto.components.PullRequestPage.8ecda455a0', 'Open on GitHub'),
              url: workItem.url,
              always: true
            }}
            onOpenOrStart={onOpenOrStartWorkspace}
            onStartNew={onStartWorkspace}
          />
        </div>
      </header>
      <div className="flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-border px-4 py-1.5 text-xs text-muted-foreground">
        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium',
            stateBadgeTone
          )}
        >
          <Icon className="size-3.5" />
          {stateBadgeLabel}
        </span>
        <span className="flex min-w-0 items-center gap-1.5">
          {workItem.author ? (
            <GitHubUserAvatar
              login={workItem.author}
              avatarUrl={displayWorkItem?.authorAvatarUrl ?? workItem.authorAvatarUrl}
              className="size-5"
            />
          ) : null}
          <span className="font-semibold text-foreground">
            {workItem.author ?? translate('auto.components.PullRequestPage.77d9388fb0', 'unknown')}
          </span>
        </span>
        {/* Why: base ← head scans faster than prose and matches how reviewers think about merge direction. */}
        <span className="flex flex-wrap items-center gap-1.5">
          {baseBranch ? (
            <span className="rounded-md border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-xs text-foreground">
              {baseBranch}
            </span>
          ) : (
            <span className="italic">
              {translate('auto.components.PullRequestPage.c44b70352b', 'base branch')}
            </span>
          )}
          <ArrowLeft className="size-3.5 shrink-0 text-muted-foreground/70" />
          {headBranch ? (
            <span className="rounded-md border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-xs text-foreground">
              {headBranch}
            </span>
          ) : (
            <span className="italic">
              {translate('auto.components.PullRequestPage.00b7b82329', 'head branch')}
            </span>
          )}
        </span>
        <span className="text-muted-foreground/40">·</span>
        <span className="text-muted-foreground/80">
          {translate('auto.components.PullRequestPage.dd5d9a4f17', 'updated {{value0}}', {
            value0: formatRelativeTime(workItem.updatedAt)
          })}
        </span>
        {attachedWorkspaceLabel ? (
          <>
            <span className="text-muted-foreground/40">·</span>
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <FolderKanban className="size-3.5 shrink-0" />
              <span className="truncate">{attachedWorkspaceLabel}</span>
            </span>
          </>
        ) : null}
        {statusActions}
      </div>
    </>
  )
}
