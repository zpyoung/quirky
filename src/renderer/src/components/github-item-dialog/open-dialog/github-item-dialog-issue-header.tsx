import React from 'react'
import { ChevronLeft, CircleDashed, CircleDot, FolderKanban } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { WorkspaceStartButton } from '@/components/workspace-start-button'
import { GitHubLinkButtons } from '@/components/github/work-item-detail/link-buttons'
import { cn } from '@/lib/utils'
import { parseOwnerRepoFromItemUrl } from '@/components/github/github-work-item-identity'
import { formatRelativeTime } from '@/components/github/work-item-state-presentation'
import { translate } from '@/i18n/i18n'
import type { GitHubWorkItem } from '../../../../../shared/github/work-item-types'
import { WorkItemIssueSourceIndicator } from './work-item-issue-source-indicator'

export function GitHubItemDialogIssueHeader({
  workItem,
  backLabel,
  onClose,
  onOpenOrStartWorkspace,
  onStartWorkspace,
  localState,
  effectiveRepoId,
  repoPath,
  attachedWorkspaceLabel
}: {
  workItem: GitHubWorkItem
  backLabel: string
  onClose: () => void
  onOpenOrStartWorkspace: () => void
  onStartWorkspace: () => void
  localState: GitHubWorkItem['state']
  effectiveRepoId: string | null
  repoPath: string | null
  attachedWorkspaceLabel: string | null
}): React.JSX.Element {
  const ownerRepo = parseOwnerRepoFromItemUrl(workItem.url)
  const startLabel = translate(
    'auto.components.GitHubItemDialog.0ab4664a8b',
    'Start workspace from issue'
  )
  const issueStateBadgeTone =
    localState === 'closed'
      ? 'bg-destructive/10 text-destructive'
      : 'bg-status-success-background text-status-success-foreground'

  return (
    <>
      <div className="flex-none border-b border-border/60 bg-muted/30 px-6 py-2.5">
        <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClose}
            className="-ml-2 h-7 gap-1 px-2 text-muted-foreground hover:text-foreground"
            aria-label={backLabel}
          >
            <ChevronLeft className="size-4" />
            {backLabel}
          </Button>
          <span className="text-border">·</span>
          {ownerRepo ? (
            <>
              <span className="truncate">
                <span className="text-muted-foreground">{ownerRepo.owner}</span>
                <span className="mx-1 text-muted-foreground/60">/</span>
                <span className="font-medium text-foreground">{ownerRepo.repo}</span>
              </span>
              <span className="text-muted-foreground/60">·</span>
            </>
          ) : null}
          <span className="font-mono text-muted-foreground">#{workItem.number}</span>
          <div className="ml-auto flex items-center gap-1">
            <GitHubLinkButtons key={workItem.id} item={workItem} />
          </div>
        </div>
      </div>

      <div className="flex-none border-b border-border/60 bg-card px-6 py-4">
        <div className="flex items-start gap-4">
          <h1 className="min-w-0 flex-1 text-[28px] font-medium leading-tight text-foreground">
            <span className="break-words">{workItem.title}</span>
            <span className="ml-2 font-light text-muted-foreground">#{workItem.number}</span>
          </h1>
          <div className="flex shrink-0 items-center gap-2">
            {/* Why: Quirky's signature affordance — keep primary so it stands out against GitHub's familiar surface. */}
            <WorkspaceStartButton
              attached={attachedWorkspaceLabel !== null}
              labels={{
                open: translate('auto.components.GitHubItemDialog.726db41722', 'Open workspace'),
                openAria: translate(
                  'auto.components.GitHubItemDialog.84855fedd0',
                  'Open workspace attached to issue'
                ),
                start: startLabel,
                startAria: startLabel,
                startNew: translate(
                  'auto.components.GitHubItemDialog.36182aa57f',
                  'Start new workspace'
                ),
                more: translate(
                  'auto.components.GitHubItemDialog.fe6ff12dc2',
                  'More issue workspace actions'
                )
              }}
              external={{
                label: translate('auto.components.GitHubItemDialog.3fdf777817', 'Open on GitHub'),
                url: workItem.url
              }}
              onOpenOrStart={onOpenOrStartWorkspace}
              onStartNew={onStartWorkspace}
            />
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-medium',
              issueStateBadgeTone
            )}
          >
            {localState === 'closed' ? (
              <CircleDashed className="size-3.5" />
            ) : (
              <CircleDot className="size-3.5" />
            )}
            {localState === 'closed'
              ? translate('auto.components.GitHubItemDialog.ab050dffec', 'Closed')
              : translate('auto.components.GitHubItemDialog.dc1ca081a8', 'Open')}
          </span>
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold text-foreground">
              {workItem.author ??
                translate('auto.components.GitHubItemDialog.773ff70035', 'unknown')}
            </span>
            <span>
              {translate('auto.components.GitHubItemDialog.55962099bc', 'opened this issue')}
            </span>
            <span className="text-muted-foreground/80">
              {translate('auto.components.GitHubItemDialog.10ef1afb8e', '· updated')}{' '}
              {formatRelativeTime(workItem.updatedAt)}
            </span>
          </span>
          <WorkItemIssueSourceIndicator
            url={workItem.url}
            repoId={effectiveRepoId}
            repoPath={repoPath}
          />
          {attachedWorkspaceLabel ? (
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <FolderKanban className="size-3.5 shrink-0" />
              <span className="truncate">{attachedWorkspaceLabel}</span>
            </span>
          ) : null}
        </div>
      </div>
    </>
  )
}
