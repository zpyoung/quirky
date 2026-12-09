import { getPtyIpc } from '../../pty-host-bindings'
import type { QuirkyRuntimeService } from '../../../runtime/quirky-runtime'
import type { PtyMainBufferSnapshot } from '../../../../shared/pty-main-buffer-snapshot'
import { tryGetProviderForPty } from '../provider/registry'
import { providerSnapshotRequiredPtys } from '../delivery/visibility-state'
import type { PtyPendingDataDrainQueue } from '../../pty-pending-data-drain-queue'
import {
  getPtyRendererDeliveryDebugSnapshot,
  installPowerSignalBreadcrumbs,
  resetPtyRendererDeliveryDebug,
  type PtyRendererDeliveryDebugSnapshot
} from '../delivery/debug'

function normalizeSnapshotScrollbackRows(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined
  }
  return Math.max(0, Math.min(50_000, Math.floor(value)))
}

export function installPtySnapshotIpcHandlers(deps: {
  runtime?: QuirkyRuntimeService
  pendingData: PtyPendingDataDrainQueue
}): void {
  const ipcMain = getPtyIpc()
  const { runtime, pendingData } = deps

  ipcMain.handle(
    'pty:getMainBufferSnapshot',
    async (
      _event,
      args: { id?: unknown; opts?: { scrollbackRows?: unknown } }
    ): Promise<PtyMainBufferSnapshot | null> => {
      if (!runtime || typeof args?.id !== 'string' || args.id.length === 0) {
        return null
      }
      const scrollbackRows = normalizeSnapshotScrollbackRows(args.opts?.scrollbackRows)
      try {
        const runtimeSeqBeforeSnapshot = runtime.getPtyOutputSequence(args.id)
        const providerSnapshotRequired = providerSnapshotRequiredPtys.has(args.id)
        const providerSnapshot = providerSnapshotRequired
          ? await tryGetProviderForPty(args.id)?.getBufferSnapshot?.(args.id, {
              scrollbackRows
            })
          : null
        // Why: after a data gap main holds only the retained tail; returning it as a full snapshot would erase older scrollback.
        if (providerSnapshotRequired && !providerSnapshot) {
          return null
        }
        const image =
          providerSnapshot ??
          (await runtime.serializeHiddenOutputRecoveryBuffer(args.id, {
            scrollbackRows
          }))
        if (!image) {
          return null
        }
        // images drop OSC palette mutations whatever their source; main's model also tracks theme pushes
        const colorState = runtime.readHeadlessTerminalColorState(args.id, runtimeSeqBeforeSnapshot)
        const snapshot = colorState ? { ...image, colorState } : image
        if (typeof snapshot.seq !== 'number') {
          return snapshot
        }
        // Why: the renderer's post-restore dedupe needs this pending-queue bound, or a stale baseline swallows new chunks whose seq sits below the snapshot counter.
        const pending = pendingData.get(args.id)
        if (pending && typeof pending.startSeq !== 'number') {
          // Why: a seq-less backlog cannot be bounded — stay conservative.
          return snapshot
        }
        return {
          ...snapshot,
          pendingDeliveryStartSeq: Math.min(
            pending?.startSeq ?? (providerSnapshot ? runtimeSeqBeforeSnapshot : snapshot.seq),
            snapshot.seq
          )
        }
      } catch {
        return null
      }
    }
  )

  // Why: main owns side effects, so this replay restores title state only — never historical bells/completions (no-attention-replay rule, terminal-side-effect-authority.md).
  ipcMain.handle('pty:sideEffectSnapshot', (_event, args: { id: string }) => {
    if (!runtime || typeof args?.id !== 'string' || args.id.length === 0) {
      return null
    }
    return runtime.getTerminalSideEffectSnapshot(args.id)
  })

  installPowerSignalBreadcrumbs()
  ipcMain.handle('pty:getRendererDeliveryDebugSnapshot', (): PtyRendererDeliveryDebugSnapshot => {
    return getPtyRendererDeliveryDebugSnapshot()
  })
  ipcMain.handle('pty:resetRendererDeliveryDebug', (): void => {
    resetPtyRendererDeliveryDebug()
  })
}
