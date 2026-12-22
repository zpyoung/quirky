/**
 * Exclusive managed-quirkyd ownership of an SSH target, recorded as its `quirkydFence`. A claimed
 * target serves only its environment's tunnel. A server is set up only on a host with no projects
 * kept on this computer; SSH access also refuses any other saved state that names the host.
 */
import type { Store } from '../../persistence'
import {
  getManagedQuirkydFenceEnvironmentId,
  isEphemeralRuntimeSshOwner
} from '../../../shared/managed-quirkyd-ssh-owner'
import type { SshTarget } from '../../../shared/ssh-types'
import {
  blocksQuirkydDeploy,
  quirkydTargetBlockerMessage,
  type QuirkydTargetBlocker,
  type QuirkydTargetPreflight
} from './ssh-target-quirkyd-blockers'
import {
  collectDependentStateBlockers,
  type DependentStateStore
} from './ssh-target-quirkyd-dependents'

type ClaimStore = DependentStateStore &
  Pick<
    Store,
    | 'allocateSshTargetGeneration'
    | 'flushPendingOrThrowAsync'
    | 'getFolderWorkspaces'
    | 'getRepos'
    | 'getSshTarget'
    | 'getSshTargets'
    | 'updateSshTarget'
  >

export class SshTargetQuirkydClaims {
  constructor(private readonly store: ClaimStore) {}

  listTargets(): SshTarget[] {
    return this.store.getSshTargets()
  }

  /**
   * `owner` lets that environment's own claim pass, but only when the caller holds the durable
   * record that explains it (a provisioning intent, an SSH-access intent or a registered server).
   * An owner with no such record is unexplained state to recover, never something to reuse.
   */
  preflight(
    targetId: string,
    owner?: { environmentId: string; recorded: boolean }
  ): QuirkydTargetPreflight {
    const resolved = resolveQuirkydPreflightTarget(this.store, targetId, owner)
    if ('result' in resolved) {
      return resolved.result
    }
    const { target } = resolved
    const blockers = collectEmptyTargetBlockers(this.store, target)
    return { targetId, targetLabel: target.label, claimable: blockers.length === 0, blockers }
  }

  /** Why this host's server can't be set up, in words; null when it can. */
  deployRefusal(
    targetId: string,
    owner?: { environmentId: string; recorded: boolean }
  ): string | null {
    const blocker = this.preflight(targetId, owner).blockers.find(blocksQuirkydDeploy)
    return blocker ? quirkydTargetBlockerMessage(targetId, blocker) : null
  }

  /**
   * Idempotent for the same environment; the caller makes the claim durable before acting on it.
   * A deploy passes its server name so an interrupted claim reads as pending provisioning.
   */
  claim(
    targetId: string,
    environmentId: string,
    options: { deployName?: string; ownerRecorded: boolean }
  ): SshTarget {
    const { deployName } = options
    const { blockers } = this.preflight(targetId, {
      environmentId,
      recorded: options.ownerRecorded
    })
    const blocker = deployName ? blockers.find(blocksQuirkydDeploy) : blockers[0]
    if (blocker) {
      throw new Error(quirkydTargetBlockerMessage(targetId, blocker))
    }
    const target = this.requireTarget(targetId)
    const owned = getManagedQuirkydFenceEnvironmentId(target) === environmentId
    if (owned && target.generation && !target.managedServerRemoved) {
      return target
    }
    const claimed = this.store.updateSshTarget(targetId, {
      quirkydFence: { environmentId },
      // a new claim is the user setting a server up again; lift any earlier removal hold
      managedServerRemoved: undefined,
      generation: target.generation ?? this.store.allocateSshTargetGeneration(),
      ...(deployName && !target.quirkydProvisioning
        ? { quirkydProvisioning: { requestId: environmentId, name: deployName } }
        : {})
    })
    if (!claimed) {
      throw new Error(`SSH target "${targetId}" disappeared while it was being reserved.`)
    }
    return claimed
  }

  release(targetId: string, environmentId: string): SshTarget | null {
    const target = this.store.getSshTarget(targetId)
    if (!target || getManagedQuirkydFenceEnvironmentId(target) !== environmentId) {
      return null
    }
    return this.store.updateSshTarget(targetId, {
      quirkydFence: undefined,
      quirkydProvisioning: undefined
    })
  }

  /** The user removed this server: release it and keep automatic dials from deploying another. */
  releaseForUserRemoval(targetId: string, environmentId: string): SshTarget | null {
    const target = this.store.getSshTarget(targetId)
    if (!target) {
      return null
    }
    const owned = getManagedQuirkydFenceEnvironmentId(target) === environmentId
    return this.store.updateSshTarget(targetId, {
      ...(owned ? { quirkydFence: undefined, quirkydProvisioning: undefined } : {}),
      managedServerRemoved: { removedAt: new Date().toISOString() }
    })
  }

  /** Ownership must be on disk before a remote host acts on it. */
  flush(signal?: AbortSignal): Promise<void> {
    return this.store.flushPendingOrThrowAsync({ signal, drainToStableGeneration: false })
  }

  private requireTarget(targetId: string): SshTarget {
    const target = this.store.getSshTarget(targetId)
    if (!target) {
      throw new Error(`SSH target "${targetId}" not found.`)
    }
    return target
  }
}

/** Not-found and own-fence results; an owner without a durable record never passes. */
function resolveQuirkydPreflightTarget(
  store: Pick<Store, 'getSshTarget'>,
  targetId: string,
  owner?: { environmentId: string; recorded: boolean }
): { result: QuirkydTargetPreflight } | { target: SshTarget } {
  const target = store.getSshTarget(targetId)
  if (!target) {
    return {
      result: {
        targetId,
        targetLabel: null,
        claimable: false,
        blockers: [{ code: 'quirkyd_migration_target_not_found' }]
      }
    }
  }
  if (!owner || getManagedQuirkydFenceEnvironmentId(target) !== owner.environmentId) {
    return { target }
  }
  return {
    result: {
      targetId,
      targetLabel: target.label,
      claimable: owner.recorded,
      blockers: owner.recorded ? [] : [{ code: 'quirkyd_migration_owner_unrecorded' }]
    }
  }
}

function collectEmptyTargetBlockers(store: ClaimStore, target: SshTarget): QuirkydTargetBlocker[] {
  const blockers: QuirkydTargetBlocker[] = []
  const holder = targetHolder(target)
  if (holder) {
    blockers.push({ code: 'quirkyd_migration_target_owned', holder })
  }
  const repositories = store
    .getRepos()
    .filter((repo) => repo.connectionId === target.id)
    .map(({ id, path, displayName, kind }) => ({ id, path, displayName, kind }))
  if (repositories.length > 0) {
    blockers.push({ code: 'quirkyd_migration_direct_ssh_repositories', repositories })
  }
  const folderWorkspaces = store
    .getFolderWorkspaces()
    .filter((workspace) => workspace.connectionId === target.id)
    .map(({ id, name, folderPath }) => ({ id, name, folderPath }))
  if (folderWorkspaces.length > 0) {
    blockers.push({ code: 'quirkyd_migration_direct_ssh_folder_workspaces', folderWorkspaces })
  }
  if (target.portForwards?.length) {
    blockers.push({
      code: 'quirkyd_migration_saved_port_forwards',
      portForwards: target.portForwards.map((portForward) => ({ ...portForward }))
    })
  }
  return [...blockers, ...collectDependentStateBlockers(store, target.id)]
}

/** Who holds the target exclusively: a managed Quirky server, or an unmigrated legacy owner. */
function targetHolder(
  target: SshTarget
): Extract<QuirkydTargetBlocker, { code: 'quirkyd_migration_target_owned' }>['holder'] | null {
  // Why: a recipe VM's runtime owns when the host is created and destroyed, not which server runs it.
  if (target.owner && !isEphemeralRuntimeSshOwner(target.owner)) {
    return { kind: 'runtime', runtimeId: target.owner.runtimeId }
  }
  const environmentId = getManagedQuirkydFenceEnvironmentId(target)
  return environmentId ? { kind: 'managed-server', environmentId } : null
}
