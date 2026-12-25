import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { HeimdallBudgetClock } from '../../../src/main/fork-heimdall/budget-clock'
import { HeimdallDatabase } from '../../../src/main/fork-heimdall/database'
import { HeimdallEnrollmentStore } from '../../../src/main/fork-heimdall/enrollment-store'
import { HeimdallKernelServiceImpl } from '../../../src/main/fork-heimdall/kernel-service'
import {
  action,
  authorized,
  kind
} from '../../../src/main/fork-heimdall/kernel-service-test-harness'
import { HeimdallLedgerStore } from '../../../src/main/fork-heimdall/ledger-store'
import type { LeaseStore } from '../../../src/main/fork-heimdall/lease-store'
import { createOrchestrationWorkerReleaseHarness } from '../../../src/main/runtime/rpc/methods/orchestration/worker/worker-release.test-support'
import type { Store } from '../../../src/main/persistence'
import { getLatestAttempts } from '../../../src/shared/fork-heimdall/ledger-queries'

/** Real Heimdall and orchestration stores; the worker terminal is the only counted stand-in. */
export async function heimdallWorld() {
  const orchestration = createOrchestrationWorkerReleaseHarness()
  orchestration.setup()
  const directory = await mkdtemp(join(tmpdir(), 'heimdall-recovery-'))
  const database = new HeimdallDatabase(directory)
  onTestFinished(async () => {
    database.close()
    orchestration.cleanup()
    await rm(directory, { recursive: true, force: true })
  })
  const enrollments = new HeimdallEnrollmentStore(database)
  const ledgerStore = new HeimdallLedgerStore(database)
  const budgetClock = new HeimdallBudgetClock(ledgerStore, { now: () => 100 })
  let ids = 0
  const createId = () => `id-${++ids}`
  const sessionsStarted = () => vi.mocked(orchestration.runtime.createTerminal).mock.calls.length
  const promptsDelivered = () =>
    vi.mocked(orchestration.runtime.sendTerminalAgentPrompt).mock.calls.length
  return {
    orchestration,
    directory,
    database,
    enrollments,
    ledgerStore,
    budgetClock,
    createId,
    sessionsStarted,
    promptsDelivered
  }
}

export type HeimdallWorld = Awaited<ReturnType<typeof heimdallWorld>>

/**
 * One host process: a kernel over the saved stores that starts a single worker, and starts another
 * under a new identity whenever it believes the last start did not land. Ticks are driven by hand.
 */
export function bootHeimdallHost(world: HeimdallWorld) {
  const leaseStore: LeaseStore = {
    acquireOrRenew: async () => ({
      status: 'held',
      epoch: 1,
      guard: {
        epoch: 1,
        holder: 'recovery',
        assertHeld: async () => {},
        renewLoop: () => ({ dispose: () => {} })
      }
    }),
    release: async () => {}
  }
  const service = new HeimdallKernelServiceImpl({
    runtime: world.orchestration.runtime,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the kernel reads only these four accessors here.
    store: {
      getProfileStorageDirectory: () => world.directory,
      getSettings: () => ({ notifications: { enabled: false } }),
      getRepo: () => null,
      getWorktreeMetaForHost: () => null
    } as unknown as Store,
    database: world.database,
    enrollmentStore: world.enrollments,
    ledgerStore: world.ledgerStore,
    budgetClock: world.budgetClock,
    leaseStore,
    now: () => 100,
    createId: world.createId,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ticks are driven by the test, so the timer only has to be inert.
    setTimer: (() => ({ unref: () => {} })) as unknown as typeof setTimeout,
    clearTimer: () => {},
    holderId: 'recovery'
  })
  onTestFinished(() => service.stopForShutdown())
  service.registerKind(
    kind({
      authorizeEnrollment: async (input) => ({
        ...authorized(input),
        worktreeId: 'repo::worktree'
      }),
      enrollmentPayloadSchema: z.object({ label: z.string() }).strict(),
      decide: (_snapshot, ledger) => {
        const attempts = getLatestAttempts(ledger)
        const failed = attempts.filter((entry) => entry.effect === 'not-landed').length
        return attempts.length > failed
          ? { action: null, reason: 'started', considered: [] }
          : {
              action: {
                ...action('revision-1'),
                evidenceKey: `start:r${failed}`,
                visibility: 'local'
              }
            }
      },
      execute: async (_action, context) => {
        try {
          await context.dispatchWorker({ spec: 'Tidy the notes', agent: 'codex' })
        } catch (error) {
          return { effect: 'not-landed', failureClass: 'infra', reason: String(error) }
        }
        return { effect: 'landed' }
      }
    })
  )
  service.start()
  const enroll = async () => {
    const enrolled = await service.enroll({
      kind: 'hosted-review',
      repoId: 'repo',
      worktreeId: 'repo::worktree',
      capabilities: { write: 'on' },
      budget: { wallClockActiveMs: 100_000, turns: 10 },
      kindPayload: { label: 'Tidy notes' }
    })
    if (enrolled.status !== 'enrolled') {
      throw new Error('Expected a new enrollment')
    }
    return enrolled.entry.enrollment.watcherId
  }
  const command = async (kindName: 'pause' | 'disarm' | 'resume') => {
    const [entry] = (await service.fleet()).entries
    return service.command({
      target: entry.target,
      expectedOwner: entry.ownerFence,
      command: { kind: kindName }
    })
  }
  return { service, enroll, command }
}
