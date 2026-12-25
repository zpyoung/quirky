import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getLatestEscalations } from '../../shared/fork-heimdall/ledger-queries'
import type { LedgerEntry } from '../../shared/fork-heimdall/ledger-types'
import { HEIMDALL_IDLE_POLL_MS, HEIMDALL_RAPID_POLL_MS } from '../../shared/fork-heimdall/pacing'
import type { EnrollInput } from '../../shared/fork-heimdall/watcher-types'
import { HeimdallKernelHost } from './kernel-host'
import { enrollmentInput, harness, kind, runningDispatch } from './kernel-service-test-harness'
import {
  findOldestOpenOwnerDeviation,
  ownerInterventionSubmissionSubject
} from './owner/deviation-ledger'
import { fakeOwner } from './owner/deviation-routing-test-harness'
import type * as OwnerReportIo from './owner/owner-report-io'
import { OWNER_STALL_THRESHOLD_MS } from './owner/stall-detector'

const { sendOwnerTurn } = vi.hoisted(() => ({
  sendOwnerTurn: vi.fn(async (_input: { session: unknown; turnText: string }) => {})
}))

vi.mock('electron', () => ({}))
vi.mock('./owner/owner-session', () => ({
  ensureOwnerSession: vi.fn(async () => ({})),
  sendOwnerTurn,
  releaseOwnerSession: vi.fn()
}))
vi.mock('./owner/owner-report-location', () => ({
  resolveOwnerReportLocation: vi.fn(async () => ({}))
}))
vi.mock('./owner/owner-report-io', async (importOriginal) => ({
  ...(await importOriginal<typeof OwnerReportIo>()),
  issueOwnerReportPath: vi.fn(async () => '/report/path.json'),
  ownerReportPathForWake: () => '/report/path.json',
  readOwnerReport: vi.fn(async () => ({
    ok: true,
    path: '/report/path.json',
    report: { kind: 'continue' }
  }))
}))

beforeEach(() => {
  sendOwnerTurn.mockClear()
  vi.spyOn(HeimdallKernelHost.prototype, 'resolveLeaseTarget').mockResolvedValue({
    kind: 'folder',
    executionHostId: 'local',
    workspacePath: '/workspace/review-1',
    watcherId: 'id-1'
  })
})

function mailboxEntry(
  watcherId: string,
  sequence: number,
  payload: Record<string, unknown>
): LedgerEntry {
  return {
    eventId: `mail-${sequence}`,
    watcherId,
    atMs: 20 + sequence,
    origin: 'owner',
    class: 'fact',
    kind: 'evidence',
    evidenceKind: 'orchestration-mailbox',
    source: {
      kind: 'orchestration',
      sequence,
      messageId: `message-${sequence}`,
      deliveryId: `delivery-${sequence}`
    },
    payload
  }
}

function escalation(watcherId: string): LedgerEntry {
  return mailboxEntry(watcherId, 1, {
    type: 'escalation',
    subject: 'Blocked',
    body: 'The visual smoke could not run here',
    payload: { dispatchId: 'dispatch-1' }
  })
}

function workerDone(watcherId: string, outcome: string): LedgerEntry {
  return mailboxEntry(watcherId, 2, {
    type: 'worker_done',
    payload: { dispatchId: 'dispatch-1', outcome }
  })
}

/** Parks the watcher on a worker escalation, then delivers `outcome` for the same dispatch. */
async function parkThenSettle(outcome: string) {
  let watcherId = ''
  const mailbox: LedgerEntry[] = []
  const world = await harness({ mailbox: () => mailbox })
  world.service.registerKind(kind())
  const result = await world.service.enroll(
    enrollmentInput({ wallClockActiveMs: 100_000, turns: 100 })
  )
  if (result.status !== 'enrolled') {
    throw new Error('expected enrollment')
  }
  watcherId = result.entry.enrollment.watcherId
  for (const entry of runningDispatch(watcherId)) {
    world.ledgerStore.append(entry)
  }
  world.budgetClock.open(watcherId, 'worker-dispatched')

  mailbox.push(escalation(watcherId))
  await world.service.reconcileForTesting(watcherId)
  const parked = (await world.service.fleet()).entries[0]
  expect(parked).toMatchObject({
    entry: { enrollment: { enabled: false }, status: { state: 'parked' } }
  })

  mailbox.push(workerDone(watcherId, outcome))
  await world.service.reconcileForTesting(watcherId)
  return { ...world, watcherId }
}

function latestPark(entries: readonly LedgerEntry[]) {
  return entries.findLast(
    (entry) => entry.kind === 'escalation' && entry.escalationKind === 'park-worker-escalation'
  )
}

describe('worker-escalation park recovery', () => {
  it('resumes itself once the escalated dispatch lands, without an operator resume', async () => {
    const { service, watcherId } = await parkThenSettle('succeeded')

    expect((await service.fleet()).entries[0]).toMatchObject({
      entry: { enrollment: { enabled: true }, status: { state: 'watching', reason: null } }
    })
    expect(latestPark(service.ledger(watcherId).entries)).toMatchObject({ status: 'resolved' })
    expect(
      getLatestEscalations(service.ledger(watcherId)).filter(
        (entry) => entry.status === 'open' || entry.status === 'escalated'
      )
    ).toEqual([])
  })

  it('stays parked when the escalated dispatch settles without landing', async () => {
    const { service, watcherId } = await parkThenSettle('failed')

    expect((await service.fleet()).entries[0]).toMatchObject({
      entry: { enrollment: { enabled: false }, status: { state: 'parked' } }
    })
    expect(latestPark(service.ledger(watcherId).entries)).toMatchObject({ status: 'open' })
  })
})

/** An owned watcher with one running dispatch, whose owner answers every brief with `continue`. */
async function ownedWatcher(
  options: {
    budget?: EnrollInput['budget']
    isolated?: boolean
    now?: () => number
    kind?: Parameters<typeof kind>[0]
  } = {}
) {
  const mailbox: LedgerEntry[] = []
  const world = await harness({
    mailbox: () => mailbox,
    ...(options.now ? { now: options.now } : {})
  })
  world.service.registerKind(
    kind({
      ...options.kind,
      owner: fakeOwner(null),
      concurrency: {
        canRunAlongside: () => false,
        shouldDrainBudget: () => false,
        preserveAttemptOnContentChange: () => false,
        canRunWhenBudgetExhausted: () => false,
        isIsolatedAttempt: () => options.isolated ?? false,
        retainWorker: () => false
      }
    })
  )
  const result = await world.service.enroll({
    ...enrollmentInput(options.budget ?? { wallClockActiveMs: 100_000, turns: 100 }),
    owner: { agent: 'claude' }
  })
  if (result.status !== 'enrolled') {
    throw new Error('expected enrollment')
  }
  const watcherId = result.entry.enrollment.watcherId
  for (const entry of runningDispatch(watcherId)) {
    world.ledgerStore.append(entry)
  }
  const tick = () => world.service.reconcileForTesting(watcherId)
  return {
    ...world,
    watcherId,
    mailbox,
    tick,
    async ownerContinues() {
      const pending = findOldestOpenOwnerDeviation(world.ledgerStore.read(watcherId))
      if (!pending) {
        throw new Error('expected an open owner deviation')
      }
      mailbox.push(
        mailboxEntry(watcherId, mailbox.length + 1, {
          type: 'status',
          subject: ownerInterventionSubmissionSubject(watcherId, pending),
          body: 'ready'
        })
      )
      await tick()
    }
  }
}

function unresolvedEscalationKinds(entries: readonly LedgerEntry[], watcherId: string) {
  return getLatestEscalations({ watcherId, entries: [...entries] })
    .filter((entry) => entry.status === 'open' || entry.status === 'escalated')
    .map((entry) => entry.escalationKind)
}

describe('owner answers continue', () => {
  it.each([
    ['a worker in the main workspace', false],
    ['an isolated worker', true]
  ])('settles an escalation from %s after one owner turn', async (_label, isolated) => {
    const w = await ownedWatcher({ isolated })
    w.mailbox.push(escalation(w.watcherId))
    await w.tick()
    expect((await w.service.fleet()).entries[0]?.entry.enrollment.enabled).toBe(isolated)

    await w.ownerContinues()
    await w.tick()
    await w.tick()

    expect(sendOwnerTurn).toHaveBeenCalledTimes(1)
    expect(unresolvedEscalationKinds(w.service.ledger(w.watcherId).entries, w.watcherId)).toEqual(
      []
    )
    expect((await w.service.fleet()).entries[0]).toMatchObject({
      entry: { enrollment: { enabled: true }, status: { state: 'watching', reason: null } }
    })
  })

  it('settles the escalation but leaves a budget park alone', async () => {
    const w = await ownedWatcher({ budget: { wallClockActiveMs: null, turns: 1 } })
    await w.tick()
    const parked = (await w.service.fleet()).entries[0]!
    expect(parked.entry.status.parkReason?.kind).toBe('budget')
    await w.service.command({
      target: parked.target,
      expectedOwner: parked.ownerFence,
      command: { kind: 'adjust-budget', budget: { wallClockActiveMs: null, turns: 2 } }
    })
    w.mailbox.push(escalation(w.watcherId))
    await w.tick()

    await w.ownerContinues()
    await w.tick()

    expect(sendOwnerTurn).toHaveBeenCalledTimes(1)
    expect(unresolvedEscalationKinds(w.service.ledger(w.watcherId).entries, w.watcherId)).toEqual([
      'park-budget'
    ])
    expect((await w.service.fleet()).entries[0]?.entry.enrollment.enabled).toBe(false)
  })

  it('stays parked until every worker escalation is settled', async () => {
    const w = await ownedWatcher()
    w.mailbox.push(escalation(w.watcherId))
    await w.tick()
    w.mailbox.push(
      mailboxEntry(w.watcherId, 2, {
        type: 'escalation',
        subject: 'Still blocked',
        payload: { dispatchId: 'dispatch-1' }
      })
    )

    await w.ownerContinues()
    expect((await w.service.fleet()).entries[0]?.entry.enrollment.enabled).toBe(false)

    await w.tick()
    await w.ownerContinues()
    await w.tick()

    expect(sendOwnerTurn).toHaveBeenCalledTimes(2)
    expect((await w.service.fleet()).entries[0]?.entry.enrollment.enabled).toBe(true)
  })

  it('stays parked when the escalated dispatch failed before the owner answered', async () => {
    const w = await ownedWatcher()
    w.mailbox.push(escalation(w.watcherId))
    await w.tick()
    w.mailbox.push(workerDone(w.watcherId, 'failed'))

    await w.ownerContinues()

    expect(sendOwnerTurn).toHaveBeenCalledTimes(1)
    expect((await w.service.fleet()).entries[0]?.entry.enrollment.enabled).toBe(false)
  })

  it('refuses to settle an open worker question, then hands it to a person', async () => {
    const w = await ownedWatcher()
    w.mailbox.push(
      mailboxEntry(w.watcherId, 1, {
        type: 'question',
        body: 'Which branch should I use?',
        payload: { dispatchId: 'dispatch-1' }
      })
    )
    await w.tick()

    await w.ownerContinues()
    expect(sendOwnerTurn).toHaveBeenCalledTimes(2)
    expect(sendOwnerTurn.mock.calls[1]?.[0].turnText).toContain('is still waiting for an answer')

    await w.ownerContinues()
    await w.tick()

    expect(sendOwnerTurn).toHaveBeenCalledTimes(2)
    expect(
      getLatestEscalations(w.service.ledger(w.watcherId)).find(
        (entry) => entry.escalationKind === 'owner-deviation'
      )?.status
    ).toBe('escalated')
  })
})

describe('a failed isolated node the kind reports on every tick', () => {
  it('pulses at once when first recorded, then polls while the owner works and after the hand-off', async () => {
    let nowMs = 100
    const w = await ownedWatcher({
      isolated: true,
      now: () => nowMs,
      kind: {
        decide: () => ({
          action: null,
          deviation: {
            kind: 'node-failed',
            dispatchId: 'dispatch-1',
            taskKey: 'task-1',
            failureClass: null,
            summary: null
          }
        })
      }
    })
    w.mailbox.push(workerDone(w.watcherId, 'failed'))
    const nextDelayAfterTick = async () => {
      w.schedule.mockClear()
      await w.tick()
      return w.schedule.mock.calls.at(-1)?.[1]
    }

    expect(await nextDelayAfterTick()).toBe(0)

    expect(await nextDelayAfterTick()).toBe(HEIMDALL_RAPID_POLL_MS)
    expect(sendOwnerTurn).toHaveBeenCalledTimes(1)

    nowMs += OWNER_STALL_THRESHOLD_MS
    expect(await nextDelayAfterTick()).toBe(HEIMDALL_RAPID_POLL_MS)
    expect(sendOwnerTurn).toHaveBeenCalledTimes(2)

    nowMs += OWNER_STALL_THRESHOLD_MS
    expect(await nextDelayAfterTick()).toBe(HEIMDALL_IDLE_POLL_MS)
    expect(
      getLatestEscalations(w.service.ledger(w.watcherId)).find(
        (entry) => entry.escalationKind === 'owner-deviation'
      )?.status
    ).toBe('escalated')
    expect((await w.service.fleet()).entries[0]?.entry.enrollment.enabled).toBe(true)
  })
})
