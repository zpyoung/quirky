import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { setupPtyIpcSuite } from './pty-ipc-test-harness'
import { registerPtyHandlers } from './pty/register-handlers'
import type { GlobalSettings } from '../../shared/global-settings-types'
import type { RuntimePtyController } from '../runtime/runtime-pty-controller-contract'
import { onMock, spawnMock } from './pty-ipc-mock-registry'
import { HIDDEN_TAIL_MAX_CHARS, HIDDEN_TAIL_MAX_TOTAL_CHARS } from './pty/delivery/constants'
import { clearProviderPtyState } from './pty/provider/state-cleanup'
import { deletePtyOwnership } from './pty/provider/ownership-state'

// STA-4869 — main's hidden-delivery drop latch retires on the renderer's
// applied-ack, never on serving the snapshot. Serving proves only that main
// answered: the pane can dispose across the multi-MB serialize + IPC round trip
// (tab/split/worktree switch, renderer reload), and a snapshot nobody painted
// heals nothing. Anything that retires the latch earlier spends the last
// recovery signal on a marker no view will ever receive.

vi.mock('electron', () => import('./pty-ipc-mock-registry').then((m) => m.electronModuleMock()))
vi.mock('fs', () => import('./pty-ipc-mock-registry').then((m) => m.fsModuleMock()))
vi.mock('node-pty', () => import('./pty-ipc-mock-registry').then((m) => m.nodePtyModuleMock()))
vi.mock('node:child_process', async (importOriginal) =>
  (await import('./pty-ipc-mock-registry')).childProcessModuleMock(await importOriginal())
)
vi.mock('../opencode/hook-service', () =>
  import('./pty-ipc-mock-registry').then((m) => m.openCodeHookServiceModuleMock())
)
vi.mock('../mimo/hook-service', () =>
  import('./pty-ipc-mock-registry').then((m) => m.mimoHookServiceModuleMock())
)
vi.mock('../agent-hooks/server', () =>
  import('./pty-ipc-mock-registry').then((m) => m.agentHookServerModuleMock())
)
vi.mock('../pi/titlebar-extension-service', () =>
  import('./pty-ipc-mock-registry').then((m) => m.piTitlebarExtensionModuleMock())
)
vi.mock('../pwsh', () => import('./pty-ipc-mock-registry').then((m) => m.pwshModuleMock()))
vi.mock('../wsl', async (importOriginal) =>
  (await import('./pty-ipc-mock-registry')).wslModuleMock(await importOriginal())
)
vi.mock('../cli/linux-terminal-quirky-cli-shim', () =>
  import('./pty-ipc-mock-registry').then((m) => m.linuxCliShimModuleMock())
)
vi.mock('../memory/pty-registry', () =>
  import('./pty-ipc-mock-registry').then((m) => m.ptyRegistryModuleMock())
)
vi.mock('../agent-hooks/migration-unsupported-pty-state', () =>
  import('./pty-ipc-mock-registry').then((m) => m.migrationUnsupportedPtyModuleMock())
)
vi.mock('../codex/codex-pane-account-registry', () =>
  import('./pty-ipc-mock-registry').then((m) => m.codexPaneAccountRegistryModuleMock())
)
vi.mock('../codex/codex-state-db-backfill-recovery', () =>
  import('./pty-ipc-mock-registry').then((m) => m.codexBackfillRecoveryModuleMock())
)

describe('registerPtyHandlers hidden-output restore ack', () => {
  const {
    handlers,
    mainWindow,
    mainWindowIpcEvent,
    createMockProc,
    getMainFrameNavigationListener,
    getPtyResizeListener,
    getPtySetDeliveryInterestListener,
    installObservableDaemonTestProvider,
    getPtySetHiddenRendererPtyListener,
    getPtyHiddenOutputRestoreAppliedListener
  } = setupPtyIpcSuite()

  function buildRuntime(): Record<string, unknown> {
    return {
      setPtyController: vi.fn(),
      registerPty: vi.fn(),
      noteTerminalSpawnCommand: vi.fn(),
      onPtySpawned: vi.fn(),
      onPtyExit: vi.fn(),
      onPtyData: vi.fn(() => 42),
      getPtyOutputSequence: vi.fn(() => 42),
      readHeadlessTerminalColorState: () => undefined,
      hasRemoteTerminalViewSubscriber: vi.fn(() => false),
      createPreAllocatedTerminalHandle: vi.fn(() => 'terminal-handle-1'),
      registerPreAllocatedHandleForPty: vi.fn(),
      serializeHiddenOutputRecoveryBuffer: vi.fn(async () => ({
        data: 'retained while hidden',
        cols: 80,
        rows: 24,
        seq: 42
      }))
    }
  }

  /** Registers the handlers against the suite's mock window and spawns one daemon PTY. */
  async function registerAndSpawnDaemonPty(runtime: Record<string, unknown>): Promise<string> {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the suite's mock window and this runtime stub implement every member the spawn path touches.
    registerPtyHandlers(mainWindow as never, runtime as never)
    return spawnPty({ sessionId: 'daemon-session' })
  }

  async function spawnPty(args: { sessionId?: string; cwd?: string }): Promise<string> {
    const spawn = handlers.get('pty:spawn')
    if (!spawn) {
      throw new Error('missing pty:spawn handler')
    }
    const result: unknown = await spawn(null, {
      cols: 80,
      rows: 24,
      ...args
    })
    if (
      !result ||
      typeof result !== 'object' ||
      !('id' in result) ||
      typeof result.id !== 'string'
    ) {
      throw new Error('pty:spawn returned no id')
    }
    return result.id
  }

  /** The drop episode main put on its most recent restore marker. */
  function lastMarkerEpisode(): number {
    const markers = mainWindow.webContents.send.mock.calls.filter(
      (call: unknown[]) => call[0] === 'pty:modelRestoreNeeded'
    )
    const payload: unknown = markers.at(-1)?.[1]
    if (
      !payload ||
      typeof payload !== 'object' ||
      !('hiddenDropEpisode' in payload) ||
      typeof payload.hiddenDropEpisode !== 'number'
    ) {
      throw new Error('no restore marker carried a drop episode')
    }
    return payload.hiddenDropEpisode
  }

  /** One gated drop episode on a fresh daemon PTY, with the marker count reset. */
  async function armDropLatch(): Promise<{
    id: string
    setHidden: (event: unknown, args: { id: string; hidden: boolean }) => void
    restoreMarkers: () => number
  }> {
    const daemon = installObservableDaemonTestProvider()
    const result = { id: await registerAndSpawnDaemonPty(buildRuntime()) }
    const setHidden = getPtySetHiddenRendererPtyListener()
    mainWindow.webContents.send.mockClear()

    setHidden(null, { id: result.id, hidden: true })
    daemon.emitData(result.id, 'hidden output')
    vi.advanceTimersByTime(50)
    const restoreMarkers = (): number =>
      mainWindow.webContents.send.mock.calls.filter(
        (call: unknown[]) => call[0] === 'pty:modelRestoreNeeded'
      ).length
    expect(restoreMarkers()).toBe(1)
    return { id: result.id, setHidden, restoreMarkers }
  }

  it('retires drop memory on the applied ack, not on unhide or on serving the snapshot', async () => {
    vi.useFakeTimers()
    try {
      const { id, setHidden, restoreMarkers } = await armDropLatch()
      const getSnapshot = handlers.get('pty:getMainBufferSnapshot')!
      const ackApplied = getPtyHiddenOutputRestoreAppliedListener()

      // A pane retiring while hidden unhides after unregistering its marker
      // handler, so the first unhide marker reaches nobody. The replacement's
      // own unhide must still be able to ask for the restore.
      setHidden(null, { id, hidden: false })
      setHidden(null, { id, hidden: false })
      expect(restoreMarkers()).toBe(3)
      expect(mainWindow.webContents.send).toHaveBeenLastCalledWith('pty:modelRestoreNeeded', {
        id,
        hiddenDropEpisode: expect.any(Number),
        reason: 'unhide',
        markerSeq: 42
      })

      // Serving the snapshot proves only that main answered — the asking pane
      // can still die before it paints.
      await expect(getSnapshot(null, { id })).resolves.toMatchObject({
        data: 'retained while hidden'
      })
      setHidden(null, { id, hidden: false })
      expect(restoreMarkers()).toBe(4)

      // The ack says the bytes are on screen: no marker storm afterwards.
      ackApplied(null, { id, hiddenDropEpisode: lastMarkerEpisode() })
      setHidden(null, { id, hidden: false })
      setHidden(null, { id, hidden: false })
      expect(restoreMarkers()).toBe(4)
    } finally {
      vi.useRealTimers()
    }
  })

  it('re-arms the marker for a fresh drop episode after the ack', async () => {
    vi.useFakeTimers()
    try {
      const daemon = installObservableDaemonTestProvider()
      const result = { id: await registerAndSpawnDaemonPty(buildRuntime()) }
      const setHidden = getPtySetHiddenRendererPtyListener()
      const ackApplied = getPtyHiddenOutputRestoreAppliedListener()
      mainWindow.webContents.send.mockClear()

      setHidden(null, { id: result.id, hidden: true })
      daemon.emitData(result.id, 'hidden output')
      vi.advanceTimersByTime(50)
      setHidden(null, { id: result.id, hidden: false })
      ackApplied(null, { id: result.id, hiddenDropEpisode: lastMarkerEpisode() })

      setHidden(null, { id: result.id, hidden: true })
      daemon.emitData(result.id, 'hidden again')
      vi.advanceTimersByTime(50)

      // hidden-drop, unhide, then the fresh episode's hidden-drop.
      expect(
        mainWindow.webContents.send.mock.calls.filter(
          (call: unknown[]) => call[0] === 'pty:modelRestoreNeeded'
        ).length
      ).toBe(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores a repeat ack and an ack for a PTY it knows nothing about', async () => {
    vi.useFakeTimers()
    try {
      const { id, setHidden, restoreMarkers } = await armDropLatch()
      const ackApplied = getPtyHiddenOutputRestoreAppliedListener()

      // Another pane's ack must never retire this PTY's drop memory.
      ackApplied(null, { id: 'some-other-pty' })
      ackApplied(null, {})
      ackApplied(null, { id: '' })
      ackApplied(null, { id: 42 })
      setHidden(null, { id, hidden: false })
      expect(restoreMarkers()).toBe(2)

      // An ack naming no episode, or a stale one, cannot prove it covered this gap.
      ackApplied(null, { id })
      ackApplied(null, { id, hiddenDropEpisode: lastMarkerEpisode() - 1 })
      setHidden(null, { id, hidden: false })
      expect(restoreMarkers()).toBe(3)

      const episode = lastMarkerEpisode()
      ackApplied(null, { id, hiddenDropEpisode: episode })
      ackApplied(null, { id, hiddenDropEpisode: episode })
      setHidden(null, { id, hidden: false })
      expect(restoreMarkers()).toBe(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps drop memory armed when the snapshot is refused', async () => {
    vi.useFakeTimers()
    try {
      const daemon = installObservableDaemonTestProvider()
      const runtime = buildRuntime()
      runtime.serializeHiddenOutputRecoveryBuffer = vi.fn(async () => null)
      const result = { id: await registerAndSpawnDaemonPty(runtime) }
      const setHidden = getPtySetHiddenRendererPtyListener()
      mainWindow.webContents.send.mockClear()

      setHidden(null, { id: result.id, hidden: true })
      daemon.emitData(result.id, 'hidden output')
      vi.advanceTimersByTime(50)

      // Why: a refused snapshot painted nothing, so the next reveal still owes
      // the renderer a restore signal.
      expect(
        await handlers.get('pty:getMainBufferSnapshot')!(null, {
          id: result.id
        })
      ).toBeNull()
      setHidden(null, { id: result.id, hidden: false })
      expect(mainWindow.webContents.send).toHaveBeenLastCalledWith('pty:modelRestoreNeeded', {
        id: result.id,
        hiddenDropEpisode: expect.any(Number),
        reason: 'unhide',
        markerSeq: 42
      })
    } finally {
      vi.useRealTimers()
    }
  })

  describe('mounted hidden-output tail', () => {
    function registerTailRuntime(settings: Partial<GlobalSettings> = {}, hasRemoteView = false) {
      vi.useFakeTimers()
      const output = new Map<string, number>()
      const getPtyOutputSequence = (id: string) => output.get(id) ?? 0
      const advance = (id: string, chars: number): number => {
        const seq = getPtyOutputSequence(id) + chars
        output.set(id, seq)
        return seq
      }
      const setPtyController = vi.fn<(controller: RuntimePtyController) => void>()
      const runtime = {
        ...buildRuntime(),
        setPtyController,
        onPtyData: (id: string, _data: string, _at: number, chars: number) => advance(id, chars),
        getPtyOutputSequence,
        notePtyDataGap: advance,
        onPtyExit: (id: string) => output.delete(id),
        hasRemoteTerminalViewSubscriber: () => hasRemoteView,
        isResizeSuppressed: () => false,
        getDriver: () => ({ kind: 'desktop' }),
        onExternalPtyResize: vi.fn(),
        clearHeadlessTerminalBuffer: async () => {},
        resetHeadlessTerminalInputModes: async () => {},
        preAllocateHandleForPty: () => 'terminal-handle-1'
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these IPC doubles provide the window, settings, and runtime members the tested paths read.
      registerPtyHandlers(
        mainWindow as never,
        runtime as never,
        undefined,
        (() => settings) as never
      )
      return setPtyController.mock.calls[0][0]
    }

    function setHidden(id: string, hidden: boolean, retainTail = true): void {
      getPtySetHiddenRendererPtyListener()(
        mainWindowIpcEvent,
        hidden ? { id, hidden, retainTail } : { id, hidden }
      )
    }

    function restoreMarkers(): unknown[] {
      return mainWindow.webContents.send.mock.calls
        .filter(([channel]) => channel === 'pty:modelRestoreNeeded')
        .map(([, payload]) => payload)
    }

    function expectPlainReveal(id: string): void {
      const hiddenDropEpisode = lastMarkerEpisode()
      setHidden(id, false)
      expect(restoreMarkers().at(-1)).toEqual({
        id,
        reason: 'unhide',
        markerSeq: expect.any(Number),
        hiddenDropEpisode
      })
    }

    function cleanupPtyAfterTest(id: string): void {
      onTestFinished(() => {
        clearProviderPtyState(id)
        deletePtyOwnership(id)
      })
    }

    async function createDaemonPane(settings?: Partial<GlobalSettings>, hasRemoteView = false) {
      const daemon = installObservableDaemonTestProvider()
      const controller = registerTailRuntime(settings, hasRemoteView)
      const id = await spawnPty({ sessionId: 'tail-reveal-session' })
      cleanupPtyAfterTest(id)
      mainWindow.webContents.send.mockClear()
      return { id, daemon, controller }
    }

    it('offers contiguous bytes and the grid only once, but keeps the episode until painted ACK', async () => {
      const { id, daemon } = await createDaemonPane()
      const visible = 'visible\r\n'
      const hidden = 'tick 1\r\n\x1b[32mtick 2\x1b[0m\r\n'
      daemon.emitData(id, visible)
      vi.advanceTimersByTime(50)
      setHidden(id, true)
      daemon.emitData(id, hidden.slice(0, 10))
      daemon.emitData(id, hidden.slice(10))
      vi.advanceTimersByTime(50)
      expect(restoreMarkers()).toEqual([])
      expect(
        mainWindow.webContents.send.mock.calls.filter(([channel]) => channel === 'pty:data')
      ).toEqual([['pty:data', expect.objectContaining({ id, data: visible, seq: visible.length })]])

      setHidden(id, false)
      expect(restoreMarkers()).toEqual([
        {
          id,
          reason: 'unhide',
          markerSeq: visible.length + hidden.length,
          hiddenDropEpisode: expect.any(Number),
          hiddenTail: {
            data: hidden,
            startSeq: visible.length,
            endSeq: visible.length + hidden.length,
            cols: 80,
            rows: 24
          }
        }
      ])
      expectPlainReveal(id)
      getPtyHiddenOutputRestoreAppliedListener()(mainWindowIpcEvent, {
        id,
        hiddenDropEpisode: lastMarkerEpisode()
      })
      setHidden(id, false)
      expect(restoreMarkers()).toHaveLength(2)
    })

    it.each([
      ['an oversized append', 'x'.repeat(HIDDEN_TAIL_MAX_CHARS), undefined],
      ['a transformed span', 'filtered', { transformed: true }],
      ['a raw-length mismatch', 'shortened', { sequenceChars: 15 }],
      ['a query copy', '\x1b[6n', { sequenceChars: 0 }]
    ] as const)('releases the withheld marker on %s', async (_name, data, metadata) => {
      const { id, daemon } = await createDaemonPane()
      setHidden(id, true)
      daemon.emitData(id, 'small')
      expect(restoreMarkers()).toEqual([])

      daemon.emitData(id, data, metadata)
      expect(restoreMarkers()).toEqual([
        {
          id,
          reason: 'hidden-drop',
          markerSeq:
            'small'.length +
            (metadata && 'sequenceChars' in metadata ? metadata.sequenceChars : data.length),
          hiddenDropEpisode: expect.any(Number)
        }
      ])
      expectPlainReveal(id)
    })

    it('uses the existing gap marker to release the withheld episode before the kept provider span', async () => {
      const { id, daemon } = await createDaemonPane()
      setHidden(id, true)
      daemon.emitData(id, 'small')
      daemon.emitDataGap(id, 20)
      daemon.emitData(id, 'kept')

      expect(restoreMarkers()).toEqual([
        {
          id,
          reason: 'hidden-drop',
          markerSeq: 25,
          hiddenDropEpisode: expect.any(Number)
        }
      ])
      expectPlainReveal(id)
    })

    it('does not treat queued pre-hide bytes as a replayable part of the episode', async () => {
      const { id, daemon } = await createDaemonPane()
      daemon.emitData(id, 'queued')
      setHidden(id, true)
      daemon.emitData(id, 'hidden')
      expect(restoreMarkers()).toEqual([
        {
          id,
          reason: 'hidden-drop',
          markerSeq: 'queued'.length,
          hiddenDropEpisode: expect.any(Number)
        }
      ])
      expectPlainReveal(id)
    })

    it('releases the marker before delivering subsequent live bytes to a sidecar', async () => {
      const { id, daemon } = await createDaemonPane()
      setHidden(id, true)
      daemon.emitData(id, 'hidden')
      getPtySetDeliveryInterestListener()(mainWindowIpcEvent, { id, interested: true })
      daemon.emitData(id, 'live')
      vi.advanceTimersByTime(50)

      expect(mainWindow.webContents.send.mock.calls).toEqual([
        [
          'pty:modelRestoreNeeded',
          {
            id,
            reason: 'hidden-drop',
            markerSeq: 'hidden'.length,
            hiddenDropEpisode: expect.any(Number)
          }
        ],
        ['pty:data', expect.objectContaining({ id, data: 'live' })]
      ])
      expectPlainReveal(id)
    })

    it.each(['pane', 'runtime'] as const)(
      'invalidates an A→B→A resize from the %s',
      async (source) => {
        const { id, daemon, controller } = await createDaemonPane()
        const resize = (cols: number, rows: number) =>
          source === 'pane'
            ? getPtyResizeListener()(mainWindowIpcEvent, { id, cols, rows })
            : controller.resize?.(id, cols, rows)
        setHidden(id, true)
        daemon.emitData(id, 'pre-resize')
        resize(100, 30)
        resize(80, 24)
        expect(restoreMarkers()).toEqual([expect.objectContaining({ reason: 'hidden-drop' })])
        expectPlainReveal(id)
      }
    )

    it.each([
      ['pane', 'clearBuffer'],
      ['pane', 'resetInputModes'],
      ['runtime', 'clearBuffer'],
      ['runtime', 'resetInputModes']
    ] as const)('invalidates %s %s', async (source, operation) => {
      const { id, daemon, controller } = await createDaemonPane()
      setHidden(id, true)
      daemon.emitData(id, 'pre-reset')
      if (source === 'pane') {
        const listener: unknown = onMock.mock.calls.find(
          ([channel]) => channel === `pty:${operation}`
        )?.[1]
        if (typeof listener !== 'function') {
          throw new Error(`missing pty:${operation} listener`)
        }
        listener(mainWindowIpcEvent, { id })
      } else {
        await controller[operation]?.(id)
      }
      expect(restoreMarkers()).toEqual([expect.objectContaining({ reason: 'hidden-drop' })])
      expectPlainReveal(id)
    })

    it('does not ground a partial escape when clearing scrollback', async () => {
      const { id, daemon, controller } = await createDaemonPane()
      daemon.emitData(id, '\x1b[')
      vi.advanceTimersByTime(50)
      setHidden(id, true)
      await controller.clearBuffer?.(id)
      daemon.emitData(id, '32mprompt')
      expect(restoreMarkers()).toEqual([expect.objectContaining({ reason: 'hidden-drop' })])
      expectPlainReveal(id)
    })

    it('reports a withheld episode when the mounted hidden claim becomes parked', async () => {
      const { id, daemon } = await createDaemonPane()
      setHidden(id, true)
      daemon.emitData(id, 'while mounted')
      setHidden(id, true, false)
      daemon.emitData(id, 'while parked')
      expect(restoreMarkers()).toEqual([expect.objectContaining({ reason: 'hidden-drop' })])
      expectPlainReveal(id)
    })

    it('drops an old xterm’s tail on navigation without retiring the episode', async () => {
      const { id, daemon } = await createDaemonPane()
      setHidden(id, true)
      daemon.emitData(id, 'old xterm')
      getMainFrameNavigationListener()()
      setHidden(id, false)
      expect(restoreMarkers()).toEqual([
        {
          id,
          reason: 'unhide',
          markerSeq: 'old xterm'.length,
          hiddenDropEpisode: expect.any(Number)
        }
      ])
    })

    it.each([
      ['an open escape', 'tick\x1b[31'],
      ['a C1 control even after an escape re-establishes ground', '\u009b31mtext\x1b[0m'],
      ['a Kitty graphics APC', '\x1b_Ga=T,f=24;AAAA\x1b\\'],
      ['a raw startup Kitty query split across reads', '\x1b[?u'],
      ['a renderer pixel-size query with a padded parameter', '\x1b[014t']
    ] as const)('reveals via snapshot rather than replaying %s', async (_name, data) => {
      const { id, daemon } = await createDaemonPane()
      setHidden(id, true)
      daemon.emitData(id, data.slice(0, 2))
      daemon.emitData(id, data.slice(2))
      setHidden(id, false)
      expect(restoreMarkers()).toEqual([
        {
          id,
          reason: 'unhide',
          markerSeq: data.length,
          hiddenDropEpisode: expect.any(Number)
        }
      ])
    })

    it.each([
      ['the kill switch is off', { terminalHiddenOutputTailReplay: false }, false],
      ['model query authority is off', { terminalModelQueryAuthority: false }, false],
      ['a remote view owns queries', {}, true]
    ] as const)('emits the legacy marker when %s', async (_name, settings, hasRemoteView) => {
      const { id, daemon } = await createDaemonPane(settings, hasRemoteView)
      setHidden(id, true)
      daemon.emitData(id, 'cannot replay')
      expect(restoreMarkers()).toEqual([expect.objectContaining({ reason: 'hidden-drop' })])
      expectPlainReveal(id)
    })

    it.each(['daemon', 'runtime-fed local'] as const)(
      'reports final hidden output before the %s exit tears down the sequence',
      async (source) => {
        const process = source === 'runtime-fed local' ? createMockProc() : undefined
        if (process) {
          spawnMock.mockReturnValue(process.proc)
        }
        const daemon = source === 'daemon' ? installObservableDaemonTestProvider() : undefined
        registerTailRuntime()
        const id = await spawnPty(process ? { cwd: '/tmp' } : { sessionId: 'tail-exit-session' })
        cleanupPtyAfterTest(id)
        setHidden(id, true)
        mainWindow.webContents.send.mockClear()
        const data = 'final hidden log\r\n'
        if (process) {
          process.emitData(data)
        } else {
          daemon?.emitData(id, data)
        }
        expect(restoreMarkers()).toEqual([])
        if (process) {
          process.emitExit()
        } else {
          daemon?.emitExit(id)
        }
        expect(mainWindow.webContents.send.mock.calls).toEqual([
          [
            'pty:modelRestoreNeeded',
            {
              id,
              reason: 'hidden-drop',
              markerSeq: data.length,
              hiddenDropEpisode: expect.any(Number)
            }
          ],
          ['pty:exit', expect.objectContaining({ id, code: 0 })]
        ])
      }
    )

    it('bounds retention across PTYs and frees the budget on teardown', () => {
      const daemon = installObservableDaemonTestProvider()
      registerTailRuntime()
      const resize = getPtyResizeListener()
      const retain = (id: string, data: string): void => {
        cleanupPtyAfterTest(id)
        resize(mainWindowIpcEvent, { id, cols: 80, rows: 24 })
        setHidden(id, true)
        daemon.emitData(id, data)
      }
      const chunk = 'x'.repeat(HIDDEN_TAIL_MAX_CHARS)
      for (let used = 0; used < HIDDEN_TAIL_MAX_TOTAL_CHARS; used += chunk.length) {
        retain(`tail-budget-${used}`, chunk.slice(0, HIDDEN_TAIL_MAX_TOTAL_CHARS - used))
      }
      expect(restoreMarkers()).toEqual([])
      retain('tail-budget-overflow', 'x')
      expect(restoreMarkers()).toEqual([
        expect.objectContaining({
          id: 'tail-budget-overflow',
          reason: 'hidden-drop'
        })
      ])
      daemon.emitExit('tail-budget-0')
      mainWindow.webContents.send.mockClear()
      retain('tail-budget-reused', 'x')
      setHidden('tail-budget-reused', false)
      expect(restoreMarkers()).toEqual([
        expect.objectContaining({
          id: 'tail-budget-reused',
          reason: 'unhide',
          hiddenTail: { data: 'x', startSeq: 0, endSeq: 1, cols: 80, rows: 24 }
        })
      ])
    })
  })
})
