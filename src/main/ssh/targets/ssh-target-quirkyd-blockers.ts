/** What stops an SSH target being claimed for a managed server or for SSH access. */
import type { FolderWorkspace } from '../../../shared/folder-workspace-types'
import type { Repo } from '../../../shared/repo-types'
import type { SavedPortForward } from '../../../shared/ssh-types'
import { dependentStateMessage } from './ssh-target-quirkyd-dependents'

export type QuirkydTargetDependencyKind =
  | 'terminal-lease'
  | 'workspace-session'
  | 'worktree-metadata'
  | 'automation'

export type QuirkydTargetDependency = {
  kind: QuirkydTargetDependencyKind
  count: number
  /** A bounded sample of what holds the reference, so the user can find and clear it. */
  names?: string[]
}

export type QuirkydTargetBlocker =
  | { code: 'quirkyd_migration_target_not_found' }
  | {
      code: 'quirkyd_migration_target_owned'
      holder:
        | { kind: 'runtime'; runtimeId: string }
        | { kind: 'managed-server'; environmentId: string }
    }
  /** Owned by the asking environment, but no durable record of why. */
  | { code: 'quirkyd_migration_owner_unrecorded' }
  | {
      code: 'quirkyd_migration_direct_ssh_repositories'
      repositories: Pick<Repo, 'id' | 'path' | 'displayName' | 'kind'>[]
    }
  | {
      code: 'quirkyd_migration_direct_ssh_folder_workspaces'
      folderWorkspaces: Pick<FolderWorkspace, 'id' | 'name' | 'folderPath'>[]
    }
  | { code: 'quirkyd_migration_saved_port_forwards'; portForwards: SavedPortForward[] }
  | { code: 'quirkyd_migration_dependent_state'; dependencies: QuirkydTargetDependency[] }
  | { code: 'quirkyd_migration_dependency_unverifiable'; sources: QuirkydTargetDependencyKind[] }

export type QuirkydTargetPreflight = {
  targetId: string
  targetLabel: string | null
  claimable: boolean
  blockers: QuirkydTargetBlocker[]
}

/**
 * Whether setting up the host's server must wait. Port forwards, leases and saved tabs stay on this
 * computer untouched, so they never stop it; a project does, because it would look usable and isn't.
 */
export function blocksQuirkydDeploy(blocker: QuirkydTargetBlocker): boolean {
  return (
    blocker.code !== 'quirkyd_migration_saved_port_forwards' &&
    blocker.code !== 'quirkyd_migration_dependent_state' &&
    blocker.code !== 'quirkyd_migration_dependency_unverifiable'
  )
}

/** The last release that moved a host's projects from this computer to its Quirky server. */
export const LAST_PROJECT_MOVING_VERSION = '2026.1222.0'

const MAX_NAMES = 5

function unmovedProjectsMessage(names: string[]): string {
  const more = names.length - MAX_NAMES
  const listed = [...names.slice(0, MAX_NAMES), ...(more > 0 ? [`${more} more`] : [])].join(', ')
  return (
    `This computer still keeps projects for this host itself: ${listed}. Quirky no longer moves ` +
    'them to the host. Remove them from this computer, connect again, then add any the host is ' +
    `missing. To move them instead, connect once with Quirky ${LAST_PROJECT_MOVING_VERSION}; that ` +
    'can’t work if a newer Quirky already runs a server on this host.'
  )
}

export function quirkydTargetBlockerMessage(
  targetId: string,
  blocker: QuirkydTargetBlocker
): string {
  switch (blocker.code) {
    case 'quirkyd_migration_target_not_found':
      return `SSH target "${targetId}" not found.`
    case 'quirkyd_migration_target_owned':
      return 'This SSH target is already owned by another managed runtime.'
    case 'quirkyd_migration_owner_unrecorded':
      return 'This SSH target is held for this server, but no record explains why. Recover the server before reusing the host.'
    case 'quirkyd_migration_direct_ssh_repositories':
      return unmovedProjectsMessage(blocker.repositories.map((repo) => repo.displayName))
    case 'quirkyd_migration_direct_ssh_folder_workspaces':
      return unmovedProjectsMessage(blocker.folderWorkspaces.map((workspace) => workspace.name))
    case 'quirkyd_migration_saved_port_forwards':
      return 'This SSH target has saved port forwards. Remove them before linking SSH access.'
    case 'quirkyd_migration_dependent_state':
      return dependentStateMessage(blocker.dependencies)
    case 'quirkyd_migration_dependency_unverifiable':
      return `Quirky could not read its saved ${blocker.sources.join(', ')} state, so it cannot show this SSH target is unused.`
  }
}
