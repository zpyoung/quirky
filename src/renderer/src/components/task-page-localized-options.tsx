import React from 'react'
import { Github, Gitlab, LayoutGrid, List } from 'lucide-react'

import { JiraIcon } from '@/components/icons/JiraIcon'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import {
  LINEAR_DISPLAY_PROPERTIES,
  LINEAR_GROUP_BY_OPTIONS,
  LINEAR_ORDER_BY_OPTIONS,
  LINEAR_VIEW_MODES,
  type LinearDisplayProperty,
  type LinearGroupBy,
  type LinearOrderBy,
  type LinearViewMode
} from '../../../shared/linear/issue-view-resume-state'
import { getTaskPresetQuery } from '../../../shared/task-preset-query'
import type { GitLabMRInvolvement } from '../../../shared/gitlab-types'
import type { GitHubPRStateChip, GitHubPRWhoChip } from './task-page/github/task-page-pr-chips'
import type { TaskProvider } from '../../../shared/task-providers'
import type { TaskViewPresetId } from '../../../shared/ui-chrome-types'

export type GitLabTaskFilter = 'opened' | 'merged' | 'closed' | 'all'
export type GitLabIssueFilter = 'opened' | 'assigned-to-me'

export type TaskQueryPreset = {
  id: TaskViewPresetId
  label: string
  query: string
}

export type GitHubTaskKind = 'issues' | 'prs'

export type SourceOption = {
  id: TaskProvider
  label: string
  Icon: (props: { className?: string }) => React.JSX.Element
  disabled?: boolean
}

export type JiraPresetId = 'assigned' | 'reported' | 'all' | 'done'
export type JiraPreset = { id: JiraPresetId; label: string }

export type GitHubModeButton = { id: GitHubTaskKind | 'project'; label: string }

export type LinearMode = 'issues' | 'projects' | 'views' | 'in-quirky'
export type {
  LinearDisplayProperty,
  LinearGroupBy,
  LinearOrderBy,
  LinearViewMode
} from '../../../shared/linear/issue-view-resume-state'

export function LinearIcon({ className }: { className?: string }): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={className} fill="currentColor">
      <path d="M2.886 4.18A11.982 11.982 0 0 1 11.99 0C18.624 0 24 5.376 24 12.009c0 3.64-1.62 6.903-4.18 9.105L2.887 4.18ZM1.817 5.626l16.556 16.556c-.524.33-1.075.62-1.65.866L.951 7.277c.247-.575.537-1.126.866-1.65ZM.322 9.163l14.515 14.515c-.71.172-1.443.282-2.195.322L0 11.358a12 12 0 0 1 .322-2.195Zm-.17 4.862 9.823 9.824a12.02 12.02 0 0 1-9.824-9.824Z" />
    </svg>
  )
}

type LocalizedCatalogStore<T> = Map<'catalog', () => T>

function readLocalizedCatalog<T>(store: LocalizedCatalogStore<T>, build: () => T): T {
  let catalog = store.get('catalog')
  if (!catalog) {
    catalog = createLocalizedCatalog(build)
    store.set('catalog', catalog)
  }
  return catalog()
}

const getGitLabMRFiltersBuild = (): { id: GitLabTaskFilter; label: string }[] => [
  { id: 'opened', label: translate('auto.components.TaskPage.606a85c774', 'Open') },
  { id: 'merged', label: translate('auto.components.TaskPage.37a82eaaf8', 'Merged') },
  { id: 'closed', label: translate('auto.components.TaskPage.d09bf34db7', 'Closed') },
  { id: 'all', label: translate('auto.components.TaskPage.c2268a9982', 'All') }
]

const getGitLabMRFiltersStore: LocalizedCatalogStore<ReturnType<typeof getGitLabMRFiltersBuild>> =
  new Map()

export function getGitLabMRFilters(): ReturnType<typeof getGitLabMRFiltersBuild> {
  return readLocalizedCatalog(getGitLabMRFiltersStore, getGitLabMRFiltersBuild)
}

// who the MR list is narrowed to, chosen alongside its state; null lists everyone's
const getGitLabMRInvolvementFiltersBuild = (): {
  id: GitLabMRInvolvement | null
  label: string
}[] => [
  {
    id: null,
    label: translate('auto.components.TaskPage.gitlabInvolvementEveryone', 'Everyone')
  },
  { id: 'authored', label: translate('auto.components.TaskPage.7698af5263', 'Mine') },
  {
    id: 'reviewing',
    label: translate('auto.components.TaskPage.gitlabInvolvementReviewing', 'Reviewing')
  }
]

const getGitLabMRInvolvementFiltersStore: LocalizedCatalogStore<
  ReturnType<typeof getGitLabMRInvolvementFiltersBuild>
> = new Map()

export function getGitLabMRInvolvementFilters(): ReturnType<
  typeof getGitLabMRInvolvementFiltersBuild
> {
  return readLocalizedCatalog(
    getGitLabMRInvolvementFiltersStore,
    getGitLabMRInvolvementFiltersBuild
  )
}

const getGitLabIssueFiltersBuild = (): { id: GitLabIssueFilter; label: string }[] => [
  { id: 'opened', label: translate('auto.components.TaskPage.606a85c774', 'Open') },
  {
    id: 'assigned-to-me',
    label: translate('auto.components.TaskPage.94f0339621', 'Assigned to me')
  }
]

const getGitLabIssueFiltersStore: LocalizedCatalogStore<
  ReturnType<typeof getGitLabIssueFiltersBuild>
> = new Map()

export function getGitLabIssueFilters(): ReturnType<typeof getGitLabIssueFiltersBuild> {
  return readLocalizedCatalog(getGitLabIssueFiltersStore, getGitLabIssueFiltersBuild)
}

const getIssueTaskQueryPresetsBuild = (): TaskQueryPreset[] => [
  {
    id: 'issues',
    label: translate('auto.components.TaskPage.606a85c774', 'Open'),
    query: getTaskPresetQuery('issues')
  },
  {
    id: 'my-issues',
    label: translate('auto.components.TaskPage.94f0339621', 'Assigned to me'),
    query: getTaskPresetQuery('my-issues')
  }
]

const getIssueTaskQueryPresetsStore: LocalizedCatalogStore<
  ReturnType<typeof getIssueTaskQueryPresetsBuild>
> = new Map()

export function getIssueTaskQueryPresets(): ReturnType<typeof getIssueTaskQueryPresetsBuild> {
  return readLocalizedCatalog(getIssueTaskQueryPresetsStore, getIssueTaskQueryPresetsBuild)
}

const getPRTaskQueryPresetsBuild = (): TaskQueryPreset[] => [
  {
    id: 'prs',
    label: translate('auto.components.TaskPage.606a85c774', 'Open'),
    query: getTaskPresetQuery('prs')
  },
  {
    id: 'my-prs',
    label: translate('auto.components.TaskPage.7698af5263', 'Mine'),
    query: getTaskPresetQuery('my-prs')
  },
  {
    id: 'review',
    label: translate('auto.components.TaskPage.524f095d55', 'Needs review'),
    query: getTaskPresetQuery('review')
  }
]

const getPRTaskQueryPresetsStore: LocalizedCatalogStore<
  ReturnType<typeof getPRTaskQueryPresetsBuild>
> = new Map()

function getPRTaskQueryPresets(): ReturnType<typeof getPRTaskQueryPresetsBuild> {
  return readLocalizedCatalog(getPRTaskQueryPresetsStore, getPRTaskQueryPresetsBuild)
}

const getGitHubPRStateChipsBuild = (): { id: GitHubPRStateChip; label: string }[] => [
  { id: 'open', label: translate('auto.components.TaskPage.606a85c774', 'Open') },
  { id: 'merged', label: translate('auto.components.TaskPage.37a82eaaf8', 'Merged') },
  { id: 'closed', label: translate('auto.components.TaskPage.d09bf34db7', 'Closed') },
  { id: 'all', label: translate('auto.components.TaskPage.c2268a9982', 'All') }
]

const getGitHubPRStateChipsStore: LocalizedCatalogStore<
  ReturnType<typeof getGitHubPRStateChipsBuild>
> = new Map()

export function getGitHubPRStateChips(): ReturnType<typeof getGitHubPRStateChipsBuild> {
  return readLocalizedCatalog(getGitHubPRStateChipsStore, getGitHubPRStateChipsBuild)
}

// same who choices and labels as GitLab MRs
const getGitHubPRWhoChipsBuild = (): { id: GitHubPRWhoChip; label: string }[] => [
  {
    id: 'everyone',
    label: translate('auto.components.TaskPage.gitlabInvolvementEveryone', 'Everyone')
  },
  { id: 'mine', label: translate('auto.components.TaskPage.7698af5263', 'Mine') },
  {
    id: 'reviewing',
    label: translate('auto.components.TaskPage.gitlabInvolvementReviewing', 'Reviewing')
  }
]

const getGitHubPRWhoChipsStore: LocalizedCatalogStore<ReturnType<typeof getGitHubPRWhoChipsBuild>> =
  new Map()

export function getGitHubPRWhoChips(): ReturnType<typeof getGitHubPRWhoChipsBuild> {
  return readLocalizedCatalog(getGitHubPRWhoChipsStore, getGitHubPRWhoChipsBuild)
}

export function getGitHubTaskKindPresets(kind: GitHubTaskKind): TaskQueryPreset[] {
  return kind === 'prs' ? getPRTaskQueryPresets() : getIssueTaskQueryPresets()
}

const getSourceOptionsBuild = (): SourceOption[] => [
  {
    id: 'github',
    label: translate('auto.components.TaskPage.acef77f7ca', 'GitHub'),
    Icon: ({ className }) => <Github className={className} />
  },
  {
    id: 'gitlab',
    label: translate('auto.components.TaskPage.11a828abf8', 'GitLab'),
    Icon: ({ className }) => <Gitlab className={className} />
  },
  {
    id: 'linear',
    label: translate('auto.components.TaskPage.8675cd6188', 'Linear'),
    Icon: ({ className }) => <LinearIcon className={className} />
  },
  {
    id: 'jira',
    label: translate('auto.components.TaskPage.9cd11ba218', 'Jira'),
    Icon: ({ className }) => <JiraIcon className={className} />
  }
]

const getSourceOptionsStore: LocalizedCatalogStore<ReturnType<typeof getSourceOptionsBuild>> =
  new Map()

export function getSourceOptions(): ReturnType<typeof getSourceOptionsBuild> {
  return readLocalizedCatalog(getSourceOptionsStore, getSourceOptionsBuild)
}

const getJiraPresetsBuild = (): JiraPreset[] => [
  { id: 'assigned', label: translate('auto.components.TaskPage.1301d376f1', 'Assigned') },
  { id: 'reported', label: translate('auto.components.TaskPage.bd9965df51', 'Reported') },
  { id: 'all', label: translate('auto.components.TaskPage.4b6e40e42c', 'All Open') },
  { id: 'done', label: translate('auto.components.TaskPage.18451e99df', 'Done') }
]

const getJiraPresetsStore: LocalizedCatalogStore<ReturnType<typeof getJiraPresetsBuild>> = new Map()

export function getJiraPresets(): ReturnType<typeof getJiraPresetsBuild> {
  return readLocalizedCatalog(getJiraPresetsStore, getJiraPresetsBuild)
}

const getGitHubModeButtonsBuild = (): GitHubModeButton[] => [
  { id: 'prs', label: translate('auto.components.TaskPage.137e2a8a01', 'PRs') },
  { id: 'issues', label: translate('auto.components.TaskPage.dfc0c79bd8', 'Issues') },
  { id: 'project', label: translate('auto.components.TaskPage.727069bee5', 'Projects') }
]

const getGitHubModeButtonsStore: LocalizedCatalogStore<
  ReturnType<typeof getGitHubModeButtonsBuild>
> = new Map()

export function getGitHubModeButtons(): ReturnType<typeof getGitHubModeButtonsBuild> {
  return readLocalizedCatalog(getGitHubModeButtonsStore, getGitHubModeButtonsBuild)
}

const getLinearModeOptionsBuild = (): { id: LinearMode; label: string }[] => [
  { id: 'issues', label: translate('auto.components.TaskPage.dfc0c79bd8', 'Issues') },
  { id: 'projects', label: translate('auto.components.TaskPage.727069bee5', 'Projects') },
  { id: 'views', label: translate('auto.components.TaskPage.e78ec261ed', 'Views') },
  {
    id: 'in-quirky',
    label: translate('auto.components.TaskPage.linearModeHasWorktree', 'Has Workspace')
  }
]

const getLinearModeOptionsStore: LocalizedCatalogStore<
  ReturnType<typeof getLinearModeOptionsBuild>
> = new Map()

export function getLinearModeOptions(): ReturnType<typeof getLinearModeOptionsBuild> {
  return readLocalizedCatalog(getLinearModeOptionsStore, getLinearModeOptionsBuild)
}

const getLinearViewOptionsBuild = (): {
  id: LinearViewMode
  label: string
  Icon: typeof List
}[] => {
  const entries: Record<LinearViewMode, { label: string; Icon: typeof List }> = {
    list: { label: translate('auto.components.TaskPage.a6f7e93d7f', 'List'), Icon: List },
    board: { label: translate('auto.components.TaskPage.d747aed72f', 'Board'), Icon: LayoutGrid }
  }
  return LINEAR_VIEW_MODES.map((id) => ({ id, ...entries[id] }))
}

const getLinearViewOptionsStore: LocalizedCatalogStore<
  ReturnType<typeof getLinearViewOptionsBuild>
> = new Map()

export function getLinearViewOptions(): ReturnType<typeof getLinearViewOptionsBuild> {
  return readLocalizedCatalog(getLinearViewOptionsStore, getLinearViewOptionsBuild)
}

const getLinearGroupOptionsBuild = (): { id: LinearGroupBy; label: string }[] => {
  const labels: Record<LinearGroupBy, string> = {
    none: translate('auto.components.TaskPage.50387522d7', 'No grouping'),
    status: translate('auto.components.TaskPage.154b0fa623', 'Status'),
    assignee: translate('auto.components.TaskPage.d2a876ca53', 'Assignee'),
    priority: translate('auto.components.TaskPage.c8d5bec5f7', 'Priority'),
    team: translate('auto.components.TaskPage.a98cbe7664', 'Team')
  }
  return LINEAR_GROUP_BY_OPTIONS.map((id) => ({ id, label: labels[id] }))
}

const getLinearGroupOptionsStore: LocalizedCatalogStore<
  ReturnType<typeof getLinearGroupOptionsBuild>
> = new Map()

export function getLinearGroupOptions(): ReturnType<typeof getLinearGroupOptionsBuild> {
  return readLocalizedCatalog(getLinearGroupOptionsStore, getLinearGroupOptionsBuild)
}

const getLinearOrderOptionsBuild = (): { id: LinearOrderBy; label: string }[] => {
  const labels: Record<LinearOrderBy, string> = {
    priority: translate('auto.components.TaskPage.c8d5bec5f7', 'Priority'),
    updated: translate('auto.components.TaskPage.f362667d55', 'Updated'),
    identifier: translate('auto.components.TaskPage.d8a517ad89', 'Identifier')
  }
  return LINEAR_ORDER_BY_OPTIONS.map((id) => ({ id, label: labels[id] }))
}

const getLinearOrderOptionsStore: LocalizedCatalogStore<
  ReturnType<typeof getLinearOrderOptionsBuild>
> = new Map()

export function getLinearOrderOptions(): ReturnType<typeof getLinearOrderOptionsBuild> {
  return readLocalizedCatalog(getLinearOrderOptionsStore, getLinearOrderOptionsBuild)
}

const getLinearDisplayPropertiesBuild = (): { id: LinearDisplayProperty; label: string }[] => {
  const labels: Record<LinearDisplayProperty, string> = {
    state: translate('auto.components.TaskPage.154b0fa623', 'Status'),
    priority: translate('auto.components.TaskPage.c8d5bec5f7', 'Priority'),
    assignee: translate('auto.components.TaskPage.d2a876ca53', 'Assignee'),
    team: translate('auto.components.TaskPage.a98cbe7664', 'Team'),
    labels: translate('auto.components.TaskPage.d0ca4aa1d0', 'Labels'),
    updated: translate('auto.components.TaskPage.f362667d55', 'Updated')
  }
  return LINEAR_DISPLAY_PROPERTIES.map((id) => ({ id, label: labels[id] }))
}

const getLinearDisplayPropertiesStore: LocalizedCatalogStore<
  ReturnType<typeof getLinearDisplayPropertiesBuild>
> = new Map()

export function getLinearDisplayProperties(): ReturnType<typeof getLinearDisplayPropertiesBuild> {
  return readLocalizedCatalog(getLinearDisplayPropertiesStore, getLinearDisplayPropertiesBuild)
}

const getLinearPriorityLabelsBuild = (): Record<number, string> => ({
  0: translate('auto.components.TaskPage.713179dfdc', 'No priority'),
  1: translate('auto.components.TaskPage.f373ab1a4f', 'Urgent'),
  2: translate('auto.components.TaskPage.345b169f1f', 'High'),
  3: translate('auto.components.TaskPage.7fd59c18d8', 'Medium'),
  4: translate('auto.components.TaskPage.69591944e7', 'Low')
})

const getLinearPriorityLabelsStore: LocalizedCatalogStore<
  ReturnType<typeof getLinearPriorityLabelsBuild>
> = new Map()

export function getLinearPriorityLabels(): ReturnType<typeof getLinearPriorityLabelsBuild> {
  return readLocalizedCatalog(getLinearPriorityLabelsStore, getLinearPriorityLabelsBuild)
}

export function getLinearPriorityLabel(priority: number): string {
  return getLinearPriorityLabels()[priority] ?? `P${priority}`
}
