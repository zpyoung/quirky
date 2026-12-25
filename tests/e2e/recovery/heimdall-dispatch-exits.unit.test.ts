import { expect, it, vi } from 'vitest'
import { runnerLedgerStore } from '../../../src/main/fork-heimdall/kernel-service-dependencies'
import { action } from '../../../src/main/fork-heimdall/kernel-service-test-harness'
import { WatcherLedgerLifecycle } from '../../../src/main/fork-heimdall/ledger-lifecycle'
import { RuntimeHeimdallOrchestrationAdapter } from '../../../src/main/fork-heimdall/orchestration/orchestration-adapter'
import { getLatestAttempts } from '../../../src/shared/fork-heimdall/ledger-queries'
import type { WatcherEnrollment } from '../../../src/shared/fork-heimdall/watcher-types'
import { EXITED } from './exit-boundaries'
import { bootHeimdallHost, heimdallWorld, type HeimdallWorld } from './heimdall-recovery-world'
import { recordObservation } from './recovery-observation'

// The kernel's host probes Electron for power events, which plain Node does not have.
vi.mock('electron', () => ({}))

function folderEnrollment(orchestration: HeimdallWorld['orchestration']): WatcherEnrollment {
  return {
    watcherId: 'watcher-1',
    kind: 'objective',
    workspaceKey: 'local::/workspace',
    executionHostId: 'local',
    repoId: 'repo',
    worktreeId: 'repo::worktree',
    workspacePath: '/workspace',
    schedulerOwner: 'local_host_service',
    enabled: true,
    paused: false,
    commandRevision: 0,
    capabilities: { write: 'on' },
    budget: { wallClockActiveMs: 100_000, turns: 10 },
    kindPayload: {},
    coordinatorIdentity: { handle: 'term_coord', paneKey: orchestration.coordinatorPaneKey },
    orchestrationRunId: orchestration.activeRunId,
    createdAtMs: 0,
    terminalAtMs: null
  }
}

const LAUNCHES = [
  { launch: 'the default model', selection: {} },
  { launch: 'a named model and effort', selection: { model: 'gpt-5.5', effort: 'high' } },
  { launch: 'a reused terminal', selection: { reuseTerminal: 'term_worker' } }
]

it.each(LAUNCHES)(
  'adopts a worker started with $launch whose start the host never recorded',
  async ({ launch, selection }) => {
    const world = await heimdallWorld()
    const { runtime } = world.orchestration
    const reused = 'reuseTerminal' in selection
    if (reused) {
      await world.orchestration.startSettledWorker('succeeded')
      vi.mocked(runtime.createTerminal).mockClear()
      vi.mocked(runtime.sendTerminalAgentPrompt).mockClear()
    }
    const expected = [reused ? 0 : 1, 1]
    const enrollment = folderEnrollment(world.orchestration)
    const adapter = new RuntimeHeimdallOrchestrationAdapter(world.orchestration.runtime, {
      persistOrchestrationRunId: async () => {}
    })
    const lifecycle = (dispatchWorker = adapter.dispatchWorker.bind(adapter)) =>
      new WatcherLedgerLifecycle({
        ledgerStore: runnerLedgerStore(world.ledgerStore),
        budgetClock: world.budgetClock,
        adapter: {
          dispatchWorker,
          recoverDispatch: adapter.recoverDispatch.bind(adapter)
        },
        now: () => 100,
        createId: world.createId
      })
    let started = () => {}
    const workerStarted = new Promise<void>((resolve) => (started = resolve))
    void lifecycle(async (input) => {
      await adapter.dispatchWorker(input)
      started()
      return EXITED
    }).dispatch({
      enrollment,
      action: action('revision-1'),
      fingerprint: 'fingerprint-1',
      spec: 'Tidy the notes',
      agent: 'codex',
      ...selection
    })
    await workerStarted
    expect([world.sessionsStarted(), world.promptsDelivered()]).toEqual(expected)
    if (reused) {
      // Terminal handles live in memory, so the restarted host no longer knows this one.
      const paneKey = vi.mocked(runtime.getTerminalPaneKey).getMockImplementation()!
      vi.mocked(runtime.getTerminalPaneKey).mockImplementation((handle) =>
        handle === 'term_worker' ? null : paneKey(handle)
      )
    }

    const restarted = lifecycle()
    await restarted.recover(enrollment)
    await restarted.recover(enrollment)

    const [attempt] = getLatestAttempts(world.ledgerStore.read('watcher-1'))
    expect(attempt).toMatchObject({ state: 'running', dispatchId: expect.any(String) })
    expect([world.sessionsStarted(), world.promptsDelivered()]).toEqual(expected)
    recordObservation({
      request: 'Heimdall worker start',
      owner: `folder workspace, ${launch}`,
      exit: 'host exits after the worker starts, before the attempt is marked running',
      lost: 'host',
      outcome: 'the saved start receipt is adopted',
      counters: {
        sessionsStarted: world.sessionsStarted(),
        promptsDelivered: world.promptsDelivered()
      }
    })
  }
)

it.each(['pause', 'disarm'] as const)(
  'starts no second worker when you %s while the first is starting',
  async (command) => {
    const world = await heimdallWorld()
    const host = bootHeimdallHost(world)
    let commanded: ReturnType<typeof host.command> | null = null
    vi.mocked(world.orchestration.runtime.sendTerminalAgentPrompt).mockImplementation(async () => {
      // Not awaited: the command waits for the tick that is making this very call.
      commanded ??= host.command(command)
      // Long enough for the command to fence the tick before the start returns.
      await new Promise((resolve) => setTimeout(resolve, 100))
      return { handle: 'term_worker', accepted: true, bytesWritten: 1 }
    })
    const watcherId = await host.enroll()
    await host.service.reconcileForTesting(watcherId)
    await expect(commanded).resolves.toMatchObject({ status: 'applied' })
    await host.service.reconcileForTesting(watcherId)
    await host.command('resume')
    await host.service.reconcileForTesting(watcherId)
    await host.service.reconcileForTesting(watcherId)

    expect([world.sessionsStarted(), world.promptsDelivered()]).toEqual([1, 1])
    expect(getLatestAttempts(world.ledgerStore.read(watcherId))).toEqual([
      expect.objectContaining({ state: 'running', dispatchId: expect.any(String) })
    ])
    recordObservation({
      request: 'Heimdall worker start',
      owner: 'folder workspace',
      exit: `${command} requested while the worker is starting`,
      lost: 'reply',
      outcome: 'the start receipt is read and the one worker is adopted',
      counters: {
        sessionsStarted: world.sessionsStarted(),
        promptsDelivered: world.promptsDelivered()
      }
    })
  }
)
