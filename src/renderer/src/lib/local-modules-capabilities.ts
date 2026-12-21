import type { RuntimeHostStatusSnapshot } from '../../../shared/runtime-host-status'
import type { RuntimeStatus } from '../../../shared/runtime-types'
import { callRuntimeRpc } from '../runtime/runtime-rpc-client'
import { assertRuntimeStatusCompatible } from '../runtime/runtime-protocol-compat'
import {
  ipcOrRuntimeTargetForHostId,
  runtimeTargetEnvironmentId,
  runtimeTargetForOwnerEnvironment
} from '../runtime/runtime-client-target'
import { useAppStore } from '../store'
import type { AppState } from '../store/types'
import { isPairedWebClientWindow } from './desktop-window-chrome'
import { getActiveWorkspaceOwnerTarget } from './resolved-worktree-execution-host'

type CapabilityCheck = (required: readonly string[], chatOverride: boolean) => Promise<void>
type InstallChatGate = (changed: () => void) => { check(): Promise<void>; dispose(): void }

const STATUS_TIMEOUT_MS = 5_000

function selectedEnvironmentId(
  state: AppState,
  startupPreference: string | null | undefined
): string | null | undefined {
  // A focused workspace's owner wins over the preference for new work. In the auxiliary
  // windows this may be absent; they still need to validate the selected runtime preference.
  const owner =
    ipcOrRuntimeTargetForHostId(state.activeWorkspaceExecutionHostId) ??
    (state.activeWorktreeId ? getActiveWorkspaceOwnerTarget(state) : null)
  if (owner) {
    return runtimeTargetEnvironmentId(owner)
  }
  return state.settings
    ? state.settings.activeRuntimeEnvironmentId?.trim() || null
    : startupPreference
}

function pairingFor(state: AppState, environmentId: string | null | undefined): number | undefined {
  const environment = environmentId
    ? state.runtimeEnvironments.find(({ id }) => id === environmentId)
    : undefined
  return environment?.pairingRevision ?? environment?.createdAt
}

/** Installed by the companion entry, once per desktop window. Only status requests leave it. */
export function installLocalModuleCapabilities(
  runtime: { setCapabilities(check: CapabilityCheck): void },
  installChatGate?: InstallChatGate
): () => void {
  if (typeof window === 'undefined' || isPairedWebClientWindow() || !window.api?.localModules) {
    return () => {}
  }
  const api = window.api
  const initial = useAppStore.getState()
  let startupPreference: string | null | undefined
  let environmentId = selectedEnvironmentId(initial, startupPreference)
  let pairingRevision = pairingFor(initial, environmentId)
  let peer: RuntimeHostStatusSnapshot | undefined
  let targetEpoch = 0
  let disposed = false

  async function check(required: readonly string[], chatOverride: boolean): Promise<void> {
    const epoch = targetEpoch
    if (required.length > 0) {
      if (environmentId === undefined) {
        // An initial snapshot can precede settings hydration in any entry. Never interpret
        // missing renderer state as permission to validate against the local runtime instead.
        const settings = await api.settings.get()
        if (epoch !== targetEpoch || disposed) {
          throw new Error('The selected runtime changed while checking local module capabilities.')
        }
        if (environmentId === undefined) {
          startupPreference = settings.activeRuntimeEnvironmentId?.trim() || null
          const state = useAppStore.getState()
          environmentId = selectedEnvironmentId(state, startupPreference)
          pairingRevision = pairingFor(state, environmentId)
        }
      }
      const target = runtimeTargetForOwnerEnvironment(environmentId ?? null)
      const name =
        target.kind === 'environment' ? `runtime ${target.environmentId}` : 'the installed runtime'
      let status: RuntimeStatus
      try {
        status = await callRuntimeRpc<RuntimeStatus>(target, 'status.get', undefined, {
          timeoutMs: STATUS_TIMEOUT_MS,
          expectedEnvironmentPairingRevision: pairingRevision
        })
        assertRuntimeStatusCompatible(status)
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        throw new Error(`Could not verify local module capabilities on ${name}: ${detail}`)
      }
      if (epoch !== targetEpoch || disposed) {
        throw new Error('The selected runtime changed while checking local module capabilities.')
      }
      const advertised = Array.isArray(status.capabilities) ? status.capabilities : []
      const missing = required.filter((capability) => !advertised.includes(capability))
      if (missing.length > 0) {
        throw new Error(`Missing local module capabilities on ${name}: ${missing.join(', ')}`)
      }
    }
    if (chatOverride && chatGate) {
      await chatGate.check()
      if (epoch !== targetEpoch || disposed) {
        throw new Error('The selected runtime changed while checking local module capabilities.')
      }
    }
  }

  function changed(): void {
    if (!disposed) {
      runtime.setCapabilities(check)
    }
  }

  const chatGate = installChatGate?.(changed)
  const offStore = useAppStore.subscribe((state, previous) => {
    if (
      state.activeWorkspaceExecutionHostId === previous.activeWorkspaceExecutionHostId &&
      state.activeWorktreeId === previous.activeWorktreeId &&
      state.settings === previous.settings &&
      state.runtimeEnvironments === previous.runtimeEnvironments &&
      // Legacy workspace selection may only learn its owner when the corresponding rows arrive.
      (state.activeWorkspaceExecutionHostId ||
        !state.activeWorktreeId ||
        (state.repos === previous.repos &&
          state.worktreesByRepo === previous.worktreesByRepo &&
          state.folderWorkspaces === previous.folderWorkspaces &&
          state.projectGroups === previous.projectGroups &&
          state.restoredRuntimeHostIdByWorkspaceSessionKey ===
            previous.restoredRuntimeHostIdByWorkspaceSessionKey))
    ) {
      return
    }
    const nextId = selectedEnvironmentId(state, startupPreference)
    const catalogPairing = pairingFor(state, nextId)
    const nextPairing =
      peer && peer.environmentId === nextId
        ? Math.max(peer.pairingRevision, catalogPairing ?? peer.pairingRevision)
        : catalogPairing
    if (environmentId !== nextId || pairingRevision !== nextPairing) {
      environmentId = nextId
      pairingRevision = nextPairing
      peer = undefined
      targetEpoch += 1
      changed()
    }
  })
  const offStatus = api.runtimeEnvironments.onStatusChanged((snapshot) => {
    if (
      snapshot.environmentId !== environmentId ||
      snapshot.verification === 'checking' ||
      (pairingRevision !== undefined && snapshot.pairingRevision < pairingRevision) ||
      (peer &&
        (snapshot.pairingRevision < peer.pairingRevision ||
          (snapshot.pairingRevision === peer.pairingRevision &&
            snapshot.sequence <= peer.sequence)))
    ) {
      return
    }
    const previous = peer
    const pairingAdvanced =
      pairingRevision !== undefined && snapshot.pairingRevision > pairingRevision
    peer = snapshot
    pairingRevision = snapshot.pairingRevision
    // The first answer may belong to our own probe. Reconcile only on a changed peer or verdict,
    // not on every status heartbeat (which would continually invalidate our own checks).
    if (
      pairingAdvanced ||
      (previous &&
        (previous.pairingRevision !== snapshot.pairingRevision ||
          previous.status?.runtimeId !== snapshot.status?.runtimeId ||
          previous.verification !== snapshot.verification ||
          previous.retired !== snapshot.retired))
    ) {
      targetEpoch += 1
      changed()
    }
  })
  changed()
  return () => {
    disposed = true
    offStore()
    offStatus()
    chatGate?.dispose()
  }
}
