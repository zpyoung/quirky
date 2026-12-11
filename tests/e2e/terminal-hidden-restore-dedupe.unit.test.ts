import { bindPtyConnectionTestMocks } from '../../src/renderer/src/components/terminal-pane/pty-connection-mocks.spec'
import {
  createRuntime,
  syncSinglePty
} from '../../src/main/runtime/quirky-runtime-test-fixtures.spec'
import { expect, it, vi } from 'vitest'
import { DaemonClient } from '../../src/main/daemon/client'
import { DaemonPtyAdapter } from '../../src/main/daemon/daemon-pty-adapter'
import { SessionOutputPlane } from '../../src/main/daemon/session-output-plane'
import { noopPtyIpcSurface, setPtyHostBindings } from '../../src/main/ipc/pty-host-bindings'
import { PtyPendingDataDrainQueue } from '../../src/main/ipc/pty-pending-data-drain-queue'
import { installPtySnapshotIpcHandlers } from '../../src/main/ipc/pty/ipc/snapshot'
import type { PtyApi } from '../../src/preload/api/pty-api'
import type { PtyMainBufferSnapshot } from '../../src/shared/pty-main-buffer-snapshot'
import { connectPanePty } from '../../src/renderer/src/components/terminal-pane/pty-connection'
import { _dispatchPtyModelRestoreNeededForTest } from '../../src/renderer/src/components/terminal-pane/pty-model-restore-channel'
import {
  flushTerminalOutput,
  requestTerminalBacklogRecovery
} from '../../src/renderer/src/lib/pane-manager/pane-terminal-output-scheduler'
import { buildPaneConnectionDeps } from '../../src/renderer/src/components/terminal-pane/pty-connection-test-deps'
import {
  installTerminalTestGlobals,
  restoreTerminalTestGlobals
} from '../../src/renderer/src/components/terminal-pane/pty-connection-test-environment'
import {
  createManager,
  createMockTransport,
  createPane,
  LEAF_1,
  terminalWriteText,
  type ConnectCallbacks
} from '../../src/renderer/src/components/terminal-pane/pty-connection-test-pane-fixtures'
import { createInitialStoreState } from '../../src/renderer/src/components/terminal-pane/pty-connection-test-store-fixtures'
import type { StoreState } from '../../src/renderer/src/components/terminal-pane/pty-connection-test-store-state'
import {
  flushAsyncTicks,
  renderHeadlessBuffer
} from '../../src/renderer/src/components/terminal-pane/pty-connection-test-async'

it('reconciles a daemon-ahead hidden snapshot only against the current pane stream', async ({
  onTestFinished
}) => {
  await installTerminalTestGlobals()
  onTestFinished(restoreTerminalTestGlobals)
  const ptyId = 'restored-pty'
  const cols = 80
  const rows = 8
  const daemon = new SessionOutputPlane({ cols, rows })
  const adapter = new DaemonPtyAdapter({ socketPath: '/unused', tokenPath: '/unused' })
  onTestFinished(() => {
    setPtyHostBindings({})
    adapter.dispose()
    daemon.disposeEmulator()
  })
  const runtime = createRuntime()
  runtime.setPtyController({
    write: () => false,
    kill: () => false,
    getForegroundProcess: async () => null,
    canProvideAuthoritativeBufferSnapshot: (id) => id === ptyId,
    serializeProviderBuffer: (id, opts) => adapter.getBufferSnapshot(id, opts)
  })
  syncSinglePty(runtime, ptyId)
  let seq = 0
  function emit(data: string): { seq: number; rawLength: number } {
    const start = seq
    seq += data.length
    daemon.emit({ data, rawStartSeq: start, rawEndSeq: seq, transformed: false })
    return { seq, rawLength: data.length }
  }
  const prefix = 'visible-before-hide\r\n'
  const hidden = 'hidden-catch-up\r\n'
  const recent = 'already-in-image\r\n'
  const split = 'split-'
  const suffix = 'new-suffix\r\n'
  const live = 'later-live\r\n'
  const prefixDelivery = emit(prefix)
  runtime.onPtyData(ptyId, prefix, prefixDelivery.rawLength)
  const hiddenDelivery = emit(hidden)
  const recentDelivery = emit(recent)
  const snapshotSeq = emit(split).seq
  const request = vi
    .spyOn(DaemonClient.prototype, 'request')
    .mockRejectedValue(new Error('Unexpected fixture request'))
    .mockImplementationOnce(async () => {
      // Main catches up partway while the control reply is in flight; its delivery queue is empty.
      runtime.onPtyData(ptyId, hidden, hiddenDelivery.rawLength)
      await daemon.flushParsedWrites()
      return { snapshot: daemon.getSnapshot() }
    })
  const snapshots: (PtyMainBufferSnapshot | null)[] = []
  // SAFETY: installTerminalTestGlobals provides the mocked preload PTY surface.
  const { api } = window as Window & { api: { pty: Pick<PtyApi, 'getMainBufferSnapshot'> } }
  const getSnapshot = vi.mocked(api.pty.getMainBufferSnapshot)
  setPtyHostBindings({
    ipc: {
      ...noopPtyIpcSurface,
      handle(channel, listener) {
        if (channel === 'pty:getMainBufferSnapshot') {
          getSnapshot.mockImplementation(async (id, opts) => {
            // SAFETY: the production handler for this channel returns this snapshot type and ignores the IPC event.
            const snapshot = (await listener(undefined as never, {
              id,
              opts
            })) as PtyMainBufferSnapshot | null
            snapshots.push(snapshot)
            return snapshot
          })
        }
      }
    }
  })
  installPtySnapshotIpcHandlers({
    runtime,
    pendingData: new PtyPendingDataDrainQueue(() => 'active')
  })

  const transport = createMockTransport(ptyId)
  const transports = [transport]
  const callbacksByOwner: ConnectCallbacks[] = []
  transport.connect.mockImplementation(async ({ callbacks, sessionId }) => {
    if (!callbacks) {
      throw new Error('Expected a renderer output binding')
    }
    callbacksByOwner.push(callbacks)
    if (sessionId) {
      callbacks.onError?.(`SSH_SESSION_EXPIRED: ${ptyId}`)
      return undefined
    }
    return { id: ptyId, incarnationId: 'current-incarnation' }
  })
  const store: StoreState = createInitialStoreState(() => store)
  store.settings = { ...store.settings, terminalMainSideEffectAuthority: true }
  let subscribers: ((state: StoreState) => void)[] = []
  const transportOptions: Record<string, unknown>[] = []
  bindPtyConnectionTestMocks({
    getState: () => store,
    getTransportQueue: () => transports,
    getTransportOptions: () => transportOptions,
    getStoreSubscribers: () => subscribers,
    setStoreSubscribers: (next) => {
      subscribers = next
    }
  })
  const isVisibleRef = { current: true }
  const deps = buildPaneConnectionDeps(() => store, {
    isVisibleRef,
    restoredLeafId: LEAF_1,
    restoredPtyIdByLeafId: { [LEAF_1]: ptyId }
  })
  const pane = createPane(1)
  pane.terminal.cols = cols
  pane.terminal.rows = rows
  const binding = connectPanePty(pane as never, createManager(1) as never, deps as never)
  onTestFinished(() => binding.dispose())
  await flushAsyncTicks(40)
  const [sendStale, sendCurrent] = callbacksByOwner.map((callbacks) => callbacks.onData)
  if (!sendStale || !sendCurrent) {
    throw new Error('Expected an expired reattach and a current stream under the same PTY id')
  }
  sendCurrent(prefix, prefixDelivery)
  isVisibleRef.current = false
  _dispatchPtyModelRestoreNeededForTest({
    id: ptyId,
    reason: 'hidden-drop',
    markerSeq: prefixDelivery.seq
  })
  expect(getSnapshot).not.toHaveBeenCalled()
  isVisibleRef.current = true
  requestTerminalBacklogRecovery(pane.terminal as never)
  await flushAsyncTicks(20)
  const capture = getSnapshot.mock.results[0]
  if (capture?.type !== 'return') {
    throw new Error('Expected reveal to request the daemon snapshot')
  }
  await capture.value
  await flushAsyncTicks(30)
  expect(request).toHaveBeenCalledExactlyOnceWith('getSnapshot', {
    sessionId: ptyId,
    scrollbackRows: 5000
  })
  expect(runtime.getPtyOutputSequence(ptyId)).toBe(hiddenDelivery.seq)
  expect(snapshots).toEqual([
    expect.objectContaining({
      seq: snapshotSeq,
      pendingDeliveryStartSeq: prefixDelivery.seq,
      source: 'headless'
    })
  ])

  const suffixDelivery = emit(suffix)
  // The prior callback carries a plausible next range; filtering by sequence alone cannot reject it.
  const stale = 'stale-owner!'
  sendStale(stale, { seq: snapshotSeq + stale.length, rawLength: stale.length })
  sendCurrent(recent, recentDelivery)
  sendCurrent(split + suffix, { seq: suffixDelivery.seq, rawLength: split.length + suffix.length })
  sendCurrent(live, emit(live))
  flushTerminalOutput(pane.terminal as never)
  await flushAsyncTicks(12)
  const writes = pane.terminal.write.mock.calls.map(([data]) => terminalWriteText(data))
  expect((await renderHeadlessBuffer(writes, cols, rows)).filter(Boolean)).toEqual([
    'visible-before-hide',
    'hidden-catch-up',
    'already-in-image',
    'split-new-suffix',
    'later-live'
  ])
  expect(getSnapshot).toHaveBeenCalledTimes(1)
})
