import type { Repo } from '../../../shared/repo-types'
import { getRepoExecutionHostId } from '../../../shared/execution-host'
import { getDefaultRepoHookSettings } from '../../../shared/constants'
import { isFolderRepo } from '../../../shared/repo-kind'
import { sanitizeRepoIcon } from '../../../shared/repo-icon'
import { normalizeGhAccountBinding } from '../../../shared/github/account-binding'
import { normalizeJiraProjectReference } from '../../../shared/jira-project-reference'
import { normalizeRepoSourceControlAiOverrides } from '../../../shared/source-control-ai'
import { normalizeRepoWorkspaceCleanupPolicy } from '../../../shared/workspace-cleanup-policy'
import { sanitizeRepositoryHomepages } from '../../../shared/repository-homepages'
import {
  sanitizeForkSyncMode,
  sanitizeGitRemoteIdentity,
  sanitizeRepoProjectHostSetupMethod,
  sanitizeRepoUpstream
} from './repo-sanitization'
import {
  normalizeCustomWorktreeVisibilitySources,
  normalizeWorktreeVisibilitySourcePreferences
} from '../../../shared/worktree/visibility-sources'

/**
 * Cache key for a repo's resolved git username. Host-scoped because the same checkout path can exist
 * on local, SSH, and runtime hosts with different `user.name`, and a path-only key hydrates one
 * host's username onto another (wrong `git-username` branch prefix).
 */
export function repoGitUsernameCacheKey(
  repo: Pick<Repo, 'path' | 'connectionId' | 'executionHostId'>
): string {
  return `${getRepoExecutionHostId(repo)}\u0000${repo.path}`
}

export function hydrateRepo(repo: Repo, gitUsernameCache: ReadonlyMap<string, string>): Repo {
  const {
    folderUpgradeGitRootPath,
    repoIcon: rawRepoIcon,
    upstream: rawUpstream,
    gitRemoteIdentity: rawGitRemoteIdentity,
    repositoryHomepages: rawRepositoryHomepages,
    sourceControlAi: rawSourceControlAi,
    workspaceCleanupPolicy: rawWorkspaceCleanupPolicy,
    projectHostSetupMethod: rawProjectHostSetupMethod,
    forkSyncMode: rawForkSyncMode,
    ghAccount: rawGhAccount,
    defaultJiraProject: rawDefaultJiraProject,
    customWorktreeVisibilitySources: rawCustomWorktreeVisibilitySources,
    worktreeVisibilitySourcePreferences: rawWorktreeVisibilitySourcePreferences,
    ...repoWithoutIcon
  } = repo
  const repoIcon = sanitizeRepoIcon(rawRepoIcon)
  const upstream = sanitizeRepoUpstream(rawUpstream)
  const gitRemoteIdentity = sanitizeGitRemoteIdentity(rawGitRemoteIdentity)
  const isFolder = isFolderRepo(repo)
  const repositoryHomepages = isFolder
    ? undefined
    : sanitizeRepositoryHomepages(rawRepositoryHomepages)
  const sourceControlAi = normalizeRepoSourceControlAiOverrides(rawSourceControlAi)
  const workspaceCleanupPolicy = normalizeRepoWorkspaceCleanupPolicy(rawWorkspaceCleanupPolicy)
  const projectHostSetupMethod = sanitizeRepoProjectHostSetupMethod(rawProjectHostSetupMethod)
  const forkSyncMode = sanitizeForkSyncMode(rawForkSyncMode)
  const ghAccount = normalizeGhAccountBinding(rawGhAccount)
  const defaultJiraProject = normalizeJiraProjectReference(rawDefaultJiraProject)
  const customWorktreeVisibilitySources = normalizeCustomWorktreeVisibilitySources(
    rawCustomWorktreeVisibilitySources
  )
  const worktreeVisibilitySourcePreferences = normalizeWorktreeVisibilitySourcePreferences(
    rawWorktreeVisibilitySourcePreferences
  )
  // Why: never spawn git/gh username resolution in hydration — a stuck probe froze startup for minutes (issue #7225); read only cache/persisted value.
  const gitUsername = isFolder
    ? ''
    : (gitUsernameCache.get(repoGitUsernameCacheKey(repo)) ?? repo.gitUsername ?? '')

  return {
    ...repoWithoutIcon,
    ...(typeof folderUpgradeGitRootPath === 'string' && folderUpgradeGitRootPath
      ? { folderUpgradeGitRootPath }
      : {}),
    ...(repoIcon !== undefined ? { repoIcon } : {}),
    ...(upstream !== undefined ? { upstream } : {}),
    ...(gitRemoteIdentity !== undefined ? { gitRemoteIdentity } : {}),
    ...(repositoryHomepages !== undefined ? { repositoryHomepages } : {}),
    ...(sourceControlAi !== undefined ? { sourceControlAi } : {}),
    ...(workspaceCleanupPolicy !== undefined ? { workspaceCleanupPolicy } : {}),
    ...(projectHostSetupMethod !== undefined ? { projectHostSetupMethod } : {}),
    ...(forkSyncMode !== undefined ? { forkSyncMode } : {}),
    ...(ghAccount ? { ghAccount } : {}),
    ...(defaultJiraProject !== undefined ? { defaultJiraProject } : {}),
    ...(customWorktreeVisibilitySources !== undefined ? { customWorktreeVisibilitySources } : {}),
    ...(worktreeVisibilitySourcePreferences !== undefined
      ? { worktreeVisibilitySourcePreferences }
      : {}),
    kind: isFolder ? 'folder' : 'git',
    gitUsername,
    hookSettings: {
      ...getDefaultRepoHookSettings(),
      ...repo.hookSettings,
      scripts: {
        ...getDefaultRepoHookSettings().scripts,
        ...repo.hookSettings?.scripts
      }
    }
  }
}
