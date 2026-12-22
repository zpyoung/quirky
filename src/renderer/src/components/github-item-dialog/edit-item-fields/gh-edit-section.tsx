import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store'
import { useRepoLabels, useRepoAssignees, useImmediateMutation } from '@/hooks/useIssueMetadata'
import { useRepoLabelsBySlug, useRepoAssigneesBySlug } from '@/hooks/useGitHubSlugMetadata'
import { githubRepoIdentityKey } from '../../../../../shared/github/repository-identity-key'
import { getGitHubRepoRoutingTarget } from '@/lib/github-source-runtime-context'
import type { TaskPageGitHubCloseAction } from '@/components/task-page-github-status-actions'
import {
  parseOwnerRepoFromItemUrl,
  resolveGitHubItemUrlRepository,
  type GitHubWorkItemProjectOrigin
} from '@/components/github/github-work-item-identity'
import { translate } from '@/i18n/i18n'
import { publishTaskPageGitHubDialogAssigneeChange } from '@/components/task-page-github-dialog-state-authority'
import type { GitHubWorkItem } from '../../../../../shared/github/work-item-types'
import type { TaskSourceContext } from '../../../../../shared/task-source-context'
import { useMountedRef } from '@/hooks/useMountedRef'
import {
  runGHEditAssigneeToggle,
  runGHEditLabelToggle,
  runGHEditStateChange
} from './gh-edit-section-mutations'
import { GHEditSectionTopColumns } from './gh-edit-section-top-columns'

type GHEditSectionProps = {
  item: GitHubWorkItem
  repoPath: string | null
  repoId: string | null
  sourceContext?: TaskSourceContext | null
  projectOrigin: GitHubWorkItemProjectOrigin | undefined
  localState: GitHubWorkItem['state']
  localLabels: string[]
  onStateChange: (state: GitHubWorkItem['state']) => void
  onLabelsChange: (labels: string[]) => void
  /** Lets the parent invalidate its details cache after a mutation, else a reopen within FRESH_MS paints pre-mutation data. */
  onMutated: () => void
  assignees: string[]
  attachedWorkspaceLabel?: string | null
}

/** Status, assignees, labels and workspace of an issue; pull requests edit theirs elsewhere. */
export function GHEditSection(props: GHEditSectionProps): React.JSX.Element | null {
  const { item, projectOrigin } = props
  const repository = projectOrigin ?? parseOwnerRepoFromItemUrl(item.url)
  const itemKey = `${item.repoId}\0${repository ? githubRepoIdentityKey(repository) : item.url}\0${item.type}\0${item.id}`
  return <GHEditSectionItem key={itemKey} {...props} />
}

function GHEditSectionItem({
  item,
  repoPath,
  repoId,
  sourceContext,
  projectOrigin,
  localState,
  localLabels,
  onStateChange,
  onLabelsChange,
  onMutated,
  assignees,
  attachedWorkspaceLabel
}: GHEditSectionProps): React.JSX.Element | null {
  const [localAssignees, setLocalAssignees] = useState<string[]>(assignees)
  const editedAssigneesItemKeyRef = useRef<string | null>(null)
  const mountedRef = useMountedRef()
  const assigneesItemKey = `${item.repoId}\0${item.id}`
  const patchWorkItem = useAppStore((s) => s.patchWorkItem)
  const patchProjectRowContent = useAppStore((s) => s.patchProjectRowContent)
  const ownerTarget = useAppStore(
    useShallow((s) => getGitHubRepoRoutingTarget(s, item.repoId ?? null, sourceContext))
  )
  const { isPending, run } = useImmediateMutation()
  // Why: from a Project view, keep projectViewCache in sync too — patchWorkItem only walks workItemsCache, so the table would render stale without this. See docs/design/github-project-view-tasks.md §Dialog editing from Project rows.
  const patchProjectRowIfNeeded = useCallback(
    (patch: Parameters<typeof patchProjectRowContent>[2]) => {
      if (!projectOrigin) {
        return
      }
      patchProjectRowContent(projectOrigin.cacheKey, projectOrigin.projectItemId, patch)
    },
    [projectOrigin, patchProjectRowContent]
  )

  const issueRepo = useMemo(() => resolveGitHubItemUrlRepository(item), [item])
  const metadataOptions = useMemo(
    () => ({ target: ownerTarget, ownerRepo: issueRepo }),
    [ownerTarget, issueRepo]
  )
  // Project metadata comes from the row repository.
  const slugOwner = projectOrigin?.owner ?? null
  const slugRepo = projectOrigin?.repo ?? null
  const repoLabelsByPath = useRepoLabels(
    projectOrigin ? null : repoPath,
    projectOrigin ? null : repoId,
    metadataOptions
  )
  const repoLabelsBySlug = useRepoLabelsBySlug(
    slugOwner,
    slugRepo,
    ownerTarget,
    projectOrigin?.host
  )
  const repoLabels = projectOrigin ? repoLabelsBySlug : repoLabelsByPath
  const repoAssigneesByPath = useRepoAssignees(
    projectOrigin ? null : repoPath,
    projectOrigin ? null : repoId,
    metadataOptions
  )
  const repoAssigneesBySlug = useRepoAssigneesBySlug(
    slugOwner,
    slugRepo,
    assignees,
    ownerTarget,
    projectOrigin?.host
  )
  const repoAssignees = projectOrigin ? repoAssigneesBySlug : repoAssigneesByPath
  // Why: sync local assignees on item change / detail resolve, but skip if the user made an optimistic edit so we don't clobber in-flight changes.
  useEffect(() => {
    if (editedAssigneesItemKeyRef.current === assigneesItemKey) {
      return
    }
    setLocalAssignees(assignees)
  }, [assigneesItemKey, assignees])

  const handleStateChange = useCallback(
    (newState: 'open' | 'closed', closeAction?: TaskPageGitHubCloseAction) => {
      runGHEditStateChange({
        newState,
        closeAction,
        localState,
        itemId: item.id,
        itemNumber: item.number,
        itemRepoId: item.repoId,
        repoPath,
        sourceContext,
        projectOrigin,
        issueRepo,
        run,
        onStateChange: (state) => {
          if (mountedRef.current) {
            onStateChange(state)
          }
        },
        patchWorkItem,
        patchProjectRowIfNeeded,
        onMutated
      })
    },
    [
      item.id,
      item.number,
      item.repoId,
      localState,
      repoPath,
      sourceContext,
      projectOrigin,
      issueRepo,
      patchWorkItem,
      patchProjectRowIfNeeded,
      run,
      mountedRef,
      onStateChange,
      onMutated
    ]
  )

  const handleLabelToggle = useCallback(
    (label: string) => {
      runGHEditLabelToggle({
        label,
        localLabels,
        itemId: item.id,
        itemNumber: item.number,
        itemRepoId: item.repoId,
        repoPath,
        sourceContext,
        projectOrigin,
        issueRepo,
        run,
        onLabelsChange: (labels) => {
          if (mountedRef.current) {
            onLabelsChange(labels)
          }
        },
        patchWorkItem,
        patchProjectRowIfNeeded,
        onMutated
      })
    },
    [
      item.id,
      item.number,
      item.repoId,
      localLabels,
      repoPath,
      sourceContext,
      projectOrigin,
      issueRepo,
      patchWorkItem,
      patchProjectRowIfNeeded,
      run,
      mountedRef,
      onLabelsChange,
      onMutated
    ]
  )

  const publishAssigneeChange = useCallback(
    (login: string, assigned: boolean) => {
      const user = repoAssignees.data.find((candidate) => candidate.login === login) ??
        item.assignees?.find((candidate) => candidate.login === login) ?? {
          login,
          name: null,
          avatarUrl: ''
        }
      const next = publishTaskPageGitHubDialogAssigneeChange({
        repoId: item.repoId,
        itemId: item.id,
        user,
        assigned,
        baseUsers: item.assignees ?? [],
        sourceContext
      })
      patchWorkItem(item.id, { assignees: next }, item.repoId, {
        sourceContext,
        ownerRepo: projectOrigin ?? issueRepo
      })
    },
    [
      item.assignees,
      item.id,
      item.repoId,
      repoAssignees.data,
      sourceContext,
      projectOrigin,
      issueRepo,
      patchWorkItem
    ]
  )

  const handleAssigneeToggle = useCallback(
    (login: string) => {
      runGHEditAssigneeToggle({
        login,
        localAssignees,
        assigneesItemKey,
        editedAssigneesItemKeyRef,
        itemNumber: item.number,
        itemRepoId: item.repoId,
        repoPath,
        sourceContext,
        projectOrigin,
        issueRepo,
        run,
        setLocalAssignees,
        patchProjectRowIfNeeded,
        publishAssigneeChange,
        onMutated
      })
    },
    [
      publishAssigneeChange,
      item.number,
      item.repoId,
      assigneesItemKey,
      repoPath,
      sourceContext,
      projectOrigin,
      issueRepo,
      localAssignees,
      patchProjectRowIfNeeded,
      run,
      onMutated
    ]
  )

  if (item.type === 'pr') {
    return null
  }

  const repository = projectOrigin ?? parseOwnerRepoFromItemUrl(item.url)
  return (
    <GHEditSectionTopColumns
      item={item}
      localState={localState}
      localLabels={localLabels}
      localAssignees={localAssignees}
      repoLabels={repoLabels}
      repoAssignees={repoAssignees}
      repositoryTitle={
        repository
          ? `${repository.owner}/${repository.repo}`
          : translate('auto.components.TaskPage.repository', 'Repository')
      }
      attachedWorkspaceLabel={attachedWorkspaceLabel}
      isPending={isPending}
      onStateChange={handleStateChange}
      onAssigneeToggle={handleAssigneeToggle}
      onLabelToggle={handleLabelToggle}
    />
  )
}
