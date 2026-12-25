import './mock-descendant-sweep'
/* Adapter-level coverage for checkpoints rebased on the live daemon snapshot. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { DaemonClient } from './client'
import { DaemonPtyAdapter } from './daemon-pty-adapter'
import { DaemonServer } from './daemon-server'
import { DAEMON_RESTORE_SCROLLBACK_ROWS } from './daemon-restore-scrollback-depth'
import { DAEMON_SESSION_SCROLLBACK_ROWS } from './daemon-session-scrollback-window'
import { HeadlessEmulator } from './headless-emulator'
import { HistoryManager } from './history-manager'
import { getHistorySessionDirName } from './history-paths'
import { HistoryReader } from './history-reader'
import { readTerminalHistoryCheckpoint } from './terminal-history-checkpoint-reader'
import {
  createMockSubprocess,
  startDaemonAdapterHarness,
  waitFor
} from './daemon-pty-adapter-test-harness'

const DEAD_TUI_MODES = ['\x1b[?1049h', '\x1b[?1003h', '\x1b[?1006h']

function numberedLines(from: number, to: number, prefix = 'LINE'): string {
  let output = ''
  for (let index = from; index <= to; index += 1) {
    output += `${prefix}_${String(index).padStart(5, '0')}\r\n`
  }
  return output
}

function expectNoDeadTuiModes(ansi: string): void {
  for (const sequence of DEAD_TUI_MODES) {
    expect(ansi).not.toContain(sequence)
  }
}

describe('DaemonPtyAdapter checkpoints rebased on live', () => {
  let dir: string
  let socketPath: string
  let tokenPath: string
  let historyDir: string
  let server: DaemonServer
  let adapter: DaemonPtyAdapter
  let historyAdapter: DaemonPtyAdapter | undefined
  let lastSubprocess: ReturnType<typeof createMockSubprocess>

  beforeEach(async () => {
    const harness = await startDaemonAdapterHarness(() => {
      lastSubprocess = createMockSubprocess()
      return lastSubprocess
    })
    dir = harness.dir
    socketPath = harness.socketPath
    tokenPath = harness.tokenPath
    server = harness.server
    adapter = harness.adapter
    historyDir = join(dir, 'history')
  })

  afterEach(async () => {
    historyAdapter?.dispose()
    historyAdapter = undefined
    adapter?.dispose()
    await server?.shutdown()
    rmSync(dir, { recursive: true, force: true })
  })

  it('heals a poisoned checkpoint for getBufferSnapshot, disk and a relaunch reattach', async () => {
    const sessionId = 'poisoned-dead-tui'
    const dead = new HeadlessEmulator({ cols: 80, rows: 24, scrollback: 5_000 })
    try {
      expect(dead.writeSync(numberedLines(1, 40))).toBe(true)
      expect(dead.writeSync('\x1b[?1049h\x1b[?1003h\x1b[?1006h\x1b[HDEAD_TUI_FRAME')).toBe(true)
      const seedManager = new HistoryManager(historyDir)
      await seedManager.openSession(sessionId, { cwd: '/tmp', cols: 80, rows: 24 })
      expect(await seedManager.checkpoint(sessionId, dead.getSnapshot())).toBe('committed')
    } finally {
      dead.dispose()
    }

    historyAdapter = new DaemonPtyAdapter({ socketPath, tokenPath, historyPath: historyDir })
    const spawned = await historyAdapter.spawn({ cols: 80, rows: 24, sessionId, cwd: '/tmp' })
    expect(spawned.coldRestore).toBeDefined()

    const buffer = await historyAdapter.getBufferSnapshot(spawned.id)
    expect(buffer).not.toBeNull()
    expect(buffer?.alternateScreen).toBe(false)
    expectNoDeadTuiModes(buffer?.data ?? '')
    expect(`${buffer?.scrollbackAnsi ?? ''}${buffer?.data ?? ''}`).toContain('LINE_00001')

    const checkpoint = await readTerminalHistoryCheckpoint(
      join(historyDir, getHistorySessionDirName(sessionId), 'checkpoint.json')
    )
    if (checkpoint.status !== 'readable') {
      throw new Error(`checkpoint unreadable: ${checkpoint.status}`)
    }
    expect(checkpoint.checkpoint.modes.alternateScreen).toBe(false)
    expect(checkpoint.checkpoint.modes.mouseTracking).toBe(false)
    expectNoDeadTuiModes(checkpoint.checkpoint.rehydrateSequences)
    expectNoDeadTuiModes(checkpoint.checkpoint.snapshotAnsi)

    await historyAdapter.disconnectOnly()
    historyAdapter = new DaemonPtyAdapter({ socketPath, tokenPath, historyPath: historyDir })
    const reattach = await historyAdapter.spawn({ cols: 80, rows: 24, sessionId, cwd: '/tmp' })
    expect(reattach.isReattach).toBe(true)
    expect(reattach.isAlternateScreen).toBe(false)
    expectNoDeadTuiModes(reattach.snapshot ?? '')
    expect(reattach.snapshot).toContain('LINE_00001')
  })

  it.each([
    { label: '80x40 normal base', cols: 80, rows: 40, altBase: false },
    { label: '100x30 normal base', cols: 100, rows: 30, altBase: false },
    { label: '80x40 alt-screen base', cols: 80, rows: 40, altBase: true },
    { label: '80x24 alt-screen base', cols: 80, rows: 24, altBase: true }
  ])('keeps a gapless seam after a $label cold restore from 80x24', async (size) => {
    const sessionId = `cold-restore-${size.cols}x${size.rows}-${size.altBase ? 'alt' : 'normal'}`
    const dead = new HeadlessEmulator({ cols: 80, rows: 24, scrollback: 5_000 })
    try {
      expect(dead.writeSync(numberedLines(1, 6_000))).toBe(true)
      if (size.altBase) {
        expect(dead.writeSync('\x1b[?1049h\x1b[?1003h\x1b[HDEAD_TUI_FRAME')).toBe(true)
      }
      const seedManager = new HistoryManager(historyDir)
      await seedManager.openSession(sessionId, { cwd: '/tmp', cols: 80, rows: 24 })
      expect(await seedManager.checkpoint(sessionId, dead.getSnapshot())).toBe('committed')
    } finally {
      dead.dispose()
    }

    historyAdapter = new DaemonPtyAdapter({ socketPath, tokenPath, historyPath: historyDir })
    const spawned = await historyAdapter.spawn({
      cols: size.cols,
      rows: size.rows,
      sessionId,
      cwd: '/tmp'
    })
    expect(spawned.coldRestore).toBeDefined()
    historyAdapter.resize(spawned.id, size.cols, size.rows)
    lastSubprocess._simulateData(numberedLines(1, 30, 'NEW'))
    // A hidden pane's getBufferSnapshot is what folds and persists the first rebased checkpoint.
    const snapshot = await historyAdapter.getBufferSnapshot(spawned.id)

    const replayed = new HeadlessEmulator({ cols: size.cols, rows: size.rows, scrollback: 20_000 })
    try {
      expect(replayed.writeSync(`${snapshot?.scrollbackAnsi ?? ''}${snapshot?.data ?? ''}`)).toBe(
        true
      )
      const rows = replayed.getBufferTailLines(Number.MAX_SAFE_INTEGER)
      const ids = rows.flatMap((row) => {
        const match = /^LINE_(\d{5})$/.exec(row.trimEnd())
        return match ? [Number(match[1])] : []
      })
      expect(ids.at(-1)).toBe(6_000)
      expect(ids.every((id, index) => index === 0 || id === ids[index - 1] + 1)).toBe(true)
      expect(ids.length).toBeGreaterThan(4_900)
      expect(rows.filter((row) => row.startsWith('NEW_'))).toHaveLength(30)
    } finally {
      replayed.dispose()
    }
  })

  it('bounds a rebased remount snapshot to the requested scrollback rows', async () => {
    historyAdapter = new DaemonPtyAdapter({ socketPath, tokenPath, historyPath: historyDir })
    const { id } = await historyAdapter.spawn({
      cols: 80,
      rows: 24,
      sessionId: 'bounded-rebase',
      cwd: '/tmp'
    })
    lastSubprocess._simulateData(numberedLines(1, 4_000))
    // Commits the deep rebased checkpoint the bounded read then replays.
    expect(await historyAdapter.getBufferSnapshot(id)).not.toBeNull()

    const snapshot = await historyAdapter.getBufferSnapshot(id, { scrollbackRows: 2_000 })
    const text = `${snapshot?.scrollbackAnsi ?? ''}${snapshot?.data ?? ''}`
    // 2000 scrollback + 24 screen rows, the last of which is the blank cursor row.
    const oldest = 4_000 - (2_000 + 24 - 2)
    expect(text).toContain('LINE_04000')
    expect(text).toContain(`LINE_0${oldest}`)
    expect(text).not.toContain(`LINE_0${oldest - 1}`)
  })

  it('persists held teardown bytes once, from the drained records', async () => {
    const sessionId = 'held-tail'
    historyAdapter = new DaemonPtyAdapter({ socketPath, tokenPath, historyPath: historyDir })
    const manager = historyAdapter.getHistoryManager()!
    await manager.openSession(sessionId, { cwd: '/tmp', cols: 80, rows: 24 })
    const base = numberedLines(1, 3_000)
    const marker = '\x1b]777;quirky-shell-ready'
    // Session.prepareForFinalSnapshot emits held bytes before the take, so the take repeats them.
    const drained = `${numberedLines(3_001, 3_100)}HELD_TAIL${marker}`
    const disk = new HeadlessEmulator({
      cols: 80,
      rows: 24,
      scrollback: DAEMON_RESTORE_SCROLLBACK_ROWS
    })
    const live = new HeadlessEmulator({
      cols: 80,
      rows: 24,
      scrollback: DAEMON_SESSION_SCROLLBACK_ROWS
    })
    try {
      expect(disk.writeSync(base)).toBe(true)
      expect(await manager.checkpoint(sessionId, disk.getSnapshot())).toBe('committed')
      expect(live.writeSync(base + drained)).toBe(true)
      const liveSnapshot = { ...live.getSnapshot(), outputSequence: 99 }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a teardown checkpoint only calls client.request and the history manager/reader, all real or faked here.
      const internals = historyAdapter as unknown as {
        client: { request: ReturnType<typeof vi.fn>; disconnect: () => void }
        checkpointSessions(
          sessionIds: Iterable<string>,
          opts?: { final?: boolean; teardown?: boolean }
        ): Promise<Set<string>>
      }
      internals.client = {
        request: vi.fn(async () => ({
          records: [{ kind: 'output', data: marker }],
          drainedRecords: [{ kind: 'output', data: drained }],
          seq: 2,
          overflowed: false,
          snapshot: liveSnapshot
        })),
        disconnect: () => {}
      }

      const append = vi.spyOn(manager, 'appendIncrements')

      await expect(
        internals.checkpointSessions([sessionId], { final: true, teardown: true })
      ).resolves.toEqual(new Set([sessionId]))
      expect(append).not.toHaveBeenCalled()

      const restore = await new HistoryReader(historyDir).detectColdRestore(sessionId, {
        ignoreCleanEnd: true
      })
      expect(restore?.modes.alternateScreen).toBe(false)
      const text = restore?.snapshotAnsi ?? ''
      expect(text.split('HELD_TAIL')).toHaveLength(2)
      expect(restore?.pendingEscapeTailAnsi).toBe(marker)
      expect(restore?.pendingOutputSeq).toBe(2)
      expect(text).toContain('LINE_00001')
      expect(text).toContain('LINE_03100')
      expect(text.split('LINE_02000')).toHaveLength(2)
    } finally {
      disk.dispose()
      live.dispose()
    }
  })

  describe('output drained while a full checkpoint is cooling down', () => {
    type CheckpointInternals = {
      checkpointDirtySessions: () => Promise<void>
      lastFullCheckpointAt: Map<string, number>
      unloggedTakes: Map<string, unknown>
      client: DaemonClient
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a protected static number, parked so only emitAndTick runs a pass.
    const checkpointTimer = DaemonPtyAdapter as unknown as { CHECKPOINT_INTERVAL_MS: number }
    const checkpointIntervalMs = checkpointTimer.CHECKPOINT_INTERVAL_MS

    beforeEach(() => {
      checkpointTimer.CHECKPOINT_INTERVAL_MS = 600_000
    })

    afterEach(() => {
      checkpointTimer.CHECKPOINT_INTERVAL_MS = checkpointIntervalMs
    })

    async function emitAndTick(id: string, output: string): Promise<void> {
      lastSubprocess._simulateData(output)
      // The mock swallows the write; it only marks the session dirty.
      historyAdapter?.write(id, 'noop')
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runs the timer's own pass without waiting 5 s.
      await (historyAdapter as unknown as CheckpointInternals).checkpointDirtySessions()
    }

    function expireCooldown(id: string): void {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: backdates the real cooldown entry instead of waiting 45 s.
      const { lastFullCheckpointAt } = historyAdapter as unknown as CheckpointInternals
      expect(lastFullCheckpointAt.has(id)).toBe(true)
      lastFullCheckpointAt.set(id, Date.now() - 46_000)
    }

    async function readSavedRows(id: string): Promise<string[]> {
      const restore = await new HistoryReader(historyDir).detectColdRestore(id, {
        ignoreCleanEnd: true
      })
      const replayed = new HeadlessEmulator({ cols: 80, rows: 24, scrollback: 20_000 })
      try {
        expect(replayed.writeSync(restore?.snapshotAnsi ?? '')).toBe(true)
        return replayed
          .getBufferTailLines(Number.MAX_SAFE_INTEGER)
          .map((row) => row.trimEnd())
          .filter((row) => row.length > 0)
      } finally {
        replayed.dispose()
      }
    }

    it.each([
      { label: 'plain output', burstEnd: '' },
      { label: 'a cleared scrollback', burstEnd: '\x1b[3J' }
    ])('saves only the live window after an overflow ending in $label', async ({ burstEnd }) => {
      historyAdapter = new DaemonPtyAdapter({ socketPath, tokenPath, historyPath: historyDir })
      const { id } = await historyAdapter.spawn({
        cols: 80,
        rows: 24,
        sessionId: 'cooldown-overflow',
        cwd: '/tmp'
      })
      lastSubprocess._simulateData(numberedLines(1, 4_500, 'OLD'))
      await historyAdapter.getBufferSnapshot(id)

      // Over the daemon's 2 MB pending buffer, so the tick drains a take whose records are gone.
      await emitAndTick(id, numberedLines(1, 30_000, 'x'.repeat(70)) + burstEnd)
      expect(await readSavedRows(id)).toContain('OLD_04500')

      expireCooldown(id)
      await emitAndTick(id, numberedLines(1, 5, 'LATE'))
      const rows = await readSavedRows(id)
      expect(rows.at(-1)).toBe('LATE_00005')
      expect(rows.filter((row) => row.startsWith('OLD_'))).toEqual([])
    })

    it('keeps saved rows contiguous when the log cap defers the checkpoint', async () => {
      historyAdapter = new DaemonPtyAdapter({ socketPath, tokenPath, historyPath: historyDir })
      const { id } = await historyAdapter.spawn({
        cols: 80,
        rows: 24,
        sessionId: 'cooldown-log-cap',
        cwd: '/tmp'
      })
      lastSubprocess._simulateData(numberedLines(1, 1_000))
      await historyAdapter.getBufferSnapshot(id)

      // Rowless bytes: two batches fit in the 5 MB log and the third does not.
      const filler = `${`${'.'.repeat(78)}\r`.repeat(24_000)}\x1b[K`
      await emitAndTick(id, filler + numberedLines(1_001, 2_000))
      await emitAndTick(id, filler + numberedLines(2_001, 3_000))
      await emitAndTick(id, filler + numberedLines(3_001, 4_000))
      expect((await readSavedRows(id)).at(-1)).toBe('LINE_03000')

      expireCooldown(id)
      await emitAndTick(id, numberedLines(4_001, 4_010))
      expect(await readSavedRows(id)).toEqual(numberedLines(1, 4_010).trimEnd().split('\r\n'))
    })

    describe('a batch held for the next checkpoint', () => {
      beforeEach(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => {})
      })

      afterEach(() => {
        vi.mocked(console.warn).mockRestore()
      })

      async function spawnWithHistory(
        sessionId: string
      ): Promise<{ id: string; saved: DaemonPtyAdapter; manager: HistoryManager }> {
        const saved = new DaemonPtyAdapter({ socketPath, tokenPath, historyPath: historyDir })
        historyAdapter = saved
        const { id } = await saved.spawn({ cols: 80, rows: 24, sessionId, cwd: '/tmp' })
        const manager = saved.getHistoryManager()
        if (!manager) {
          throw new Error('history is disabled')
        }
        return { id, saved, manager }
      }

      function heldBatchCount(saved: DaemonPtyAdapter): number {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads the real protected map to prove its memory is released.
        return (saved as unknown as CheckpointInternals).unloggedTakes.size
      }

      it.each([
        {
          label: 'its reply is lost after the drain',
          keepsDepth: false,
          interrupt: () => {
            const { request } = DaemonClient.prototype
            return vi
              .spyOn(DaemonClient.prototype, 'request')
              .mockImplementationOnce(async function (this: DaemonClient, type, payload) {
                await request.call(this, type, payload)
                throw new Error('reply lost')
              })
          }
        },
        {
          label: 'its request never reaches the daemon',
          keepsDepth: true,
          interrupt: () =>
            vi
              .spyOn(DaemonClient.prototype, 'request')
              .mockRejectedValueOnce(new Error('never sent'))
        },
        {
          label: 'it cannot be serialized',
          keepsDepth: false,
          interrupt: (manager: HistoryManager) =>
            vi.spyOn(manager, 'checkpoint').mockResolvedValueOnce('retryable')
        },
        {
          label: 'its write throws after the drain',
          keepsDepth: false,
          interrupt: (manager: HistoryManager) =>
            vi.spyOn(manager, 'checkpoint').mockRejectedValueOnce(new Error('write failed'))
        }
      ])('leaves no hole when the checkpoint fails because $label', async (scenario) => {
        const { id, saved, manager } = await spawnWithHistory('held-batch-interrupted')
        lastSubprocess._simulateData(numberedLines(1, 1_000))
        await saved.getBufferSnapshot(id)
        vi.spyOn(manager, 'appendIncrements').mockResolvedValueOnce('needs-checkpoint')
        await emitAndTick(id, numberedLines(1_001, 2_500))
        expect(heldBatchCount(saved)).toBe(1)

        expireCooldown(id)
        const interruption = scenario.interrupt(manager)
        try {
          await emitAndTick(id, numberedLines(2_501, 4_000))
        } finally {
          interruption.mockRestore()
        }
        await emitAndTick(id, numberedLines(4_001, 4_010))

        const rows = await readSavedRows(id)
        const oldest = Number(rows[0].slice('LINE_'.length))
        expect(rows).toEqual(numberedLines(oldest, 4_010).trimEnd().split('\r\n'))
        expect(oldest === 1).toBe(scenario.keepsDepth)
        expect(heldBatchCount(saved)).toBe(0)
      })

      it('keeps every row when the first batch is already over the log cap', async () => {
        const { id, manager } = await spawnWithHistory('held-batch-first')
        vi.spyOn(manager, 'appendIncrements').mockResolvedValueOnce('needs-checkpoint')
        await emitAndTick(id, numberedLines(1, 3_000))
        expect(await readSavedRows(id)).toEqual(numberedLines(1, 3_000).trimEnd().split('\r\n'))
      })

      it('is saved by a sleep during the cooldown', async () => {
        const { id, saved, manager } = await spawnWithHistory('held-batch-sleep')
        lastSubprocess._simulateData(numberedLines(1, 1_000))
        await saved.getBufferSnapshot(id)
        vi.spyOn(manager, 'appendIncrements').mockResolvedValueOnce('needs-checkpoint')
        await emitAndTick(id, numberedLines(1_001, 2_500))

        await saved.shutdown(id, { immediate: true, keepHistory: true })
        expect(await readSavedRows(id)).toEqual(numberedLines(1, 2_500).trimEnd().split('\r\n'))
        expect(heldBatchCount(saved)).toBe(0)
      })

      it.each([
        { label: 'while the checkpoint is cooling down', coolingDown: true },
        { label: 'before the checkpoint can be taken', coolingDown: false }
      ])('is dropped when the daemon dies $label', async ({ coolingDown }) => {
        const { id, saved, manager } = await spawnWithHistory('held-batch-respawn')
        lastSubprocess._simulateData(numberedLines(1, 1_500))
        await saved.getBufferSnapshot(id)
        if (!coolingDown) {
          expireCooldown(id)
        }
        vi.spyOn(manager, 'appendIncrements').mockImplementationOnce(async () => {
          if (!coolingDown) {
            await server.shutdown()
          }
          return 'needs-checkpoint'
        })
        await emitAndTick(id, numberedLines(1_501, 3_000))
        expect(heldBatchCount(saved)).toBe(1)

        await server.shutdown()
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads the real client's connection state.
        const { client } = saved as unknown as CheckpointInternals
        await waitFor(() => !client.isConnected())
        server = new DaemonServer({
          socketPath,
          tokenPath,
          spawnSubprocess: () => {
            lastSubprocess = createMockSubprocess()
            return lastSubprocess
          }
        })
        await server.start()
        const respawned = await saved.spawn({ cols: 80, rows: 24, sessionId: id, cwd: '/tmp' })
        expect(respawned.coldRestore).toBeDefined()
        expect(heldBatchCount(saved)).toBe(0)

        await emitAndTick(id, numberedLines(1, 5, 'NEW'))
        const rows = await readSavedRows(id)
        expect(rows.filter((row) => row.startsWith('LINE_'))).toEqual(
          numberedLines(1, 1_500).trimEnd().split('\r\n')
        )
        expect(rows.at(-1)).toBe('NEW_00005')
      })
    })
  })
})
