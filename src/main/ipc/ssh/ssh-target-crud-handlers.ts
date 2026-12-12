import { ipcMain } from 'electron'
import type {
  SshConfigHostListArgs,
  SshRepoReadoption,
  SshTarget,
  SshTargetAddResult,
  SshTargetCreateInput,
  SshTargetUpdateInput
} from '../../../shared/ssh-types'
import {
  listUserSshConfigHostSummaries,
  resolveUserSshConfigHost
} from '../../ssh/config/ssh-config-host-picker'
import {
  getManagedQuirkydClaimEnvironmentIds,
  getManagedQuirkydFenceEnvironmentId
} from '../../../shared/managed-quirkyd-ssh-owner'
import { getAppEnvironment } from '../../../shared/app-environment'
import { readSavedRuntimeEnvironmentIds } from '../runtime-environments/runtime-environment-saved-ids'
import { listPendingManagedQuirkydMigrations } from '../../managed-server/lifecycle/quirkyd-managed-migration-status'
import { closeQuirkydManagedTunnel } from '../../managed-server/lifecycle/quirkyd-managed-tunnel'
import { rotateSshProviderAuthority } from '../../ssh/ssh-provider-authority'
import {
  getSshTargetRegistryStore,
  setSshTargetMutations
} from '../../ssh/targets/ssh-target-registry'
import {
  allowsDirectSshRelay,
  isManagedQuirkydSshTarget,
  isRuntimeOwnedSshTarget
} from '../../ssh/connection/ssh-connection-store'
import { connectionManager, getCurrentMainWindow } from './ssh-ipc-context'
import { runTargetLifecycle, targetLifecycleInFlight } from './ssh-target-lifecycle-queue'
import { fingerprintRuntimeSshTarget } from '../../ssh/runtime-ssh-access'
import { removeRegisteredSshTarget } from './ssh-session-teardown'
import { notifyReposChanged } from '../repos/repos-changed-notification'
import { requestDesktopBrowserBridgeReconcile } from '../desktop-browser-bridge-reconcile'

// Why: add/import can re-adopt workspaces orphaned on a removed target id (see ssh-target-readoption); the renderer must refresh its repo list to surface them.
function takeRepoReadoptions(): SshRepoReadoption[] {
  const store = getSshTargetRegistryStore()
  if (!store || store.lastRepoReadoptions.length === 0) {
    return []
  }
  const repoReadoptions = store.lastRepoReadoptions
  store.lastRepoReadoptions = []
  for (const targetId of new Set(
    repoReadoptions.flatMap(({ oldTargetId, newTargetId }) => [oldTargetId, newTargetId])
  )) {
    rotateSshProviderAuthority(targetId)
  }
  // Why: paired clients refetch repos only on this event, and they may have made the change.
  notifyReposChanged(getCurrentMainWindow())
  return repoReadoptions
}

// Why: generations, provisioning, the server fence and the runtime ladder cache are main-owned;
// a renderer must not forge them.
function omitRendererSshTargetGeneration<
  T extends {
    generation?: unknown
    quirkydProvisioning?: unknown
    quirkydFence?: unknown
    desktopBrowserControlStopped?: unknown
    managedServerUnavailable?: unknown
    managedServerMoveOffered?: unknown
    managedServerLeaveBehind?: unknown
    managedServerUpdateFailure?: unknown
    managedServerRemoved?: unknown
    remoteRuntimeResolution?: unknown
  }
>(
  value: T
): Omit<
  T,
  | 'generation'
  | 'quirkydProvisioning'
  | 'quirkydFence'
  | 'desktopBrowserControlStopped'
  | 'managedServerUnavailable'
  | 'managedServerMoveOffered'
  | 'managedServerLeaveBehind'
  | 'managedServerUpdateFailure'
  | 'managedServerRemoved'
  | 'remoteRuntimeResolution'
> {
  const {
    generation: _generation,
    quirkydProvisioning: _quirkydProvisioning,
    quirkydFence: _quirkydFence,
    desktopBrowserControlStopped: _desktopBrowserControlStopped,
    managedServerUnavailable: _managedServerUnavailable,
    managedServerMoveOffered: _managedServerMoveOffered,
    managedServerLeaveBehind: _managedServerLeaveBehind,
    managedServerUpdateFailure: _managedServerUpdateFailure,
    managedServerRemoved: _managedServerRemoved,
    remoteRuntimeResolution: _remoteRuntimeResolution,
    ...rest
  } = value
  return rest
}

function assertNotRuntimeOwned(targetId: string, action: string): void {
  const target = getSshTargetRegistryStore()!.getTarget(targetId)
  if (target && isRuntimeOwnedSshTarget(target)) {
    throw new Error(`Managed runtime SSH targets cannot be ${action} from SSH settings.`)
  }
}

/**
 * Removing a managed host would strand its server; Stop proves the exit, Forget skips a dead host.
 * The caller holds the target lifecycle, so a running deploy has saved or released its claim.
 */
async function assertNotManagedServerHost(targetId: string): Promise<void> {
  const target = getSshTargetRegistryStore()!.getTarget(targetId)
  if (target && isManagedQuirkydSshTarget(target) && !isAbandonedQuirkydClaim(target)) {
    throw managedServerHostRemovalError()
  }
}

function managedServerHostRemovalError(): Error {
  return new Error(
    'Quirky runs on this host. Use Stop… under Settings › Quirky on your SSH hosts to stop it and remove it from the host first, or Forget… there if the host is gone.'
  )
}

/** A claim naming no saved server or pending move has no Stop or Forget left to free it. */
function isAbandonedQuirkydClaim(target: SshTarget): boolean {
  const userDataPath = getAppEnvironment().getPath('userData')
  // an interrupted first setup has never written the registry
  const savedIds = readSavedRuntimeEnvironmentIds(userDataPath, { requireStoreFile: false })
  if (!savedIds || getManagedQuirkydClaimEnvironmentIds(target).some((id) => savedIds.has(id))) {
    return false
  }
  try {
    return !listPendingManagedQuirkydMigrations(userDataPath).some(
      (migration) => migration.sshTargetId === target.id
    )
  } catch {
    // an unreadable migration journal keeps the host fenced
    return false
  }
}

function addSshTarget(input: SshTargetCreateInput): SshTargetAddResult {
  const target = getSshTargetRegistryStore()!.addTarget(omitRendererSshTargetGeneration(input))
  // Why: re-adding a removed host can re-adopt orphaned workspaces; refresh the renderer's repo list so they move back onto the live host.
  const repoReadoptions = takeRepoReadoptions()
  return { target, repoReadoptions }
}

function updateSshTarget(id: string, updates: SshTargetUpdateInput): SshTarget | null {
  assertNotRuntimeOwned(id, 'edited')
  const before = getSshTargetRegistryStore()!.getTarget(id)
  // The fence and generation are stripped, so a managed host keeps its server binding.
  const updated = getSshTargetRegistryStore()!.updateTarget(
    id,
    omitRendererSshTargetGeneration(updates)
  )
  // Why first: turning "Allow this host's quirky CLI to control Quirky" off must revoke the bridge at once.
  requestDesktopBrowserBridgeReconcile()
  const environmentId = getManagedQuirkydFenceEnvironmentId(updated ?? undefined)
  if (environmentId && updated) {
    // Why: the tunnel and the SSH transport under it were built from the old fields, so both go
    // and the next use dials the edited target. Only a host reached through its managed server:
    // one an older build changed runs on the relay directly, whose session owns the transport.
    const redial =
      !allowsDirectSshRelay(updated) &&
      (!before || fingerprintRuntimeSshTarget(before) !== fingerprintRuntimeSshTarget(updated))
    void runTargetLifecycle(id, async () => {
      await closeQuirkydManagedTunnel(environmentId)
      if (redial) {
        await connectionManager?.disconnect(id)
      }
    }).catch(() => undefined)
  }
  return updated
}

/** Refusals that hold before the removal queues; `removeSshTarget` and its preflight share them. */
function assertRemovalNotRefusedNow(id: string): void {
  assertNotRuntimeOwned(id, 'removed')
  const target = getSshTargetRegistryStore()!.getTarget(id)
  // queueing would wait out a whole deploy; a claim still being worked on is not abandoned
  if (target && isManagedQuirkydSshTarget(target) && targetLifecycleInFlight.has(id)) {
    throw managedServerHostRemovalError()
  }
}

async function removeSshTarget(id: string): Promise<void> {
  assertRemovalNotRefusedNow(id)
  // rechecked for every host: a deploy queued ahead can claim one that is direct right now
  await removeRegisteredSshTarget(id, () => assertNotManagedServerHost(id))
  requestDesktopBrowserBridgeReconcile()
}

/**
 * Throws the refusal `removeSshTarget` would throw right now, changing nothing, so the renderer
 * can refuse before irreversible workspace cleanup. `removeSshTarget` still rechecks at delete.
 */
async function checkSshTargetRemoval(id: string): Promise<void> {
  // removing a missing host is a no-op, but its workspaces must not be forgotten on its behalf
  if (!getSshTargetRegistryStore()!.getTarget(id)) {
    throw new Error('This host was already removed.')
  }
  assertRemovalNotRefusedNow(id)
  await assertNotManagedServerHost(id)
}

export function registerSshTargetCrudHandlers(): void {
  // Why: paired clients manage this host's targets over RPC with the same rules as SSH settings.
  setSshTargetMutations({ add: addSshTarget, update: updateSshTarget, remove: removeSshTarget })

  ipcMain.handle('ssh:listTargets', () => {
    return getSshTargetRegistryStore()!.listTargets()
  })

  ipcMain.handle('ssh:listRemovedTargetLabels', () => {
    return getSshTargetRegistryStore()!.listRemovedTargetLabels()
  })

  ipcMain.handle('ssh:addTarget', (_event, args: { target: SshTargetCreateInput }) =>
    addSshTarget(args.target)
  )

  ipcMain.handle(
    'ssh:updateTarget',
    (_event, args: { id: string; updates: SshTargetUpdateInput }) =>
      updateSshTarget(args.id, args.updates)
  )

  ipcMain.handle('ssh:removeTarget', (_event, args: { id: string }) => removeSshTarget(args.id))

  ipcMain.handle('ssh:checkRemoveTarget', (_event, args: { id: string }) =>
    checkSshTargetRemoval(args.id)
  )

  // Why serialized: the store hands this import's re-adoptions over through a field that the next
  // import overwrites, and the config read now yields between them.
  let importInFlight: Promise<unknown> = Promise.resolve()
  ipcMain.handle('ssh:importConfig', (_event, args?: { reAdopt?: boolean }) => {
    const run = importInFlight.then(async () => {
      const targets = await getSshTargetRegistryStore()!.importFromSshConfig(args)
      const repoReadoptions = takeRepoReadoptions()
      return { targets, repoReadoptions }
    })
    importInFlight = run.catch(() => undefined)
    return run
  })

  // Why: add-host dialog picks one config entry to prefill the form; does not
  // mutate the target store (bulk sync stays on Settings → Import).
  ipcMain.handle('ssh:listConfigHosts', (_event, args?: SshConfigHostListArgs) => {
    return listUserSshConfigHostSummaries(
      getSshTargetRegistryStore()!.listTargets(),
      args?.query,
      getSshTargetRegistryStore()!.listSuppressedSshConfigAliases(),
      { refresh: args?.refresh === true }
    )
  })

  ipcMain.handle('ssh:resolveConfigHost', (_event, args: { alias: string }) => {
    return resolveUserSshConfigHost(args.alias)
  })
}
