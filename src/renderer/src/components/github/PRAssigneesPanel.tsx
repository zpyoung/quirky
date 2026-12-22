import React, { useCallback, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { useImmediateMutation, useRepoAssignees } from '@/hooks/useIssueMetadata'
import { useRepoAssigneesBySlug } from '@/hooks/useGitHubSlugMetadata'
import { getGitHubRepoRoutingTarget } from '@/lib/github-source-runtime-context'
import {
  parseOwnerRepoFromItemUrl,
  resolvePullRequestRepo,
  type GitHubWorkItemProjectOrigin
} from '@/components/github/github-work-item-identity'
import { runIssueUpdate } from '@/components/github/github-work-item-edit-mutations'
import {
  toAssigneeOptions,
  WorkItemMetadataColumn
} from '@/components/github/work-item-metadata-column'
import { ReviewerAvatar } from '@/components/github/work-item-state-presentation'
import type { TaskSourceContext } from '../../../../shared/task-source-context'
import type { GitHubAssignableUser } from '../../../../shared/github/pull-request-types'
import type { GitHubWorkItem } from '../../../../shared/github/work-item-types'

export function PRAssigneesPanel({
  item,
  repoPath,
  projectOrigin,
  sourceContext,
  onMutated
}: {
  item: GitHubWorkItem
  repoPath: string | null
  projectOrigin: GitHubWorkItemProjectOrigin | undefined
  sourceContext?: TaskSourceContext | null
  onMutated: () => void
}): React.JSX.Element {
  const [localAssignees, setLocalAssignees] = useState<GitHubAssignableUser[]>(
    () => item.assignees ?? []
  )
  const [assigneesSource, setAssigneesSource] = useState(() => ({
    itemId: item.id,
    repoId: item.repoId,
    assignees: item.assignees
  }))
  const patchWorkItem = useAppStore((s) => s.patchWorkItem)
  const patchProjectRowContent = useAppStore((s) => s.patchProjectRowContent)
  const ownerTarget = useAppStore(
    useShallow((s) => getGitHubRepoRoutingTarget(s, item.repoId ?? null, sourceContext))
  )
  const { isPending, run } = useImmediateMutation()

  // Why: a background refetch can change PR assignees; sync before paint so the right rail never shows a stale reviewer/assignee split.
  if (
    assigneesSource.itemId !== item.id ||
    assigneesSource.repoId !== item.repoId ||
    assigneesSource.assignees !== item.assignees
  ) {
    setAssigneesSource({ itemId: item.id, repoId: item.repoId, assignees: item.assignees })
    setLocalAssignees(item.assignees ?? [])
  }

  const patchProjectRowIfNeeded = useCallback(
    (assignees: string[]) => {
      if (!projectOrigin) {
        return
      }
      patchProjectRowContent(projectOrigin.cacheKey, projectOrigin.projectItemId, { assignees })
    },
    [patchProjectRowContent, projectOrigin]
  )
  const assigneeLogins = useMemo(() => localAssignees.map((user) => user.login), [localAssignees])
  const assigneeSlug = useMemo(() => parseOwnerRepoFromItemUrl(item.url), [item.url])
  const prRepo = useMemo(() => resolvePullRequestRepo(item, projectOrigin), [item, projectOrigin])
  const slugOwner = projectOrigin?.owner ?? assigneeSlug?.owner ?? null
  const slugRepo = projectOrigin?.repo ?? assigneeSlug?.repo ?? null
  const repoAssigneesBySlug = useRepoAssigneesBySlug(
    slugOwner,
    slugRepo,
    assigneeLogins,
    ownerTarget,
    projectOrigin?.host ?? assigneeSlug?.host
  )
  const usesSlug = Boolean(slugOwner && slugRepo)
  const repoAssigneesByPath = useRepoAssignees(
    usesSlug ? null : repoPath,
    usesSlug ? null : item.repoId,
    { target: ownerTarget }
  )
  const repoAssignees = slugOwner && slugRepo ? repoAssigneesBySlug : repoAssigneesByPath
  const canEditAssignees = Boolean(projectOrigin || repoPath)
  const assigneesByLogin = useMemo(
    () => new Map(repoAssignees.data.map((user) => [user.login.toLowerCase(), user])),
    [repoAssignees.data]
  )

  const handleAssigneeToggle = useCallback(
    (login: string) => {
      const lowerLogin = login.toLowerCase()
      const isAssigned = localAssignees.some((user) => user.login.toLowerCase() === lowerLogin)
      const prevAssignees = localAssignees
      const candidate = assigneesByLogin.get(lowerLogin) ?? { login, name: null, avatarUrl: '' }
      const nextAssignees = isAssigned
        ? prevAssignees.filter((user) => user.login.toLowerCase() !== lowerLogin)
        : [...prevAssignees, candidate]
      const nextLogins = nextAssignees.map((user) => user.login)
      const prevLogins = prevAssignees.map((user) => user.login)

      run('assignees', {
        mutate: () =>
          runIssueUpdate({
            repoId: item.repoId,
            repoPath,
            sourceContext,
            projectOrigin,
            issueRepo: prRepo,
            number: item.number,
            updates: isAssigned ? { removeAssignees: [login] } : { addAssignees: [login] }
          }),
        onOptimistic: () => {
          setLocalAssignees(nextAssignees)
          patchWorkItem(item.id, { assignees: nextAssignees }, item.repoId, {
            sourceContext,
            ownerRepo: prRepo
          })
          patchProjectRowIfNeeded(nextLogins)
        },
        onRevert: () => {
          setLocalAssignees(prevAssignees)
          patchWorkItem(item.id, { assignees: prevAssignees }, item.repoId, {
            sourceContext,
            ownerRepo: prRepo
          })
          patchProjectRowIfNeeded(prevLogins)
        },
        onSuccess: () => {
          useAppStore.getState().recordFeatureInteraction('github-tasks')
          onMutated()
        },
        onError: (err) => toast.error(err)
      })
    },
    [
      assigneesByLogin,
      item.id,
      item.number,
      item.repoId,
      localAssignees,
      onMutated,
      patchProjectRowIfNeeded,
      patchWorkItem,
      prRepo,
      projectOrigin,
      repoPath,
      run,
      sourceContext
    ]
  )

  return (
    <WorkItemMetadataColumn
      title={translate('auto.components.GitHubItemDialog.83ac703dda', 'Assignees')}
      editLabel={translate('auto.components.GitHubItemDialog.76adcf5fe2', 'Edit assignees')}
      disabled={!canEditAssignees}
      pending={isPending('assignees')}
      options={toAssigneeOptions(repoAssignees)}
      isSelected={(login) =>
        localAssignees.some((assignee) => assignee.login.toLowerCase() === login.toLowerCase())
      }
      emptyLabel={translate('auto.components.GitHubItemDialog.c67de9e2fe', 'No one assigned')}
      isEmpty={localAssignees.length === 0}
      onToggle={handleAssigneeToggle}
    >
      <ul className="flex flex-col gap-1.5">
        {localAssignees.map((assignee) => (
          <li key={assignee.login} className="flex min-w-0 items-center gap-2">
            <ReviewerAvatar login={assignee.login} avatarUrl={assignee.avatarUrl} />
            <span className="min-w-0 truncate text-[13px] font-medium text-foreground">
              {assignee.login}
            </span>
          </li>
        ))}
      </ul>
    </WorkItemMetadataColumn>
  )
}
