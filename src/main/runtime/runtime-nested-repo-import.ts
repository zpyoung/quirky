import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { DEFAULT_REPO_BADGE_COLOR } from '../../shared/constants'
import { normalizeRuntimePathForComparison } from '../../shared/cross-platform-path'
import type {
  NestedRepoScanResult,
  ProjectGroupImportMode,
  ProjectGroupImportResult
} from '../../shared/project-group-types'
import type { Repo } from '../../shared/repo-types'
import {
  getRepoExecutionHostId,
  getSshTargetIdForExecutionHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host'
import { getRepoName, inspectGitRepoAccessAsync } from '../git/repo'
import { scanNestedRepos } from '../project-groups/nested-repo-discovery'
import {
  createNestedProjectGroupResolver,
  resolveNestedRepoSelection
} from '../project-groups/nested-repo-import'
import { createNestedRepoImportTargetResolver } from '../project-groups/nested-repo-import-target'
import { resolveCreatePathAlias } from '../worktree-create-in-flight'
import { getCompletedNestedRepoScan } from '../project-groups/completed-nested-repo-scans'
import { detectRepoIconAndUpstream } from '../repo-icon-autodetect'
import { prepareLocalWorktreeRootForRepo } from '../worktree-root-preparation'
import { invalidateAuthorizedRootsCache } from '../ipc/registered-worktree-roots-cache'
import type { RuntimeStore } from './runtime-store-contract'

type RuntimeNestedRepoImportDependencies = {
  getStore: () => RuntimeStore | null
  invalidateResolvedWorktrees: () => void
  invalidateWorktreeScan: (repoId: string) => void
  notifyReposChanged: () => void
}

function sanitizeImportError(fallback: string, error: unknown): string {
  console.warn(`[project-groups] ${fallback}`, error)
  return 'Repository could not be imported'
}

export class RuntimeNestedRepoImport {
  constructor(private readonly deps: RuntimeNestedRepoImportDependencies) {}

  async scan(path: string): Promise<NestedRepoScanResult> {
    if (!isAbsolute(path)) {
      throw new Error('Project path must be an absolute path')
    }
    return scanNestedRepos({ path, options: { timeoutMs: 15_000 } })
  }

  async import(args: {
    parentPath: string
    groupName: string
    projectPaths: string[]
    mode: ProjectGroupImportMode
    scanId?: string
    connectionId?: string
  }): Promise<ProjectGroupImportResult> {
    const store = this.deps.getStore()
    if (!store?.createProjectGroup || !store.moveProjectToGroup) {
      throw new Error('runtime_unavailable')
    }
    // Why: this process serves no SSH target, so its paths must never be read with local git.
    if (args.connectionId) {
      throw new Error('ssh_connection_unavailable')
    }
    if (!isAbsolute(args.parentPath)) {
      throw new Error('Project path must be an absolute path')
    }
    const scan =
      getCompletedNestedRepoScan(args.scanId, args.parentPath) ??
      (await scanNestedRepos({ path: args.parentPath, options: { timeoutMs: 15_000 } }))
    const selection = resolveNestedRepoSelection({ scan, projectPaths: args.projectPaths })
    const groupResolver = createNestedProjectGroupResolver({
      parentPath: scan.selectedPath,
      groupName: args.groupName,
      mode: args.mode,
      connectionId: null,
      repoPaths: selection.selectedPaths,
      createGroup: (input) => store.createProjectGroup!(input)
    })
    const results: ProjectGroupImportResult['projects'] = selection.rejectedPaths.map(
      (repoPath) => ({
        path: repoPath,
        status: 'failed',
        error: 'Repository was not found in the nested repo scan result'
      })
    )
    const importedProjectIdsByRepoPath = new Map<string, string>()
    const importTargetResolver = createNestedRepoImportTargetResolver()
    for (const [projectGroupOrder, repoPath] of selection.selectedPaths.entries()) {
      try {
        const gitAccess = await inspectGitRepoAccessAsync(repoPath)
        if (gitAccess.ownershipError) {
          results.push({ path: repoPath, status: 'failed', error: gitAccess.ownershipError })
          continue
        }
        if (!gitAccess.isRepo) {
          results.push({ path: repoPath, status: 'failed', error: 'Not a valid git repository' })
          continue
        }
        const importRepoPath = await importTargetResolver.resolveLocal(repoPath)
        const normalizedImportRepoPath = normalizeRuntimePathForComparison(importRepoPath)
        const canonicalPath = normalizeRuntimePathForComparison(
          await resolveCreatePathAlias(importRepoPath)
        )
        const alreadyImportedProjectId = importedProjectIdsByRepoPath.get(normalizedImportRepoPath)
        if (alreadyImportedProjectId) {
          results.push({
            path: repoPath,
            projectId: alreadyImportedProjectId,
            status: 'already-known'
          })
          continue
        }
        // Why not SSH: an SSH row can sit at the same path, and this import adds native rows. A
        // paired host stamps its native rows `runtime:<env>`, so those still match.
        const existing = store.getRepos().find((repo) => {
          const pathKey = normalizeRuntimePathForComparison(repo.path)
          return (
            getSshTargetIdForExecutionHost(getRepoExecutionHostId(repo)) === null &&
            (pathKey === normalizedImportRepoPath || pathKey === canonicalPath)
          )
        })
        const group = groupResolver.getGroupForRepo(repoPath)
        if (existing) {
          if (group) {
            store.moveProjectToGroup(existing, group.id, projectGroupOrder)
          }
          importedProjectIdsByRepoPath.set(normalizedImportRepoPath, existing.id)
          results.push({ path: repoPath, projectId: existing.id, status: 'already-known' })
          continue
        }
        const detected = await detectRepoIconAndUpstream({
          repoPath: importRepoPath,
          kind: 'git',
          executionHostId: LOCAL_EXECUTION_HOST_ID
        })
        const repo: Repo = {
          id: randomUUID(),
          path: importRepoPath,
          displayName: getRepoName(importRepoPath),
          badgeColor: DEFAULT_REPO_BADGE_COLOR,
          ...detected,
          addedAt: Date.now(),
          kind: 'git',
          externalWorktreeVisibilityLegacy: false,
          projectHostSetupMethod: 'imported-existing-folder',
          ...(group ? { projectGroupId: group.id, projectGroupOrder } : {})
        }
        store.addRepo(repo)
        await prepareLocalWorktreeRootForRepo(store, repo)
        importedProjectIdsByRepoPath.set(normalizedImportRepoPath, repo.id)
        results.push({ path: repoPath, projectId: repo.id, status: 'imported' })
      } catch (error) {
        results.push({
          path: repoPath,
          status: 'failed',
          error: sanitizeImportError('Failed to import nested repository in runtime', error)
        })
      }
    }
    const importedCount = results.filter((entry) => entry.status === 'imported').length
    const alreadyKnownCount = results.filter((entry) => entry.status === 'already-known').length
    const failedCount = results.filter((entry) => entry.status === 'failed').length
    if (importedCount + alreadyKnownCount === 0) {
      for (const group of groupResolver.getCreatedGroups().toReversed()) {
        store.deleteProjectGroup?.(group.id)
      }
    }
    invalidateAuthorizedRootsCache()
    this.deps.invalidateResolvedWorktrees()
    for (const project of results) {
      if (project.projectId) {
        this.deps.invalidateWorktreeScan(project.projectId)
      }
    }
    this.deps.notifyReposChanged()
    const rootGroup = groupResolver.getRootGroup()
    return {
      ...(rootGroup && importedCount + alreadyKnownCount > 0 ? { group: rootGroup } : {}),
      projects: results,
      importedCount,
      alreadyKnownCount,
      failedCount
    }
  }
}
