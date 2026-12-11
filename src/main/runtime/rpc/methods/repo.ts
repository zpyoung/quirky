import { z } from 'zod'
import { FOLDER_ARCHIVE_REVIEW_VERSION } from '../../../../shared/rpc-contract/folder-archive-review'
import { defineMethod } from '../core'
import { PROJECT_RUNTIME_METHODS } from './project-runtime-rpc-methods'
import { FOLDER_WORKSPACE_METHODS } from './folder-workspace'
import { REPO_CLONE_CANCELLATION_METHODS } from './repo-clone-cancellation'
import {
  includesQualifiedSearchRefs,
  projectRepoSearchRefsForClient
} from './repo-search-ref-projection'
import {
  RepoHooksCheck,
  RepoSelector,
  RepoShow
} from '../../../../shared/rpc-contract/github-repo-target-params'
import { hostQualifiedRepoSelector } from '../../runtime-repo-selector'
import {
  projectRepoResultVisibilityForClient,
  projectRepoVisibilityForClient
} from '../repo-visibility-projection'
import {
  ProjectGroupCreate,
  ProjectGroupImportNested,
  ProjectGroupMoveProject,
  ProjectGroupScanNested,
  ProjectGroupSelector,
  ProjectGroupUpdate,
  RepoClone,
  RepoCreate,
  RepoIssueCommandWrite,
  RepoPath,
  RepoReorder,
  RepoSearchRefs,
  RepoSetBaseRef,
  RepoSparsePresetRemove,
  RepoSparsePresetSave,
  RepoUpdate
} from '../../../../shared/rpc-contract/repo-params'
import { RepoAddRemote } from '../../../../shared/rpc-contract/ssh-params'

const ExpectedLedgers = z.object({
  expectedLedgers: z
    .array(
      z
        .object({
          ledgerId: z.string().min(1).max(256),
          revision: z.number().int().safe().positive()
        })
        .strict()
    )
    .max(10_000)
    .optional()
})

export const REPO_METHODS = [
  defineMethod({
    name: 'repo.list',
    permission: 'workspace',
    params: null,
    handler: (_params, context) => {
      context.runtime.enrichMissingRepoGitRemoteIdentities?.()
      return {
        repos: context.runtime
          .listVisibleRepos()
          .map((repo) => projectRepoVisibilityForClient(repo, context))
      }
    }
  }),
  ...PROJECT_RUNTIME_METHODS,
  defineMethod({
    name: 'projectGroup.list',
    permission: 'workspace',
    params: null,
    handler: (_params, { runtime, clientKind }) => {
      const groups = runtime.listVisibleProjectGroups()
      return {
        groups:
          clientKind === 'mobile'
            ? groups.map((group) =>
                group.folderScripts?.archive
                  ? { ...group, folderScripts: { setup: group.folderScripts.setup, archive: '' } }
                  : group
              )
            : groups,
        supportsFolderScripts: true as const,
        ...(clientKind !== 'mobile'
          ? { folderArchiveReviewVersion: FOLDER_ARCHIVE_REVIEW_VERSION }
          : {})
      }
    }
  }),
  defineMethod({
    name: 'projectGroup.create',
    permission: 'workspace',
    params: ProjectGroupCreate,
    handler: async (params, { runtime }) => ({
      group: await runtime.createProjectGroup(params)
    })
  }),
  defineMethod({
    name: 'projectGroup.update',
    permission: 'workspace',
    params: ProjectGroupUpdate,
    handler: async (params, { runtime }) => ({
      group: await runtime.updateProjectGroup(params.groupId, params.updates)
    })
  }),
  defineMethod({
    name: 'projectGroup.delete',
    permission: 'workspace',
    params: ProjectGroupSelector.merge(
      ExpectedLedgers.extend({ removeContainedProjects: z.boolean().optional() })
    ),
    handler: async (params, { runtime }) =>
      runtime.deleteProjectGroup(params.groupId, {
        expectedLedgers: params.expectedLedgers,
        removeContainedProjects: params.removeContainedProjects
      })
  }),
  defineMethod({
    name: 'projectGroup.moveProject',
    permission: 'workspace',
    params: ProjectGroupMoveProject,
    handler: async (params, context) => ({
      repo: projectRepoVisibilityForClient(
        await context.runtime.moveProjectToGroup(
          params.repo,
          params.groupId ?? null,
          params.order,
          params.connectionId
        ),
        context
      )
    })
  }),
  ...FOLDER_WORKSPACE_METHODS,
  defineMethod({
    name: 'projectGroup.scanNested',
    permission: 'workspace',
    params: ProjectGroupScanNested,
    handler: async (params, { runtime }) => runtime.scanNestedRepos(params.path)
  }),
  defineMethod({
    name: 'projectGroup.importNested',
    permission: 'workspace',
    params: ProjectGroupImportNested,
    handler: async (params, { runtime }) => runtime.importNestedRepos(params)
  }),
  defineMethod({
    name: 'repo.sparsePresets',
    permission: 'workspace',
    params: RepoSelector,
    handler: async (params, { runtime }) => ({
      presets: await runtime.listSparsePresets(params.repo)
    })
  }),
  defineMethod({
    name: 'repo.saveSparsePreset',
    permission: 'workspace',
    params: RepoSparsePresetSave,
    handler: async (params, { runtime }) => ({
      preset: await runtime.saveSparsePreset(params.repo, {
        ...(params.id ? { id: params.id } : {}),
        name: params.name,
        directories: params.directories
      })
    })
  }),
  defineMethod({
    name: 'repo.removeSparsePreset',
    permission: 'workspace',
    params: RepoSparsePresetRemove,
    handler: async (params, { runtime }) => {
      await runtime.removeSparsePreset(params.repo, params.presetId)
      return { removed: true }
    }
  }),
  defineMethod({
    name: 'repo.add',
    permission: 'workspace',
    params: RepoPath,
    handler: async (params, context) => ({
      repo: projectRepoVisibilityForClient(
        await context.runtime.addRepo(params.path, params.kind, undefined, params.displayName),
        context
      )
    })
  }),
  // Why a new method, not a field on repo.add: an old host would strip the field and register the
  // path on itself instead of on its SSH target. Gated by ssh.target-management.v1.
  defineMethod({
    name: 'repo.addRemote',
    permission: 'workspace',
    params: RepoAddRemote,
    handler: async (params, context) => ({
      repo: projectRepoVisibilityForClient(await context.runtime.addSshRepo(params), context)
    })
  }),
  defineMethod({
    name: 'repo.create',
    permission: 'workspace',
    params: RepoCreate,
    handler: async (params, context) =>
      projectRepoResultVisibilityForClient(
        await context.runtime.createRepo(params.parentPath, params.name, params.kind),
        context
      )
  }),
  // Older hosts answer method_not_found; clients then fall back to <host home>/quirky/projects.
  defineMethod({
    name: 'repo.defaultCreateParent',
    permission: 'workspace',
    params: null,
    handler: (_params, { runtime }) => ({ parentPath: runtime.getDefaultCreateProjectParent() })
  }),
  defineMethod({
    name: 'repo.gitAvailable',
    permission: 'workspace',
    params: null,
    handler: async (_params, { runtime }) => ({ available: await runtime.isGitAvailable() })
  }),
  defineMethod({
    name: 'repo.clone',
    permission: 'workspace',
    params: RepoClone,
    handler: async (params, context) => ({
      repo: projectRepoVisibilityForClient(
        await context.runtime.cloneRepo(params.url, params.destination),
        context
      )
    })
  }),
  ...REPO_CLONE_CANCELLATION_METHODS,
  defineMethod({
    name: 'repo.show',
    permission: 'workspace',
    params: RepoShow,
    handler: async (params, context) => ({
      repo: projectRepoVisibilityForClient(
        await context.runtime.showRepo(hostQualifiedRepoSelector(params.repo, params.repoHostId)),
        context
      )
    })
  }),
  defineMethod({
    name: 'repo.update',
    permission: 'workspace',
    params: RepoUpdate,
    handler: async (params, context) => ({
      repo: projectRepoVisibilityForClient(
        await context.runtime.updateRepo(
          params.repo,
          params.updates as Parameters<typeof context.runtime.updateRepo>[1]
        ),
        context
      )
    })
  }),
  defineMethod({
    name: 'repo.rm',
    permission: 'workspace',
    params: RepoSelector.merge(ExpectedLedgers),
    handler: async (params, { runtime }) =>
      runtime.removeProject(params.repo, { expectedLedgers: params.expectedLedgers })
  }),
  defineMethod({
    name: 'repo.reorder',
    permission: 'workspace',
    params: RepoReorder,
    handler: async (params, { runtime }) => runtime.reorderRepos(params.orderedIds)
  }),
  defineMethod({
    name: 'repo.setBaseRef',
    permission: 'workspace',
    params: RepoSetBaseRef,
    handler: async (params, context) => ({
      repo: projectRepoVisibilityForClient(
        await context.runtime.setRepoBaseRef(params.repo, params.ref),
        context
      )
    })
  }),
  defineMethod({
    name: 'repo.baseRefDefault',
    permission: 'workspace',
    params: RepoSelector,
    handler: async (params, { runtime }) => runtime.getRepoBaseRefDefault(params.repo)
  }),
  defineMethod({
    name: 'repo.searchRefs',
    permission: 'workspace',
    params: RepoSearchRefs,
    handler: async (params, { runtime, clientCapabilities }) =>
      projectRepoSearchRefsForClient(
        await runtime.searchRepoRefs(
          params.repo,
          params.query,
          params.limit,
          includesQualifiedSearchRefs(clientCapabilities)
        ),
        clientCapabilities
      )
  }),
  defineMethod({
    name: 'repo.hooks',
    permission: 'workspace',
    params: RepoSelector,
    handler: async (params, { runtime, clientKind }) => {
      const result = await runtime.getRepoHooks(params.repo)
      if (clientKind !== 'mobile' || result.archiveReview?.kind !== 'folder') {
        return result
      }
      const { archiveReview: _review, hooks, ...setup } = result
      if (!hooks) {
        return { ...setup, hooks }
      }
      const { archive: _archive, ...scripts } = hooks.scripts
      return { ...setup, hooks: { ...hooks, scripts } }
    }
  }),
  defineMethod({
    name: 'repo.hooksCheck',
    permission: 'workspace',
    params: RepoHooksCheck,
    handler: async (params, { runtime }) => runtime.checkRepoHooks(params.repo, params.setupBaseRef)
  }),
  defineMethod({
    name: 'repo.setupScriptImports',
    permission: 'workspace',
    params: RepoSelector,
    handler: async (params, { runtime }) => runtime.inspectRepoSetupScriptImports(params.repo)
  }),
  defineMethod({
    name: 'repo.issueCommandRead',
    permission: 'workspace',
    params: RepoSelector,
    handler: async (params, { runtime }) => runtime.readRepoIssueCommand(params.repo)
  }),
  defineMethod({
    name: 'repo.issueCommandWrite',
    permission: 'workspace',
    params: RepoIssueCommandWrite,
    handler: async (params, { runtime }) =>
      runtime.writeRepoIssueCommand(params.repo, params.content)
  })
]
