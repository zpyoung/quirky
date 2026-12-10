/** The managed-server actions behind both the Managed servers settings and runtime RPC. */
import {
  cancelManagedQuirkydStop,
  forgetManagedQuirkydEnvironment,
  forgetRedundantManagedQuirkydEnvironment,
  stopManagedQuirkydEnvironment
} from '../../managed-server/lifecycle/quirkyd-runtime-decommission'
import { getManagedQuirkydRuntimeStatus } from '../../managed-server/lifecycle/quirkyd-runtime-status'
import {
  recoverManagedQuirkydEnvironment,
  rollbackManagedQuirkydEnvironment,
  updateManagedQuirkydEnvironment
} from '../../ssh/quirkyd-runtime-maintenance'
import { getQuirkydSshDeployment } from '../../../shared/runtime-environments'
import { listEnvironments, resolveEnvironment } from '../../../shared/runtime-environment-store'
import type {
  QuirkydManagedRestartResult,
  QuirkydManagedStaleLockReclaimRequest,
  QuirkydManagedStaleLockReclaimResult
} from '../../../shared/quirkyd-managed-runtime'
import { restartManagedQuirkydEnvironment } from '../../managed-server/lifecycle/quirkyd-managed-launch-session'
import { forgetManagedQuirkydAutomaticFailures } from '../../managed-server/lifecycle/quirkyd-managed-tunnel'
import { runManagedQuirkydStaleLockReclaim } from '../../managed-server/lifecycle/quirkyd-managed-stale-lock-reclaim'
import { clearLaunchSessionNote } from './runtime-environment-managed-tunnel'
import { forgetLaunchSessionVerdict } from '../ssh/ssh-host-launch-session-note'
import {
  liftUserHoldsForServerAction,
  resumeRuntimeEnvironmentStatus
} from '../ssh/ssh-host-user-disconnect'
import { releaseUnlinkedHostTransport } from '../ssh/ssh-session-teardown'
import type { ManagedServerActions } from '../../runtime/managed-server-actions-registry'
import {
  retireRemovedRuntimeEnvironment,
  type RemovedServerStore
} from './runtime-environment-removal-cleanup'

export type ManagedQuirkydActionOptions = {
  getUserDataPath: () => string
  getActiveEnvironmentId: () => string | null | undefined
  invalidateTransport: (environmentId: string) => Promise<void> | void
  /** Drops the SSH host's stale update/serving notes once an update verified its server. */
  clearHostServerNotes: (sshTargetId: string, environmentId: string) => void
  /** Drops the SSH host's stale managed-server state once its server is unlinked. */
  clearHostServerStatus: (sshTargetId: string) => void
  /** Holds what an unlinked server leaves in the profile. */
  store: RemovedServerStore
}

export function createManagedQuirkydActions(
  options: ManagedQuirkydActionOptions
): ManagedServerActions {
  const userDataPath = options.getUserDataPath
  const unlinkPolicy = {
    isActiveEnvironment: (environmentId: string) =>
      options.getActiveEnvironmentId() === environmentId,
    retireLocalState: (environmentId: string) =>
      retireRemovedRuntimeEnvironment(environmentId, options.invalidateTransport, options.store),
    releaseHostTransport: releaseUnlinkedHostTransport
  }
  return {
    list: () =>
      listEnvironments(userDataPath()).flatMap((entry) =>
        getQuirkydSshDeployment(entry) ? [{ id: entry.id, name: entry.name }] : []
      ),
    status: (selector) => getManagedQuirkydRuntimeStatus(userDataPath(), selector),
    update: (selector, force, pastLiveTerminals, endInProcessTerminals) =>
      asExplicitServerAction(userDataPath(), selector, async () => {
        const result = await updateManagedQuirkydEnvironment(userDataPath(), {
          selector,
          force,
          ...(pastLiveTerminals ? { pastLiveTerminals } : {}),
          ...(endInProcessTerminals === true ? { endInProcessTerminals } : {})
        })
        // Why: a restarted quirkyd drops the old connection; reconnect on the new one.
        if (result.outcome === 'updated') {
          await options.invalidateTransport(result.environment.id)
        }
        if (result.outcome !== 'deferred') {
          const targetId = getQuirkydSshDeployment(result.environment)?.sshTargetId
          if (targetId) {
            options.clearHostServerNotes(targetId, result.environment.id)
          }
        }
        return result
      }),
    rollback: (selector) =>
      asExplicitServerAction(userDataPath(), selector, async () => {
        const result = await rollbackManagedQuirkydEnvironment(userDataPath(), { selector })
        if (result.outcome === 'rolled-back') {
          await options.invalidateTransport(result.environment.id)
        }
        return result
      }),
    recover: (selector, acceptChangedState) =>
      asExplicitServerAction(userDataPath(), selector, async () => {
        const result = await recoverManagedQuirkydEnvironment(userDataPath(), {
          selector,
          acceptChangedState: acceptChangedState === true
        })
        if (result.outcome === 'recovered' && result.activeVersion) {
          await options.invalidateTransport(result.environment.id)
        }
        return result
      }),
    stop: async (selector) => {
      const result = await stopManagedQuirkydEnvironment(userDataPath(), { selector }, unlinkPolicy)
      if (result.outcome === 'unlinked') {
        options.clearHostServerStatus(result.sshTargetId)
      }
      return result
    },
    cancelStop: (selector) => cancelManagedQuirkydStop(userDataPath(), { selector }),
    forget: async (selector) => {
      const result = await forgetManagedQuirkydEnvironment(
        userDataPath(),
        { selector },
        unlinkPolicy
      )
      if (result.outcome === 'forgotten') {
        options.clearHostServerStatus(result.sshTargetId)
      }
      return result
    },
    forgetRedundant: async (selector) => {
      const result = await forgetRedundantManagedQuirkydEnvironment(
        userDataPath(),
        { selector },
        unlinkPolicy
      )
      if (result.outcome === 'forgotten') {
        options.clearHostServerStatus(result.sshTargetId)
      }
      return result
    }
  }
}

/** Desktop-only: the host status line offers it when the launching SSH session ended (#25934). */
export async function restartManagedQuirkyd(
  options: ManagedQuirkydActionOptions,
  selector: string
): Promise<QuirkydManagedRestartResult> {
  return asExplicitServerAction(options.getUserDataPath(), selector, async () => {
    const result = await restartManagedQuirkydEnvironment(options.getUserDataPath(), selector)
    if (result.outcome === 'restarted') {
      await reconnectRestartedManagedQuirkyd(options, result.environmentId)
    }
    return result
  })
}

/** Desktop-only: the host status line offers it when a start refused a possibly stale lock (#32177). */
export async function reclaimManagedQuirkydStaleLock(
  options: ManagedQuirkydActionOptions,
  selector: string,
  request: QuirkydManagedStaleLockReclaimRequest
): Promise<QuirkydManagedStaleLockReclaimResult> {
  const result = await runManagedQuirkydStaleLockReclaim(
    options.getUserDataPath(),
    selector,
    request
  )
  // Even unstarted: the reconnect's own start replaces the note that offered this.
  if (result.status === 'reclaimed') {
    await reconnectRestartedManagedQuirkyd(options, result.environmentId)
  }
  return result
}

async function reconnectRestartedManagedQuirkyd(
  options: ManagedQuirkydActionOptions,
  environmentId: string
): Promise<void> {
  // Why: the restarted quirkyd dropped the old connection; reconnect on the new one.
  await options.invalidateTransport(environmentId)
  const environment = resolveEnvironment(options.getUserDataPath(), environmentId)
  const targetId = getQuirkydSshDeployment(environment)?.sshTargetId
  if (targetId) {
    options.clearHostServerNotes(targetId, environmentId)
    forgetLaunchSessionVerdict(targetId)
    clearLaunchSessionNote(targetId, environmentId)
  }
}

/** A user's Update, Rollback, Recover or Restart is a Connect: it re-arms automatic starts and lifts a Disconnect. */
async function asExplicitServerAction<T>(
  userDataPath: string,
  selector: string,
  action: () => Promise<T>
): Promise<T> {
  let lifted: string[] = []
  try {
    const environment = resolveEnvironment(userDataPath, selector)
    forgetManagedQuirkydAutomaticFailures(userDataPath, environment.id)
    lifted = liftUserHoldsForServerAction(environment)
  } catch {
    // An unknown selector fails in the action itself with its own error.
  }
  try {
    // `action` includes its transport invalidation, so resumed status never probes the old transport.
    return await action()
  } finally {
    resumeLiftedStatus(lifted)
  }
}

function resumeLiftedStatus(environmentIds: readonly string[]): void {
  try {
    resumeRuntimeEnvironmentStatus(environmentIds)
  } catch (error) {
    // A server removed during the action has no status to resume; keep the action's own result.
    console.warn('[managed-quirkyd] Could not resume status after an explicit action:', error)
  }
}
