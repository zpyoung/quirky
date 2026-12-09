import type { BrowserWindow } from 'electron'
import type { SavedPortForward } from '../../../shared/ssh-types'
import { getSshTargetRegistryStore } from '../../ssh/targets/ssh-target-registry'
import { PortForwardTornDownError } from '../../ssh/port-forwarding/ssh-port-forward'
import {
  forwardKey,
  nextSavedPortForwards,
  type ForwardMapping
} from '../../ssh/port-forwarding/saved-port-forward-list'
import { connectionManager, portForwardManager } from './ssh-ipc-context'
import { broadcastPortForwards } from './ssh-renderer-broadcast'
import {
  isForwardBackingOff,
  recordForwardFailure,
  recordForwardStarted
} from './ssh-port-forward-unrestored'

/**
 * Saves the live forwards plus every saved one not live, so a forward a restart left unrestored
 * survives a later add or edit. `dropped` names the one forward the user removed or edited away.
 */
export function persistPortForwards(targetId: string, dropped?: ForwardMapping): void {
  const active = portForwardManager!.listForwards(targetId)
  const existing = getSshTargetRegistryStore()!.getTarget(targetId)?.portForwards ?? []
  const saved: SavedPortForward[] = nextSavedPortForwards(
    active,
    existing,
    dropped ? [dropped] : []
  )
  getSshTargetRegistryStore()!.updateTarget(targetId, {
    portForwards: saved.length > 0 ? saved : undefined
  })
}

/** Whether every saved forward has a live runtime entry. */
export function savedPortForwardsAllLive(targetId: string): boolean {
  const live = new Set(portForwardManager!.listForwards(targetId).map(forwardKey))
  const saved = getSshTargetRegistryStore()!.getTarget(targetId)?.portForwards ?? []
  return saved.every((forward) => live.has(forwardKey(forward)))
}

export async function restorePortForwards(
  targetId: string,
  getMainWindow: () => BrowserWindow | null
): Promise<void> {
  const target = getSshTargetRegistryStore()!.getTarget(targetId)
  if (!target?.portForwards?.length) {
    return
  }
  const conn = connectionManager!.getConnection(targetId)
  if (!conn) {
    return
  }
  // Why: a forward bound to the replaced transport still holds its local port but reaches nothing.
  await portForwardManager!.closeStaleForwards(targetId, conn)
  const live = new Set(portForwardManager!.listForwards(targetId).map(forwardKey))

  for (const saved of target.portForwards) {
    if (live.has(forwardKey(saved)) || isForwardBackingOff(targetId, saved)) {
      continue
    }
    // Why: a reconnect mid-loop swaps the connection object; bail on identity change so we don't add forwards to a stale conn (leaking listeners).
    if (connectionManager!.getConnection(targetId) !== conn) {
      return
    }
    try {
      const entry = await portForwardManager!.addForward(
        targetId,
        conn,
        saved.localPort,
        saved.remoteHost,
        saved.remotePort,
        saved.label
      )
      // Why: a disconnect during the add already swept this target's forwards; this one came after.
      if (connectionManager!.getConnection(targetId) !== conn) {
        await portForwardManager!.removeForwardAndWait(entry.id)
        return
      }
      recordForwardStarted(targetId, saved)
    } catch (err) {
      // A teardown or reconnect cancelled this start; the next transport retries without a backoff.
      if (
        err instanceof PortForwardTornDownError ||
        conn.isDisposed() ||
        connectionManager!.getConnection(targetId) !== conn
      ) {
        return
      }
      recordForwardFailure(targetId, saved, err)
      console.warn(
        `[ssh] Failed to restore forward :${saved.localPort} → ${saved.remoteHost}:${saved.remotePort}: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  persistPortForwards(targetId)
  broadcastPortForwards(getMainWindow, targetId)
}
