import { BrowserWindow, ipcMain } from 'electron'
import { z } from 'zod'
import { resolveEnvironment } from '../../../shared/runtime-environment-store'
import { resolveManagedRuntimeEnvironment } from './runtime-environment-managed-tunnel'
import { getPreferredPairedRuntimeConnection } from '../../../shared/runtime-environments'
import {
  RUNTIME_ENVIRONMENT_PORT_FORWARDS_CHANGED_CHANNEL,
  type RuntimeEnvironmentPortForwardsChanged
} from '../../../shared/runtime-environment-port-forward-channel'
import { NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY } from '../../../shared/workspace-ports-runtime-capabilities'
import type { Store } from '../../persistence'
import {
  addPairedPortForward,
  closePairedPortForwards,
  configurePairedPortForwards,
  ensurePairedPortForward,
  forgetPairedPortForwards,
  listPairedPortForwards,
  pairedPortForwardEnvironmentIds,
  removePairedPortForward,
  resetPairedPortForwardTunnel,
  restorePairedPortForwards,
  updatePairedPortForward
} from '../../ports/paired-port-forwards'
import {
  restoredPairedPortForwardMovesPending,
  takeRestoredPairedPortForwardMoves
} from '../../ports/paired-port-forward-saved'
import { onRuntimeEnvironmentStatusPublished } from './runtime-environment-status-owner'
import { trackRuntimeEnvironmentVerifiedTransitions } from './runtime-environment-verified-transitions'
import {
  isRuntimeEnvironmentManuallyDisconnected,
  RUNTIME_MANUALLY_DISCONNECTED_MESSAGE
} from './runtime-environment-manual-disconnect'
import { onRuntimeEnvironmentTransportGenerationRetired } from './runtime-environment-transport-generation'

const Port = z.number().int().min(1).max(65_535)
const EnvironmentId = z.string().trim().min(1).max(256)
const Label = z.string().max(256).optional()
const ForwardSpec = z.object({
  environmentId: EnvironmentId,
  localPort: Port,
  remoteHost: z.string().max(256),
  remotePort: Port,
  label: Label
})

// A person's disconnect stops the server's forwards; a transport swap only redials them.
onRuntimeEnvironmentTransportGenerationRetired((environmentId) => {
  if (isRuntimeEnvironmentManuallyDisconnected(environmentId)) {
    void closePairedPortForwards(environmentId)
    return
  }
  resetPairedPortForwardTunnel(environmentId)
})

// One restore pass each time a server comes back; an older server without forwarding restores none.
onRuntimeEnvironmentStatusPublished(
  trackRuntimeEnvironmentVerifiedTransitions((environmentId, snapshot) => {
    if (snapshot.status?.capabilities?.includes(NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY)) {
      void restorePairedPortForwards(environmentId)
    }
  })
)

/** Forwards are made only from this renderer's gestures; paired servers and agents have no route here. */
export function registerRuntimeEnvironmentPortForwardHandlers(options: {
  getUserDataPath: () => string
  store: Pick<Store, 'getPairedPortForwards' | 'setPairedPortForwards'>
}): void {
  configurePairedPortForwards({
    resolveConnection: async (environmentId, resolveOptions) => {
      if (isRuntimeEnvironmentManuallyDisconnected(environmentId)) {
        throw new Error(RUNTIME_MANUALLY_DISCONNECTED_MESSAGE)
      }
      // Managed SSH tunnels start only when dialing, never during lazy restore.
      const environment = resolveOptions?.prepare
        ? await resolveManagedRuntimeEnvironment(options.getUserDataPath(), environmentId)
        : resolveEnvironment(options.getUserDataPath(), environmentId)
      return getPreferredPairedRuntimeConnection(environment)
    },
    onChanged: publishPortForwardsChanged,
    saved: {
      all: () => options.store.getPairedPortForwards(),
      set: (environmentId, record) => options.store.setPairedPortForwards(environmentId, record)
    }
  })
  ipcMain.handle('runtimeEnvironments:listPortForwards', () => listPairedPortForwards())
  ipcMain.handle('runtimeEnvironments:addPortForward', (_event, input: unknown) =>
    addPairedPortForward(ForwardSpec.parse(input))
  )
  ipcMain.handle('runtimeEnvironments:updatePortForward', (_event, input: unknown) =>
    updatePairedPortForward(ForwardSpec.extend({ id: z.string().min(1).max(64) }).parse(input))
  )
  ipcMain.handle('runtimeEnvironments:removePortForward', (_event, input: unknown) =>
    removePairedPortForward(z.object({ id: z.string().min(1).max(64) }).parse(input).id)
  )
  ipcMain.handle('runtimeEnvironments:ensurePortForward', (_event, input: unknown) =>
    ensurePairedPortForward(
      z
        .object({
          environmentId: EnvironmentId,
          remotePort: Port,
          label: Label,
          verify: z.boolean().optional()
        })
        .parse(input)
    )
  )
  ipcMain.handle('runtimeEnvironments:takeRestoredPortForwardMoves', () =>
    takeRestoredPairedPortForwardMoves()
  )
}

/** The CLI can remove a pairing from the registry directly, even while this desktop is closed; its
 *  forwards stop listening here and are forgotten too. `known` is null when removal is unproven. */
export async function forgetPortForwardsOfRemovedEnvironments(
  known: ReadonlySet<string> | null
): Promise<void> {
  if (!known) {
    return
  }
  const removed = pairedPortForwardEnvironmentIds().filter((id) => !known.has(id))
  await Promise.all(removed.map((id) => forgetPairedPortForwards(id))).catch((error: unknown) => {
    console.warn("[runtime-environments] Forgetting removed servers' forwards failed:", error)
  })
}

function publishPortForwardsChanged(environmentId: string): void {
  const payload: RuntimeEnvironmentPortForwardsChanged = {
    environmentId,
    forwards: listPairedPortForwards(environmentId),
    ...(restoredPairedPortForwardMovesPending() ? { movesPending: true as const } : {})
  }
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) {
      continue
    }
    try {
      window.webContents.send(RUNTIME_ENVIRONMENT_PORT_FORWARDS_CHANGED_CHANNEL, payload)
    } catch {
      // A renderer can disappear between isDestroyed() and send().
    }
  }
}
