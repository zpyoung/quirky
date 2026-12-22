import React from 'react'
import { FolderKanban } from 'lucide-react'
import {
  toAssigneeOptions,
  WorkItemMetadataColumn
} from '@/components/github/work-item-metadata-column'
import { GitHubUserAvatar } from '@/components/github/github-user-avatar'
import type { TaskPageGitHubCloseAction } from '@/components/task-page-github-status-actions'
import { translate } from '@/i18n/i18n'
import type { GitHubAssignableUser } from '../../../../../shared/github/pull-request-types'
import type { GitHubWorkItem } from '../../../../../shared/github/work-item-types'
import { GHEditSectionStatusPopover } from './gh-edit-section-status-popover'
import { GitHubLabelsSettingsLink } from './github-labels-settings-link'
import { getGitHubRepositoryLabelsUrl } from './repository-labels-url'

const COLUMN_TITLE =
  'mb-2 text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground'

export function GHEditSectionTopColumns({
  item,
  localState,
  localLabels,
  localAssignees,
  repoLabels,
  repoAssignees,
  repositoryTitle,
  attachedWorkspaceLabel,
  isPending,
  onStateChange,
  onAssigneeToggle,
  onLabelToggle
}: {
  item: GitHubWorkItem
  localState: GitHubWorkItem['state']
  localLabels: string[]
  localAssignees: string[]
  repoLabels: { data: string[]; loading: boolean; error: string | null }
  repoAssignees: { data: GitHubAssignableUser[]; loading: boolean; error: string | null }
  repositoryTitle: string
  attachedWorkspaceLabel?: string | null
  isPending: (field: string) => boolean
  onStateChange: (newState: 'open' | 'closed', closeAction?: TaskPageGitHubCloseAction) => void
  onAssigneeToggle: (login: string) => void
  onLabelToggle: (label: string) => void
}): React.JSX.Element {
  // Why: lay property fields as top columns so the description isn't squeezed by a right rail.
  return (
    <aside className="grid grid-cols-2 gap-x-6 gap-y-5 text-[13px] sm:grid-cols-4">
      <section className="min-w-0">
        <div className={COLUMN_TITLE}>
          {translate('auto.components.GitHubItemDialog.00ccdf9b5a', 'Status')}
        </div>
        <GHEditSectionStatusPopover
          item={item}
          localState={localState}
          isPending={isPending('state')}
          repositoryTitle={repositoryTitle}
          onStateChange={onStateChange}
        />
      </section>
      <WorkItemMetadataColumn
        title={translate('auto.components.GitHubItemDialog.83ac703dda', 'Assignees')}
        editLabel={translate('auto.components.GitHubItemDialog.76adcf5fe2', 'Edit assignees')}
        pending={isPending('assignees')}
        options={toAssigneeOptions(repoAssignees)}
        isSelected={(login) => localAssignees.includes(login)}
        emptyLabel={translate('auto.components.GitHubItemDialog.c67de9e2fe', 'No one assigned')}
        isEmpty={localAssignees.length === 0}
        onToggle={onAssigneeToggle}
      >
        <ul className="flex flex-col gap-1.5">
          {localAssignees.map((login) => (
            <li key={login} className="flex min-w-0 items-center gap-2">
              <GitHubUserAvatar
                className="size-5"
                login={login}
                avatarUrl={repoAssignees.data.find((user) => user.login === login)?.avatarUrl}
              />
              <span className="min-w-0 truncate text-[12px] font-medium text-foreground">
                {login}
              </span>
            </li>
          ))}
        </ul>
      </WorkItemMetadataColumn>
      <WorkItemMetadataColumn
        title={translate('auto.components.GitHubItemDialog.217e55d87c', 'Labels')}
        editLabel={translate('auto.components.GitHubItemDialog.4ba0132f37', 'Edit labels')}
        pending={isPending('labels')}
        options={{ ...repoLabels, data: repoLabels.data.map((value) => ({ value })) }}
        isSelected={(label) => localLabels.includes(label)}
        emptyLabel={translate('auto.components.GitHubItemDialog.886a64b081', 'None yet')}
        isEmpty={localLabels.length === 0}
        footer={(close) => (
          <GitHubLabelsSettingsLink
            url={getGitHubRepositoryLabelsUrl(item.url)}
            separated={!repoLabels.error && repoLabels.data.length > 0}
            onOpen={close}
          />
        )}
        onToggle={onLabelToggle}
      >
        <div className="flex flex-wrap gap-1.5">
          {localLabels.map((name) => (
            <span
              key={name}
              className="inline-flex items-center rounded-full border border-border/50 bg-muted/40 px-2 py-0.5 text-[11px] font-medium text-foreground"
            >
              {name}
            </span>
          ))}
        </div>
      </WorkItemMetadataColumn>
      <section className="min-w-0">
        {/* Why: property columns are metadata only; the primary open/start CTA lives solely in the issue header. */}
        <div className={COLUMN_TITLE}>
          {translate('auto.components.GitHubItemDialog.2e4d806c92', 'Workspace')}
        </div>
        {attachedWorkspaceLabel ? (
          <div className="flex min-w-0 items-center gap-1.5 text-[12px] text-muted-foreground">
            <FolderKanban className="size-3.5 shrink-0" />
            <span className="truncate">{attachedWorkspaceLabel}</span>
          </div>
        ) : (
          <div className="text-[12px] text-muted-foreground">
            {translate('auto.components.GitHubItemDialog.886a64b081', 'None yet')}
          </div>
        )}
      </section>
    </aside>
  )
}
