import { expect, it, vi } from 'vitest'
import { runnerLedgerStore } from '../../../src/main/fork-heimdall/kernel-service-dependencies'
import { RuntimeHeimdallOrchestrationAdapter } from '../../../src/main/fork-heimdall/orchestration/orchestration-adapter'
import {
  findOldestOpenOwnerDeviation,
  ownerTurnAwaitingSend,
  recordDeviation
} from '../../../src/main/fork-heimdall/owner/deviation-ledger'
import { driveOwnerDeviation } from '../../../src/main/fork-heimdall/owner/deviation-routing'
import {
  appendAcceptedOwnerReady,
  baseDeps,
  buildRunner,
  requireOpenOwnerDeviation,
  snapshot
} from '../../../src/main/fork-heimdall/owner/deviation-routing-test-harness'
import { getLatestEscalations } from '../../../src/shared/fork-heimdall/ledger-queries'
import { EXITED } from './exit-boundaries'
import { heimdallWorld } from './heimdall-recovery-world'
import { recordObservation } from './recovery-observation'

const owner = vi.hoisted(() => ({
  turns: vi.fn(async (_input: { turnText: string }) => {}),
  report: vi.fn()
}))

// The owner's provider session is the stand-in; routing, ledger and orchestration stay real.
vi.mock('../../../src/main/fork-heimdall/owner/owner-session', () => ({
  ensureOwnerSession: async () => ({ watcherId: 'watcher-1', sessionId: 'owner-session' }),
  sendOwnerTurn: owner.turns,
  releaseOwnerSession: () => {}
}))
vi.mock('../../../src/main/fork-heimdall/owner/owner-report-io', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readOwnerReport: owner.report,
  issueOwnerReportPath: async () => '/report/path.json',
  ownerReportPathForWake: () => '/report/path.json'
}))

async function stalledWorker() {
  owner.turns.mockReset()
  owner.report.mockReset()
  const world = await heimdallWorld()
  const { orchestration } = world
  const { dispatchId } = await orchestration.startWorker()
  const prompts = vi.mocked(orchestration.runtime.sendTerminalAgentPrompt)
  prompts.mockClear()
  const adapter = new RuntimeHeimdallOrchestrationAdapter(orchestration.runtime, {
    persistOrchestrationRunId: async () => {}
  })
  const runner = buildRunner({ paused: false, owner: { agent: 'claude' } })
  runner.enrollment = {
    ...runner.enrollment,
    orchestrationRunId: orchestration.activeRunId,
    coordinatorIdentity: { handle: 'term_coord', paneKey: orchestration.coordinatorPaneKey }
  }
  const ledger = runnerLedgerStore(world.ledgerStore)
  /** A fresh set of dependencies over the same ledger is what a restarted host has. */
  let clock = 0
  const ledgerRecord = { ledgerStore: ledger, now: () => ++clock, createId: world.createId }
  const host = () => ({
    ...baseDeps(ledger),
    ledgerRecord,
    messageWorker: (id: string, text: string, beforeWrite: () => void) =>
      adapter.sendWorkerPrompt(runner.enrollment, id, text, beforeWrite)
  })
  recordDeviation(ledgerRecord, 'watcher-1', {
    kind: 'stall',
    what: 'dispatch-node',
    dispatchId,
    inFlightSinceMs: 0,
    thresholdMs: 120_000,
    trigger: 'idle',
    idleSinceMs: 0,
    lastMessage: 'Which config should I keep?'
  })
  return { dispatchId, prompts, runner, ledger, host }
}

it.each(['host', 'reply'] as const)(
  'types an owner reply into a worker once when the %s is lost after typing',
  async (lost) => {
    const { dispatchId, prompts, runner, ledger, host } = await stalledWorker()
    await driveOwnerDeviation(host(), runner, snapshot)
    appendAcceptedOwnerReady(ledger, requireOpenOwnerDeviation(ledger))
    owner.report.mockResolvedValue({
      ok: true,
      path: '/report/path.json',
      report: { kind: 'message-worker', dispatchId, message: 'Keep both.' }
    })
    let typed = () => {}
    const reachedWorker = new Promise<void>((resolve) => (typed = resolve))
    prompts.mockImplementationOnce(async (_handle, _text, options) => {
      await options?.beforeWrite?.('pty-worker')
      typed()
      if (lost === 'host') {
        return EXITED
      }
      throw new Error('terminal reply timed out')
    })

    const interrupted = driveOwnerDeviation(host(), runner, snapshot)
    await reachedWorker
    if (lost === 'reply') {
      await interrupted
    }
    await driveOwnerDeviation(host(), runner, snapshot)
    await driveOwnerDeviation(host(), runner, snapshot)

    expect(prompts).toHaveBeenCalledTimes(1)
    expect(findOldestOpenOwnerDeviation(ledger.read('watcher-1'))).toBeNull()
    expect(getLatestEscalations(ledger.read('watcher-1'))).toContainEqual(
      expect.objectContaining({ status: 'escalated' })
    )
    recordObservation({
      request: 'Heimdall owner reply to a worker',
      owner: 'folder workspace',
      exit: 'after the reply is typed, before the stall is resolved',
      lost,
      outcome: 'handed to you; not typed again',
      counters: { promptsDelivered: prompts.mock.calls.length }
    })
  }
)

it.each(['host', 'reply'] as const)(
  "sends the owner's brief once when the %s is lost after delivery",
  async (lost) => {
    const { runner, ledger, host } = await stalledWorker()
    let delivered = () => {}
    const reachedOwner = new Promise<void>((resolve) => (delivered = resolve))
    owner.turns.mockImplementationOnce(async () => {
      delivered()
      if (lost === 'host') {
        return EXITED
      }
      throw new Error('operation_unknown: submitted but not acknowledged')
    })
    const interrupted = driveOwnerDeviation(host(), runner, snapshot)
    await reachedOwner
    if (lost === 'reply') {
      await expect(interrupted).rejects.toThrow('operation_unknown')
    }

    await driveOwnerDeviation(host(), runner, snapshot)
    await driveOwnerDeviation(host(), runner, snapshot)

    expect(owner.turns).toHaveBeenCalledTimes(1)
    const open = requireOpenOwnerDeviation(ledger)
    expect([open.foldCount, ownerTurnAwaitingSend(open)]).toEqual([1, false])
    recordObservation({
      request: 'Heimdall owner brief',
      owner: 'folder workspace',
      exit: 'after the brief is delivered, before it is recorded as sent',
      lost,
      outcome: 'waited for as sent; not sent again under this wake',
      counters: { promptsDelivered: owner.turns.mock.calls.length }
    })
  }
)
