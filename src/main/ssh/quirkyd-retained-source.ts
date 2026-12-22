/**
 * A converted host's source rows: an earlier build moved them to the host's managed server and kept
 * them on this desktop. They stay on disk and hidden, because the server lists its own copy. A row
 * no move took is not on the server, so it stays listed. Nothing here deletes any of them.
 */
import { getAppEnvironment } from '../../shared/app-environment'
import { getRepoExecutionHostId, parseExecutionHostId } from '../../shared/execution-host'
import type { FolderWorkspace } from '../../shared/folder-workspace-types'
import type { ProjectGroup } from '../../shared/project-group-types'
import type { ProjectHostSetup } from '../../shared/project-types'
import type { Repo } from '../../shared/repo-types'
import { listEnvironments } from '../../shared/runtime-environment-store'
import { getQuirkydSshDeployment } from '../../shared/runtime-environments'
import type { SshTarget } from '../../shared/ssh-types'
import type { Store } from '../persistence'
import {
  quirkydSourceFolderWorkspaceIds,
  projectGroupBelongsToQuirkydSource,
  repoBelongsToQuirkydSource
} from '../persistence/migrating-quirkyd-catalog/quirkyd-source-ownership'
import {
  isCommittedQuirkydMigration,
  listQuirkydMigrationCutoverChainForTarget
} from './quirkyd-migration-cutover-journal'
import {
  withoutWslMovedFolderWorkspaces,
  withoutWslMovedRepos
} from '../persistence/moving-wsl-projects/wsl-move-scope-guard'

export const appUserDataPath = (): string => getAppEnvironment().getPath('userData')

type CatalogStore = Pick<Store, 'getFolderWorkspaces' | 'getProjectGroups' | 'getRepos'>
type TargetStore = Pick<Store, 'getSshTargets' | 'updateSshTarget'>

type HiddenSource = {
  targetId: string
  took: (kind: 'repository' | 'folderWorkspace', id: string) => boolean
}

/**
 * The host's hidden source, or null while its rows all show: an unfinished move leaves this desktop
 * in charge, and a fence no journal explains (an empty host's deploy) owns no rows here.
 */
function hiddenSource(
  userDataPath: string,
  target: Pick<SshTarget, 'id' | 'quirkydFence'>
): HiddenSource | null {
  if (!target.quirkydFence) {
    return null
  }
  try {
    const committed = listQuirkydMigrationCutoverChainForTarget(userDataPath, target.id).filter(
      isCommittedQuirkydMigration
    )
    if (committed.length === 0) {
      return null
    }
    const taken = {
      repository: new Set(
        committed.flatMap((cutover) => [
          ...cutover.manifest.payload.repositories.map((row) => row.id),
          ...(cutover.linkedRepositoryIds ?? []),
          ...(cutover.keptRepositoryIds ?? [])
        ])
      ),
      folderWorkspace: new Set(
        committed.flatMap((cutover) => [
          ...cutover.manifest.payload.folderWorkspaces.map((row) => row.id),
          ...(cutover.linkedFolderWorkspaceIds ?? []),
          ...(cutover.keptFolderWorkspaceIds ?? [])
        ])
      )
    }
    return { targetId: target.id, took: (kind, id) => taken[kind].has(id) }
  } catch {
    // An unreadable journal can't say which rows moved, so none may show as this desktop's own.
    return { targetId: target.id, took: () => true }
  }
}

/** `getUserDataPath` is read only once a host is fenced, so unfenced lists never touch the journal. */
function hiddenSources(
  getUserDataPath: () => string,
  targets: readonly SshTarget[]
): HiddenSource[] {
  return targets.flatMap((target) => {
    const hidden = target.quirkydFence ? hiddenSource(getUserDataPath(), target) : null
    return hidden ? [hidden] : []
  })
}

export function hiddenRetainedSourceTargetIds(
  getUserDataPath: () => string,
  targets: readonly SshTarget[]
): string[] {
  return hiddenSources(getUserDataPath, targets).map((source) => source.targetId)
}

/** A fenced host is served by its managed server, so its `ssh:` session partition never changes. */
export function isFrozenQuirkydSourceSessionPartition(
  store: Pick<Store, 'getSshTarget'>,
  hostId: string | null | undefined
): boolean {
  const parsed = parseExecutionHostId(hostId)
  return parsed?.kind === 'ssh' && store.getSshTarget(parsed.targetId)?.quirkydFence !== undefined
}

export function visibleRepos(
  store: CatalogStore & Pick<Store, 'getSshTargets'>,
  getUserDataPath = appUserDataPath
): Repo[] {
  return reposShownWith(store.getRepos(), hiddenSources(getUserDataPath, store.getSshTargets()))
}

function reposShownWith(allRepos: Repo[], hidden: readonly HiddenSource[]): Repo[] {
  const repos = withoutWslMovedRepos(allRepos)
  if (hidden.length === 0) {
    return repos
  }
  return repos.filter(
    (repo) =>
      !hidden.some(
        (source) =>
          source.took('repository', repo.id) && repoBelongsToQuirkydSource(repo, source.targetId)
      )
  )
}

/** Hides only groups the host owns; a local group holding one of its projects stays. */
export function visibleProjectGroups(
  store: Pick<Store, 'getProjectGroups' | 'getSshTargets'>,
  getUserDataPath = appUserDataPath
): ProjectGroup[] {
  const hidden = hiddenSources(getUserDataPath, store.getSshTargets())
  const groups = store.getProjectGroups()
  if (hidden.length === 0) {
    return groups
  }
  return groups.filter(
    (group) => !hidden.some((source) => projectGroupBelongsToQuirkydSource(group, source.targetId))
  )
}

export function visibleFolderWorkspaces(
  store: CatalogStore & Pick<Store, 'getSshTargets'>,
  getUserDataPath = appUserDataPath
): FolderWorkspace[] {
  const hidden = hiddenSources(getUserDataPath, store.getSshTargets())
  const folderWorkspaces = withoutWslMovedFolderWorkspaces(store.getFolderWorkspaces())
  if (hidden.length === 0) {
    return folderWorkspaces
  }
  const state = {
    repos: store.getRepos(),
    projectGroups: store.getProjectGroups(),
    folderWorkspaces
  }
  const hiddenIds = new Set(
    hidden.flatMap((source) =>
      [...quirkydSourceFolderWorkspaceIds(state, source.targetId)].filter((id) =>
        source.took('folderWorkspace', id)
      )
    )
  )
  return folderWorkspaces.filter((workspace) => !hiddenIds.has(workspace.id))
}

/**
 * A setup is listed only while its repo row is: the server that took a hidden row lists its own
 * setup under the same id, so leaking ours shows every moved project's host twice (#30859).
 */
export function visibleProjectHostSetups(
  store: CatalogStore & Pick<Store, 'getProjectHostSetups' | 'getSshTargets'>,
  getUserDataPath = appUserDataPath
): ProjectHostSetup[] {
  const setups = store.getProjectHostSetups()
  if (setups.length === 0) {
    return setups
  }
  const hidden = hiddenSources(getUserDataPath, store.getSshTargets())
  const allRepos = store.getRepos()
  const shownRepos = reposShownWith(allRepos, hidden)
  if (hidden.length === 0 && shownRepos.length === allRepos.length) {
    return setups
  }
  const rowKey = (hostId: string, repoId: string): string => `${hostId}\0${repoId}`
  const shownKeys = new Set(shownRepos.map((repo) => rowKey(getRepoExecutionHostId(repo), repo.id)))
  const hiddenKeys = new Set(
    allRepos
      .map((repo) => rowKey(getRepoExecutionHostId(repo), repo.id))
      .filter((key) => !shownKeys.has(key))
  )
  return setups.filter((setup) => {
    const key = rowKey(setup.hostId, setup.repoId)
    if (setup.repoId && (hiddenKeys.has(key) || shownKeys.has(key))) {
      return shownKeys.has(key)
    }
    // Repo-less placeholders have no row to follow, so the hidden host decides for them.
    const host = parseExecutionHostId(setup.hostId)
    return !(host?.kind === 'ssh' && hidden.some((source) => source.targetId === host.targetId))
  })
}

/**
 * Startup pass: restore a fence the profile lost from the registered managed server. Never throws;
 * a failed pass changes nothing.
 */
export function reconcileManagedQuirkydSshTargets(userDataPath: string, store: TargetStore): void {
  try {
    const targets = new Map(store.getSshTargets().map((target) => [target.id, target]))
    for (const environment of listEnvironments(userDataPath)) {
      const deployment = getQuirkydSshDeployment(environment)
      const target = deployment ? targets.get(deployment.sshTargetId) : undefined
      // Why generation-bound: a host re-created under the same id is a different registration.
      if (target && !target.quirkydFence && target.generation === deployment?.sshTargetGeneration) {
        store.updateSshTarget(target.id, { quirkydFence: { environmentId: environment.id } })
      }
    }
  } catch (error) {
    console.warn('[ssh] Could not reconcile managed Quirky server hosts:', error)
  }
}
