/**
 * Which server an SSH host runs, decided once per connect.
 *
 * Every host runs managed quirkyd: a new host deploys it, and a host that has it connects through
 * its tunnel, updating first when it runs an older build and its terminals allow. Nothing moves
 * projects an older Quirky kept on this computer, so a host that still has some is refused with the
 * way out and nothing on it changes. A host quirkyd can't run on records why, so the deploy isn't
 * retried on every connect. A host whose sshd refuses port forwarding reaches its server through
 * the stdio bridge (quirkyd-managed-tunnel-transport.ts) instead.
 */
import type { QuirkydManagedDeployResult } from '../../shared/quirkyd-managed-runtime'
import type {
  SshManagedServerNodeDownloadBlocked,
  SshManagedServerServingNote,
  SshManagedServerUpdateNote,
  SshTarget
} from '../../shared/ssh-types'
import type { QuirkydManagedServing } from '../managed-server/lifecycle/quirkyd-managed-serving'
import {
  checkManagedServerUpdate,
  type ManagedServerUpdateDeps
} from './managed-server-update-check'
import { managedResultAfterUpdate, unservedManagedResult } from './managed-server-serving-gate'
import { deferred, setupFailed } from './ssh-host-server-setup-outcome'
import { LAST_PROJECT_MOVING_VERSION } from './targets/ssh-target-quirkyd-blockers'

export type HostServerPhase = 'deploying' | 'connecting' | 'updating' | 'starting'

export type HostServerOnConnectResult =
  | {
      route: 'managed'
      environmentId: string
      update?: SshManagedServerUpdateNote
      serving?: SshManagedServerServingNote
      /** Another desktop's update held the host; recheck until it clears. Never published. */
      fenceHeld?: true
    }
  | {
      route: 'unserved'
      reason: 'quirkyd_unavailable' | 'refused' | 'deferred' | 'failed'
      /** A blocker the user must act on, or why quirkyd can't run on this host. */
      detail?: string
      code?: string
      /** Setup lost contact with the host, so it is not known to have failed there. */
      contactLost?: true
      nodeDownloadBlocked?: SshManagedServerNodeDownloadBlocked
    }

export type HostServerOnConnectDeps = {
  managedEnvironmentId: (target: SshTarget) => string | null
  ensureTunnel: (environmentId: string) => Promise<void>
  /** Behind the tunnel: answers, or is started from its activated slot if proven stopped. */
  ensureServing: (environmentId: string) => Promise<QuirkydManagedServing>
  /** False when this build carries no quirkyd template, so nothing is tried on the host. */
  hasTemplate: () => boolean
  /** A recorded "quirkyd can't run here" whose key still matches this build. */
  recordedUnavailable: (target: SshTarget) => string | null
  recordUnavailable: (target: SshTarget, reason: string) => void
  /** Why this host can't be given a server, such as projects still kept on this computer. */
  setupRefusal: (target: SshTarget) => string | null
  deploy: (target: SshTarget) => Promise<QuirkydManagedDeployResult>
  /** An earlier version began moving this host's projects to its server and never finished. */
  hasUnfinishedMove: (target: SshTarget) => boolean
  /** Frees a host such a move held for a server that was never saved, so nothing serves it. */
  releaseUnsavedMove: (target: SshTarget) => Promise<void>
  /** Releases an empty-host deploy claim whose server was never registered. */
  abandonDeploy: (target: SshTarget) => Promise<void>
  progress: (target: SshTarget, phase: HostServerPhase) => void
} & ManagedServerUpdateDeps

const UNFINISHED_MOVE_MESSAGE =
  'An earlier version of Quirky started moving this host’s projects to its Quirky server and didn’t ' +
  'finish, and this version can’t. Your projects are still on this computer. Connect once with ' +
  `Quirky ${LAST_PROJECT_MOVING_VERSION} to finish; that can’t work if a newer Quirky has since ` +
  'updated the server on this host. Or forget this host’s server in Settings > Quirky on your ' +
  'SSH hosts, remove its projects from this computer, and add them on the host.'

export async function resolveHostServerOnConnect(
  target: SshTarget,
  deps: HostServerOnConnectDeps
): Promise<HostServerOnConnectResult> {
  const existing = deps.managedEnvironmentId(target)
  if (existing) {
    // Why before dialing: that server may hold a staged copy only the version that made it can judge.
    if (deps.hasUnfinishedMove(target)) {
      return { route: 'unserved', reason: 'refused', detail: UNFINISHED_MOVE_MESSAGE }
    }
    deps.progress(target, 'connecting')
    await deps.ensureTunnel(existing)
    const serving = await deps.ensureServing(existing)
    const unserved = unservedManagedResult(existing, serving)
    if (unserved) {
      return unserved
    }
    const update = await checkManagedServerUpdate(target, existing, deps, () =>
      deps.progress(target, 'updating')
    )
    return managedResultAfterUpdate(existing, serving, update)
  }
  const recorded = deps.recordedUnavailable(target)
  if (recorded) {
    return { route: 'unserved', reason: 'quirkyd_unavailable', detail: recorded }
  }
  if (!deps.hasTemplate()) {
    return { route: 'unserved', reason: 'quirkyd_unavailable', detail: 'artifacts_unavailable' }
  }
  await deps.releaseUnsavedMove(target)
  const refusal = deps.setupRefusal(target)
  if (refusal) {
    return { route: 'unserved', reason: 'refused', detail: refusal }
  }
  try {
    deps.progress(target, 'deploying')
    return await afterDeploy(target, deps, await deps.deploy(target))
  } catch (error) {
    return setupFailed(target, deps, error)
  }
}

async function afterDeploy(
  target: SshTarget,
  deps: HostServerOnConnectDeps,
  result: QuirkydManagedDeployResult
): Promise<HostServerOnConnectResult> {
  if (result.outcome === 'deferred') {
    return deferred(target, deps, result)
  }
  const environmentId = result.environment.id
  if (result.outcome !== 'already-current') {
    return { route: 'managed', environmentId }
  }
  // Another Quirky version may serve it; only the now-paired server can say whether it may update.
  const update = await checkManagedServerUpdate(target, environmentId, deps, () =>
    deps.progress(target, 'updating')
  )
  return managedResultAfterUpdate(environmentId, { state: 'serving' }, update)
}
