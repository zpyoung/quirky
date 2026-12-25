import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { ProjectGroup } from '../../../../shared/project-group-types'
import type { Repo } from '../../../../shared/repo-types'
import { selectProjectGroupRemovalTargets } from '../slices/project-group-removal-targets'
import {
  getProjectGroupHostId,
  isProjectGroupJoinableFromCatalog,
  projectGroupMatchesOwnerHost,
  resolveProjectGroupOwnerHostId,
  runtimeTargetForProjectGroupOwner
} from '../slices/project-group-owner-routing'
import {
  findRepoForHost,
  isSameRepoRow,
  repoMatchesHostIdentity
} from '../slices/repo-host-identity'
import { callRuntimeRpc } from '../../runtime/runtime-rpc-client'
import { ipcOrRuntimeTargetForHostId } from '../../runtime/runtime-client-target'
import { getRepoExecutionHostId } from '../../../../shared/execution-host'
import type { ProjectRemovalFailure, RepoSlice } from '../repos/repo-state'
import { mergeProjectCompatibilityForHostRepoChange } from '../repos/repo-catalog-identity'
import { applyProjectGroupDeleteCascade } from './project-group-removal-state'
import { captureWorkspaceChatDraftKeys } from '../slices/worktrees/teardown/removed-worktree-chat-drafts'
import { tearDownRemovedFolderWorkspace } from '../folder-workspaces/removed-folder-workspace-teardown'
import { getFolderWorkspaceHostId } from '../../../../shared/folder-workspace-execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace-scope'
import { isLedgerRemovalConflict } from '../repos/ledger-removal-conflict'
import { adoptFromEndpoint } from '../adopt-from-endpoint'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

function notifyProjectGroupOnOtherHost(): void {
  toast.error(
    translate('auto.store.slices.repos.moveToGroupOtherHost', 'Could not move project to group'),
    {
      description: translate(
        'auto.store.slices.repos.moveToGroupOtherHostDesc',
        'The computer this project runs on does not have this group. A project can only join groups saved on its own computer.'
      )
    }
  )
}

export function createProjectGroupMutationActions(
  set: Parameters<StateCreator<AppState>>[0],
  get: Parameters<StateCreator<AppState>>[1]
): Pick<
  RepoSlice,
  | 'createProjectGroup'
  | 'updateProjectGroup'
  | 'deleteProjectGroup'
  | 'deleteProjectGroupWithContainedProjects'
  | 'moveProjectToGroup'
> {
  return {
    createProjectGroup: async (name, hostId) => {
      try {
        // Why: a new group lands on the host of the project that seeds it, not the focused one.
        const target = ipcOrRuntimeTargetForHostId(hostId)
        if (!target) {
          return null
        }
        const { group } = await callRuntimeRpc<{ group: ProjectGroup }>(
          target,
          'projectGroup.create',
          { name, createdFrom: 'manual' },
          { timeoutMs: 15_000 }
        )
        const ownedGroup = adoptFromEndpoint(target, { kind: 'projectGroup', row: group })
        const ownerHostId = getProjectGroupHostId(ownedGroup)
        set((s) => {
          // An overlapping catalog refresh may have already inserted a newer copy.
          if (
            s.projectGroups.some(
              (existing) =>
                existing.id === ownedGroup.id && getProjectGroupHostId(existing) === ownerHostId
            )
          ) {
            return s
          }
          return {
            projectGroups: [...s.projectGroups, ownedGroup],
            folderWorkspacePathStatuses: {}
          }
        })
        return ownedGroup
      } catch (err) {
        console.error('Failed to create project group:', err)
        return null
      }
    },

    updateProjectGroup: async (groupId, updates, options) => {
      try {
        // Why: the sidebar lists groups from every host, so the mutation follows the group's owner, not the focused host.
        const ownerHostId = resolveProjectGroupOwnerHostId(get(), groupId, options?.hostId)
        const target = runtimeTargetForProjectGroupOwner(get(), groupId, options?.hostId)
        if (!target) {
          return false
        }
        const { group: updated } = await callRuntimeRpc<{ group: ProjectGroup | null }>(
          target,
          'projectGroup.update',
          { groupId, updates },
          { timeoutMs: 15_000 }
        )
        if (
          !updated ||
          (updates.rootProjectOrder !== undefined &&
            (updated.rootProjectOrder ?? null) !== updates.rootProjectOrder)
        ) {
          return false
        }
        const ownedGroup = adoptFromEndpoint(target, { kind: 'projectGroup', row: updated })
        set((s) => ({
          projectGroups: s.projectGroups.map((group) =>
            projectGroupMatchesOwnerHost(group, groupId, ownerHostId) ? ownedGroup : group
          ),
          folderWorkspacePathStatuses: {}
        }))
        return true
      } catch (err) {
        console.error('Failed to update project group:', err)
        return false
      }
    },

    deleteProjectGroup: async (groupId, options) => {
      try {
        // Why: deletion targets the group's owner host (see updateProjectGroup); focus may be elsewhere.
        const ownerHostId = resolveProjectGroupOwnerHostId(get(), groupId, options?.hostId)
        const target = runtimeTargetForProjectGroupOwner(get(), groupId, options?.hostId)
        if (!target) {
          return false
        }
        const deleteArgs = {
          groupId,
          ...(options?.expectedLedgers ? { expectedLedgers: options.expectedLedgers } : {}),
          ...(options?.removeContainedProjects !== undefined
            ? { removeContainedProjects: options.removeContainedProjects }
            : {})
        }
        // Why before the host call: its announcement can start a refresh that drops these rows and tabs.
        const before = get()
        const kept = new Set(
          applyProjectGroupDeleteCascade(before, groupId, ownerHostId).folderWorkspaces
        )
        const removedFolders = before.folderWorkspaces
          .filter((workspace) => !kept.has(workspace))
          .map((workspace) => ({
            id: workspace.id,
            chatDraftKeys: captureWorkspaceChatDraftKeys(before, [
              {
                workspaceId: folderWorkspaceKey(workspace.id),
                executionHostId: getFolderWorkspaceHostId(workspace, before.projectGroups)
              }
            ])
          }))
        const { deleted } = await callRuntimeRpc<{ deleted: boolean }>(
          target,
          'projectGroup.delete',
          deleteArgs,
          { timeoutMs: 15_000 }
        )
        if (!deleted) {
          return false
        }
        set((s) => applyProjectGroupDeleteCascade(s, groupId, ownerHostId))
        for (const { id, chatDraftKeys } of removedFolders) {
          await tearDownRemovedFolderWorkspace(get, id, chatDraftKeys)
        }
        return true
      } catch (err) {
        if (options?.expectedLedgers && isLedgerRemovalConflict(err)) {
          throw err
        }
        console.error('Failed to delete project group:', err)
        return false
      }
    },

    deleteProjectGroupWithContainedProjects: async (groupId, options) => {
      const ownerHostId = resolveProjectGroupOwnerHostId(get(), groupId, options.hostId)
      const targets = selectProjectGroupRemovalTargets(
        get().projectGroups,
        get().repos,
        groupId,
        ownerHostId
      )
      const requestedProjectIds = options.removeContainedProjects ? targets.projectIds : []
      if (!targets.groupExists) {
        return {
          status: 'missing-group',
          groupId,
          requestedProjectIds,
          removedProjectIds: [],
          failedProjectRemovals: []
        }
      }

      // Why: the runtime removes contained projects inside the ledger retention transaction, so
      // the preview the dialog showed and the rows that get detached stay in agreement; the loop
      // below is the renderer's own cleanup pass over rows the host already dropped.
      const deleted = await get().deleteProjectGroup(groupId, {
        hostId: ownerHostId ?? undefined,
        expectedLedgers: options.expectedLedgers,
        removeContainedProjects: options.removeContainedProjects
      })
      if (!deleted) {
        return {
          status: 'group-delete-failed',
          groupId,
          requestedProjectIds,
          removedProjectIds: [],
          failedProjectRemovals: []
        }
      }

      if (!options.removeContainedProjects) {
        return {
          status: 'deleted-group',
          groupId,
          requestedProjectIds,
          removedProjectIds: [],
          failedProjectRemovals: []
        }
      }

      const removedProjectIds: string[] = []
      const failedProjectRemovals: ProjectRemovalFailure[] = []
      // Why: members were captured before the cascade cleared membership; a same-id row on another
      // host outside the group must survive, so each member row is removed on its own host.
      const membersById = new Map<string, Repo[]>()
      for (const member of targets.projects) {
        const row = findRepoForHost(get().repos, member.id, { hostId: member.hostId })
        if (row) {
          membersById.set(member.id, [...(membersById.get(member.id) ?? []), row])
        }
      }
      for (const projectId of new Set(targets.projectIds)) {
        const members = membersById.get(projectId) ?? []
        // Why: an unstamped group already routes to the focused host, so only that host's member is removed.
        const focusedMember = ownerHostId
          ? null
          : findRepoForHost(members, projectId, { settings: get().settings })
        const removable = ownerHostId ? members : focusedMember ? [focusedMember] : []
        const removableHostIds = removable.map((row) => getRepoExecutionHostId(row))
        for (const hostId of removableHostIds) {
          try {
            await get().removeProject(projectId, { hostId })
          } catch (err) {
            console.error('Failed to remove contained project:', err)
          }
        }
        // Why: an ambiguous unstamped member with no focused-host row was left in place, so it counts as remaining.
        const stillExists =
          (members.length > 0 && removableHostIds.length === 0) ||
          removableHostIds.some((hostId) =>
            get().repos.some((repo) => repoMatchesHostIdentity(repo, projectId, hostId))
          )
        if (stillExists) {
          failedProjectRemovals.push({
            projectId,
            reason: 'Project remained in Quirky after removeProject completed.'
          })
        } else {
          removedProjectIds.push(projectId)
        }
      }

      return {
        status: 'deleted-group',
        groupId,
        requestedProjectIds,
        removedProjectIds,
        failedProjectRemovals
      }
    },

    moveProjectToGroup: async (project, groupId, order) => {
      try {
        const repo = get().repos.find((candidate) => isSameRepoRow(candidate, project))
        const repoHostId = repo ? getRepoExecutionHostId(repo) : null
        const target = repoHostId ? ipcOrRuntimeTargetForHostId(repoHostId) : null
        if (!repo || !repoHostId || !target) {
          return false
        }
        if (groupId && !isProjectGroupJoinableFromCatalog(get().projectGroups, groupId, target)) {
          notifyProjectGroupOnOtherHost()
          return false
        }
        const { repo: moved } = await callRuntimeRpc<{ repo: Repo | null }>(
          target,
          'projectGroup.moveProject',
          {
            repo: repo.id,
            groupId,
            order,
            // Why connectionId: a server's own twins differ only by their SSH target there.
            connectionId: repo.connectionId ?? null,
            ...(target.kind === 'local' ? { repoHostId } : {})
          },
          { timeoutMs: 15_000 }
        )
        if (!moved) {
          return false
        }
        const ownedMoved = adoptFromEndpoint(target, { kind: 'repo', row: moved })
        const movedHostId = getRepoExecutionHostId(ownedMoved)
        set((s) => {
          const nextRepos = s.repos.map((candidate) =>
            isSameRepoRow(candidate, repo) ? ownedMoved : candidate
          )
          return {
            repos: nextRepos,
            ...mergeProjectCompatibilityForHostRepoChange({
              previous: { projects: s.projects, projectHostSetups: s.projectHostSetups },
              nextRepos,
              hostId: movedHostId
            }),
            folderWorkspacePathStatuses: {}
          }
        })
        // Why: hosts store an unknown group id as "no group" and still return the row (#13699).
        if (groupId && (moved.projectGroupId ?? null) !== groupId) {
          notifyProjectGroupOnOtherHost()
          return false
        }
        return true
      } catch (err) {
        console.error('Failed to move repo to group:', err)
        return false
      }
    }
  }
}
