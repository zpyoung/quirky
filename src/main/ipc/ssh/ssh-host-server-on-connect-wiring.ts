/** The live collaborators behind each connect's server decision. */
import { getAppEnvironment } from '../../../shared/app-environment'
import {
  getManagedQuirkydFenceEnvironmentId,
  managedQuirkydServerName
} from '../../../shared/managed-quirkyd-ssh-owner'
import { listEnvironments } from '../../../shared/runtime-environment-store'
import {
  findUnfinishedQuirkydMigration,
  listQuirkydMigrationCutoverChainForTarget,
  removeQuirkydMigrationJournalsForDestination
} from '../../ssh/quirkyd-migration-cutover-journal'
import { hasQuirkydTemplate } from '../../quirkyd/quirkyd-artifact-materializer'
import { isQuirkydHostUnavailableFixableOnHost } from '../../quirkyd/quirkyd-host-unavailable'
import { managedServerUpdateDeps } from '../../ssh/managed-server-update-deps'
import { ensureQuirkydManagedTunnel } from '../../managed-server/lifecycle/quirkyd-managed-tunnel'
import { verifyQuirkydManagedServing } from '../../managed-server/lifecycle/quirkyd-managed-serving-verify'
import { createManagedQuirkydEnvironment } from '../../managed-server/lifecycle/quirkyd-runtime-deployment'
import type { HostServerOnConnectDeps } from '../../ssh/ssh-host-server-on-connect'
import { setSshHostServerStatus } from '../../ssh/ssh-host-server-status'
import { getSshTargetRegistryStore } from '../../ssh/targets/ssh-target-registry'
import { getCurrentMainWindow } from './ssh-ipc-context'
import { broadcastSshState } from './ssh-renderer-broadcast'
import { connectInFlight } from './ssh-connect-attempt-registry'
import { runTargetLifecycle } from './ssh-target-lifecycle-queue'

export function hostServerOnConnectDeps(userDataPath: string): HostServerOnConnectDeps {
  const registry = getSshTargetRegistryStore()!
  const claims = registry.getQuirkydRuntimeClaims()
  const appVersion = getAppEnvironment().getVersion()
  const isRegistered = (environmentId: string): boolean =>
    listEnvironments(userDataPath).some((entry) => entry.id === environmentId)
  return {
    // Why registered only: a fence whose server never registered is an unfinished setup, not a server.
    managedEnvironmentId: (target) => {
      const environmentId = getManagedQuirkydFenceEnvironmentId(target)
      return environmentId && isRegistered(environmentId) ? environmentId : null
    },
    ensureTunnel: async (environmentId) => {
      await ensureQuirkydManagedTunnel(userDataPath, environmentId)
    },
    ensureServing: (environmentId) => verifyQuirkydManagedServing(userDataPath, environmentId),
    hasTemplate: hasQuirkydTemplate,
    recordedUnavailable: (target) =>
      target.managedServerUnavailable?.appVersion === appVersion
        ? target.managedServerUnavailable.reason
        : null,
    recordUnavailable: (target, reason) => {
      if (!isQuirkydHostUnavailableFixableOnHost(reason)) {
        registry.updateTarget(target.id, { managedServerUnavailable: { reason, appVersion } })
      }
    },
    ...managedServerUpdateDeps(userDataPath),
    setupRefusal: (target) => {
      // An interrupted deploy passes its own claim, recorded by its provisioning intent.
      const environmentId = getManagedQuirkydFenceEnvironmentId(target)
      return claims.deployRefusal(
        target.id,
        environmentId
          ? { environmentId, recorded: target.quirkydProvisioning !== undefined }
          : undefined
      )
    },
    deploy: (target) =>
      createManagedQuirkydEnvironment(userDataPath, {
        name: target.quirkydProvisioning?.name ?? managedQuirkydServerName(target),
        sshTargetId: target.id
      }),
    abandonDeploy: async (target) => {
      const environmentId =
        getManagedQuirkydFenceEnvironmentId(target) ??
        getManagedQuirkydFenceEnvironmentId(registry.getTarget(target.id))
      if (environmentId && !isRegistered(environmentId)) {
        claims.release(target.id, environmentId)
        await claims.flush()
      }
    },
    hasUnfinishedMove: (target) => findUnfinishedQuirkydMigration(userDataPath, target.id) !== null,
    releaseUnsavedMove: (target) =>
      runTargetLifecycle(target.id, async () => {
        const environmentId = getManagedQuirkydFenceEnvironmentId(registry.getTarget(target.id))
        // Why the journal: a claim with neither it nor a provisioning intent is state to recover.
        if (
          !environmentId ||
          isRegistered(environmentId) ||
          listQuirkydMigrationCutoverChainForTarget(userDataPath, target.id).length === 0
        ) {
          return
        }
        claims.release(target.id, environmentId)
        await claims.flush()
        removeQuirkydMigrationJournalsForDestination(userDataPath, target.id, environmentId)
      }),
    progress: (target, phase) => {
      // A cancelled connect's decision keeps running; its progress must not revive the status.
      if (!connectInFlight.has(target.id)) {
        return
      }
      setSshHostServerStatus(target.id, { kind: 'setting-up', phase })
      broadcastSshState(getCurrentMainWindow, target.id, {
        targetId: target.id,
        status: 'connecting',
        error: null,
        reconnectAttempt: 0
      })
    }
  }
}
