import { ipcMain } from 'electron'
import {
  enrichSshForwardEntries,
  getWorktreeIdsForConnection
} from '../../ports/ssh-advertised-url-enrichment'
import {
  connectionManager,
  getCurrentMainWindow,
  persistedStore,
  portForwardManager
} from './ssh-ipc-context'
import { persistPortForwards } from './ssh-port-forward-persistence'
import { sshPortForwardChangeKey } from './ssh-managed-port-forward-restore'
import { clearForwardFailure, listUnrestoredPortForwards } from './ssh-port-forward-unrestored'
import { PortForwardTornDownError } from '../../ssh/port-forwarding/ssh-port-forward'
import { addForwardOnFreeLocalPort } from '../../ssh/port-forwarding/forward-local-port-choice'
import { serializePortForwardChange } from '../../ssh/port-forwarding/port-forward-change-queue'
import { forwardKey } from '../../ssh/port-forwarding/saved-port-forward-list'
import { savedForwardLocalPorts } from '../../ports/paired-port-forward-saved'
import { loopbackPortForwardDialHost } from '../../../shared/port-forward-loopback-host'
import { broadcastPortForwards, enrichDetected } from './ssh-renderer-broadcast'

// Covers a fresh OpenSSH login through a jump host; past it the click reports a failure.
const FORWARD_LISTENER_TIMEOUT_MS = 20_000

export function registerSshPortForwardHandlers(): void {
  ipcMain.handle(
    'ssh:addPortForward',
    async (
      _event,
      args: {
        targetId: string
        localPort: number
        remoteHost: string
        remotePort: number
        label?: string
      }
    ) =>
      serializePortForwardChange(sshPortForwardChangeKey(args.targetId), async () => {
        const conn = connectionManager!.getConnection(args.targetId)
        if (!conn) {
          throw new Error(`SSH connection "${args.targetId}" not found`)
        }
        const entry = await portForwardManager!.addForward(
          args.targetId,
          conn,
          args.localPort,
          args.remoteHost,
          args.remotePort,
          args.label
        )
        // A forward the user adds again starts a fresh backoff.
        clearForwardFailure(args.targetId, entry)
        persistPortForwards(args.targetId)
        broadcastPortForwards(getCurrentMainWindow, args.targetId)
        return entry
      })
  )

  // The renderer calls this only from a person's click on the host's localhost link or port.
  ipcMain.handle(
    'ssh:ensurePortForward',
    (_event, args: { targetId: string; remotePort: number }) => {
      const targetId = typeof args?.targetId === 'string' ? args.targetId : ''
      const remotePort = args?.remotePort
      if (!targetId || !Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65_535) {
        throw new Error('Invalid port forward request')
      }
      return serializePortForwardChange(sshPortForwardChangeKey(targetId), async () => {
        const conn = connectionManager!.getConnection(targetId)
        if (!conn) {
          throw new Error(`SSH connection "${targetId}" not found`)
        }
        const existing = portForwardManager!
          .listForwards(targetId)
          .find(
            (forward) =>
              forward.remotePort === remotePort &&
              loopbackPortForwardDialHost(forward.remoteHost) !== null &&
              portForwardManager!.isForwardServing(forward.id, conn)
          )
        if (existing) {
          return { entry: existing, created: false }
        }
        const entry = await addForwardOnFreeLocalPort({
          remotePort,
          add: (localPort) =>
            portForwardManager!.addForward(targetId, conn, localPort, 'localhost', remotePort),
          remove: (id) => portForwardManager!.removeForwardAndWait(id),
          // SSH forwards listen on 127.0.0.1 only.
          holdsIpv6Loopback: false,
          // Persisting a new forward on a saved one's port would also drop that saved mapping.
          reservedLocalPorts: savedForwardLocalPorts(),
          // The caller opens the address next; a slow SSH login must not hand it a port nothing answers yet.
          listening: {
            timeoutMs: FORWARD_LISTENER_TIMEOUT_MS,
            isOpen: (started) =>
              portForwardManager!
                .listForwards(targetId)
                .some((forward) => forward.id === started.id)
          }
        })
        persistPortForwards(targetId)
        broadcastPortForwards(getCurrentMainWindow, targetId)
        return { entry, created: true }
      })
    }
  )

  ipcMain.handle(
    'ssh:updatePortForward',
    async (
      _event,
      args: {
        id: string
        targetId: string
        localPort: number
        remoteHost: string
        remotePort: number
        label?: string
      }
    ) =>
      serializePortForwardChange(sshPortForwardChangeKey(args.targetId), async () => {
        const conn = connectionManager!.getConnection(args.targetId)
        if (!conn) {
          throw new Error(`SSH connection "${args.targetId}" not found`)
        }
        const previous = portForwardManager!
          .listForwards(args.targetId)
          .find((forward) => forward.id === args.id)
        try {
          const entry = await portForwardManager!.updateForward(
            args.id,
            conn,
            args.localPort,
            args.remoteHost,
            args.remotePort,
            args.label
          )
          clearForwardFailure(entry.connectionId, entry)
          if (previous) {
            clearForwardFailure(entry.connectionId, previous)
          }
          persistPortForwards(entry.connectionId, previous)
          broadcastPortForwards(getCurrentMainWindow, entry.connectionId)
          return entry
        } catch (err) {
          // Why: a Disconnect emptied the runtime list; saving it would erase the target's forwards.
          if (!(err instanceof PortForwardTornDownError)) {
            persistPortForwards(args.targetId)
          }
          // Why: edit/rollback may have failed, so resync renderer to actual runtime state.
          broadcastPortForwards(getCurrentMainWindow, args.targetId)
          throw err
        }
      })
  )

  ipcMain.handle('ssh:removePortForward', async (_event, args: { id: string }) => {
    const targetId = portForwardManager!
      .listForwards()
      .find((forward) => forward.id === args.id)?.connectionId
    if (!targetId) {
      return null
    }
    return serializePortForwardChange(sshPortForwardChangeKey(targetId), async () => {
      // An edit queued ahead may have replaced this entry, or moved it to another host.
      const current = portForwardManager!
        .listForwards(targetId)
        .find((forward) => forward.id === args.id)
      if (!current) {
        return null
      }
      const removed = await portForwardManager!.removeForwardAndWait(args.id)
      if (removed) {
        clearForwardFailure(removed.connectionId, removed)
        persistPortForwards(removed.connectionId, removed)
        broadcastPortForwards(getCurrentMainWindow, removed.connectionId)
      }
      return removed
    })
  })

  ipcMain.handle('ssh:listUnrestoredPortForwards', (_event, args: { targetId: string }) =>
    listUnrestoredPortForwards(args.targetId)
  )

  // A saved forward that never started has no live id, so it is removed by its mapping.
  ipcMain.handle(
    'ssh:removeSavedPortForward',
    (
      _event,
      args: { targetId: string; localPort: number; remoteHost: string; remotePort: number }
    ) =>
      serializePortForwardChange(sshPortForwardChangeKey(args.targetId), async () => {
        const { targetId, ...mapping } = args
        // A restore queued ahead may have opened it since the row was drawn; close that too.
        const live = portForwardManager!
          .listForwards(targetId)
          .find((forward) => forwardKey(forward) === forwardKey(mapping))
        if (live) {
          await portForwardManager!.removeForwardAndWait(live.id)
        }
        persistPortForwards(targetId, mapping)
        clearForwardFailure(targetId, mapping)
        broadcastPortForwards(getCurrentMainWindow, targetId)
      })
  )

  ipcMain.handle('ssh:listPortForwards', (_event, args?: { targetId?: string }) => {
    const all = portForwardManager!.listForwards(args?.targetId)
    if (!persistedStore || !args?.targetId) {
      // Why: cross-target entries can't be mapped to worktrees in one call, so serve the raw list.
      return all
    }
    return enrichSshForwardEntries(all, getWorktreeIdsForConnection(persistedStore, args.targetId))
  })

  ipcMain.handle('ssh:listDetectedPorts', (_event, args: { targetId: string }) => {
    // Detected ports came from the relay's port scanner; a managed host reports them through its runtime.
    return enrichDetected(args.targetId, [])
  })
}
