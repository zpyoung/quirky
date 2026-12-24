import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { HEIMDALL_BLOCKED_OPERATION_RUNTIME_CAPABILITY } from '../../shared/fork-heimdall/capability'
import type { Deviation } from '../../shared/fork-heimdall/owner/deviation'
import type { WatcherCommand } from '../../shared/fork-heimdall/fleet-types'
import { AvatarHold, setAvatarHold } from '../avatar/avatar-hold'
import { AvatarHeldItemsFile } from '../avatar/avatar-hold-persistence'
import { runItemAction, type AvatarItemActionRunner } from '../avatar/avatar-item-actions'
import { heimdallEscalationOfferInput } from '../avatar/avatar-offer-inputs'
import { NeedsYouLedger, setNeedsYouLedger } from '../needs-you/needs-you-ledger'
import { eraseRpcMethods, isStreamingMethod } from '../runtime/rpc/core'
import { HEIMDALL_METHODS } from '../runtime/rpc/methods/fork-heimdall/heimdall'
import { bindHeimdallKernel } from '../runtime/rpc/methods/fork-heimdall/kernel-binding'
import { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { HeimdallKernelHost } from './kernel-host'
import { enrollmentInput, harness, kind } from './kernel-service-test-harness'
import type * as OwnerBrief from './owner/owner-brief'
import { findOwnerDeviationEscalation, recordDeviation } from './owner/deviation-ledger'
import type * as OwnerReportIo from './owner/owner-report-io'
import { fakeOwner } from './owner/deviation-routing-test-harness'
import { OWNER_STALL_THRESHOLD_MS } from './owner/stall-detector'

const brief = vi.hoisted(() => ({ unsendable: false }))

vi.mock('electron', () => ({}))
vi.mock('./owner/owner-session', () => ({
  ensureOwnerSession: vi.fn(async () => ({})),
  sendOwnerTurn: vi.fn(async () => {}),
  releaseOwnerSession: vi.fn()
}))
vi.mock('./owner/owner-report-location', () => ({
  resolveOwnerReportLocation: vi.fn(async () => ({}))
}))
vi.mock('./owner/owner-report-io', async (importOriginal) => ({
  ...(await importOriginal<typeof OwnerReportIo>()),
  issueOwnerReportPath: vi.fn(async () => '/report/path.json'),
  ownerReportPathForWake: () => '/report/path.json',
  readOwnerReport: vi.fn(async () => ({ ok: false, reason: 'missing' }))
}))
vi.mock('./owner/owner-brief', async (importOriginal) => {
  const actual = await importOriginal<typeof OwnerBrief>()
  return {
    ...actual,
    buildOwnerBrief: (args: Parameters<typeof actual.buildOwnerBrief>[0]) => {
      const built = actual.buildOwnerBrief(args)
      return brief.unsendable ? { ...built, fitsStateBudget: false } : built
    }
  }
})

const DEVIATION: Deviation = {
  kind: 'check-failed',
  criterionId: 'unit',
  command: 'pnpm test',
  exitCode: 1,
  timedOut: false
}

beforeEach(() => {
  brief.unsendable = false
  vi.spyOn(HeimdallKernelHost.prototype, 'resolveLeaseTarget').mockResolvedValue({
    kind: 'folder',
    executionHostId: 'local',
    workspacePath: '/workspace/review-1',
    watcherId: 'id-1'
  })
})

afterEach(() => {
  setNeedsYouLedger(null)
  setAvatarHold(null)
})

/** A real kernel service beside a real Needs you ledger, joined only by the boot wiring. */
async function world() {
  const clock = { now: 1_000 }
  const now = () => clock.now
  const service = await harness({ now })
  service.service.registerKind(kind({ owner: fakeOwner(null) }))
  const persistence = new AvatarHeldItemsFile(() => service.directory)
  const hold = new AvatarHold({
    hostId: 'local',
    persistence,
    deliver: async () => true,
    hasReceipt: () => false,
    now
  })
  const inbox = new NeedsYouLedger({ hold, persistence, hostId: 'local', now })
  setAvatarHold(hold)
  setNeedsYouLedger(inbox)
  const announced: string[] = []
  inbox.onChange((item) => {
    if (item.state === 'direct' && !announced.includes(item.id)) {
      announced.push(item.id)
    }
  })
  const enrolled = await service.service.enroll(input())
  if (enrolled.status !== 'enrolled') {
    throw new Error('expected enrollment')
  }
  const watcherId = enrolled.entry.enrollment.watcherId
  const runtime = new QuirkyRuntimeService(null)
  bindHeimdallKernel(runtime, service.service)
  const run: AvatarItemActionRunner = async (_hostId, name, params) => {
    const capabilities = [HEIMDALL_BLOCKED_OPERATION_RUNTIME_CAPABILITY]
    if (name === 'status.get') {
      return { capabilities }
    }
    const method = eraseRpcMethods(HEIMDALL_METHODS).find((candidate) => candidate.name === name)
    if (!method || isStreamingMethod(method)) {
      throw new Error(`Missing ${name}`)
    }
    return method.handler(method.params?.parse(params), {
      runtime,
      clientKind: 'runtime',
      clientCapabilities: capabilities
    })
  }
  return { ...service, clock, hold, inbox, announced, watcherId, run }
}

function input() {
  return {
    ...enrollmentInput({ wallClockActiveMs: 100_000_000, turns: 100 }),
    owner: { agent: 'claude' as const }
  }
}

type World = Awaited<ReturnType<typeof world>>

async function tick(w: World, advanceMs = 0): Promise<void> {
  w.clock.now += advanceMs
  await w.service.reconcileForTesting(w.watcherId)
}

function observe(w: World): void {
  let id = 0
  recordDeviation(
    {
      ledgerStore: {
        read: (watcherId) => w.ledgerStore.read(watcherId),
        append: (_watcherId, entry) => void w.ledgerStore.append(entry)
      },
      now: () => w.clock.now,
      createId: () => `observed-${w.clock.now}-${++id}`
    },
    w.watcherId,
    DEVIATION
  )
}

async function escalate(w: World): Promise<void> {
  w.clock.now += 10
  observe(w)
  await tick(w)
  await tick(w, OWNER_STALL_THRESHOLD_MS)
  await tick(w, OWNER_STALL_THRESHOLD_MS)
}

async function command(w: World, next: WatcherCommand): Promise<void> {
  const { watcher } = await w.service.detail({
    watcherId: w.watcherId,
    connectionId: null,
    pairingRevision: null
  })
  await expect(
    w.service.command({
      target: watcher.target,
      expectedOwner: watcher.ownerFence,
      command: next
    })
  ).resolves.toMatchObject({ status: 'applied' })
}

function openItems(w: World) {
  return w.inbox.snapshot().filter((item) => item.kind === 'heimdall-escalation')
}

function onlyItem(w: World) {
  const items = openItems(w)
  expect(items).toHaveLength(1)
  return items[0]!
}

function answerFrom(w: World, item: ReturnType<typeof onlyItem>) {
  const stored = w.hold.items(['direct', 'resolved']).find((candidate) => candidate.id === item.id)!
  return runItemAction(w.run, stored, { text: 'Use main.' }, 'user')
}

function deviationStatus(w: World) {
  return findOwnerDeviationEscalation(w.ledgerStore.read(w.watcherId), w.watcherId, DEVIATION)
    ?.status
}

describe('Heimdall escalations in the inbox', () => {
  it('answers a recurrence from its own item after the first was resumed', async () => {
    const w = await world()
    await escalate(w)
    const first = onlyItem(w)

    await command(w, { kind: 'resume' })
    expect(openItems(w)).toEqual([])

    await escalate(w)
    const second = onlyItem(w)
    expect(second.id).not.toBe(first.id)
    expect(w.announced).toContain(second.id)

    await expect(answerFrom(w, second)).resolves.toEqual(['heimdall:answerBlockedOperation'])
    expect(openItems(w)).toEqual([])
  })

  it('notifies again when the answered owner turn cannot start', async () => {
    const w = await world()
    await escalate(w)
    const first = onlyItem(w)

    await answerFrom(w, first)
    expect(openItems(w)).toEqual([])

    brief.unsendable = true
    await tick(w, 10)
    expect(deviationStatus(w)).toBe('escalated')
    expect(onlyItem(w).id).not.toBe(first.id)
  })

  it('replaces an item an earlier release left open instead of refusing it forever', async () => {
    const w = await world()
    await escalate(w)
    await command(w, { kind: 'resume' })
    await escalate(w)
    // the old release never closed the first wait's item, and deduped the second into it
    w.hold.resolveHoldKey(onlyItem(w).holdKey)
    const current = w.clock.now
    w.clock.now = 500
    const escalationId = findOwnerDeviationEscalation(
      w.ledgerStore.read(w.watcherId),
      w.watcherId,
      DEVIATION
    )!.escalationId
    w.hold.offer(
      heimdallEscalationOfferInput(
        { watcherId: w.watcherId, entryId: escalationId, repoId: null, worktreeId: null },
        'an earlier wait'
      )
    )
    w.clock.now = current + 10
    const stale = onlyItem(w)

    await expect(answerFrom(w, stale)).rejects.toThrow('replaced by a newer one')
    const replacement = onlyItem(w)
    expect(replacement.id).not.toBe(stale.id)
    await expect(answerFrom(w, replacement)).resolves.toEqual(['heimdall:answerBlockedOperation'])
  })

  it('ends the item on disarm and takes the same deviation up again after a re-arm', async () => {
    const w = await world()
    await escalate(w)
    const first = onlyItem(w)

    await command(w, { kind: 'disarm' })
    expect(openItems(w)).toEqual([])
    const disarmedAtMs = w.clock.now

    w.clock.now += 1_000
    await expect(w.service.enroll(input())).resolves.toMatchObject({ status: 're-armed' })
    await tick(w)
    expect(w.ledgerStore.readTickTraces(w.watcherId).at(-1)?.snapshot).toMatchObject({
      blockedOperations: [{ disposition: 'cancelled' }]
    })
    const settled = w.ledgerStore
      .read(w.watcherId)
      .entries.findLast(
        (entry) => entry.kind === 'escalation' && entry.escalationKind === 'owner-deviation'
      )
    expect(settled).toMatchObject({ status: 'resolved', atMs: disarmedAtMs })

    await escalate(w)
    expect(onlyItem(w).id).not.toBe(first.id)
  })

  it('takes up a deviation an earlier release left escalated across a disarm', async () => {
    const w = await world()
    await escalate(w)
    const before = await w.service.blockedOperations(w.watcherId)
    // the old disarm resolved only open rows and left this one escalated
    w.ledgerStore.append({
      eventId: 'old-disarm',
      watcherId: w.watcherId,
      atMs: w.clock.now + 5,
      origin: 'owner',
      class: 'fact',
      kind: 'escalation',
      escalationId: 'control-disarm:old',
      escalationKind: 'control-disarm',
      status: 'resolved',
      foldCount: 1
    })
    w.clock.now += 10
    observe(w)

    expect(deviationStatus(w)).toBe('open')
    const after = await w.service.blockedOperations(w.watcherId)
    const next = after.find((operation) => operation.kind === 'owner-decision')!
    expect(next.occurrenceId).not.toBe(before[0]?.occurrenceId)
    expect(next).toMatchObject({ generation: 1, revision: 1, openedAtMs: w.clock.now })
    expect(openItems(w)).toEqual([])
  })

  it('offers only resume for a deviation this build cannot decode', async () => {
    const w = await world()
    w.ledgerStore.append({
      eventId: 'from-a-newer-build',
      watcherId: w.watcherId,
      atMs: w.clock.now,
      origin: 'owner',
      class: 'fact',
      kind: 'escalation',
      escalationId: 'unknown-deviation',
      escalationKind: 'owner-deviation',
      status: 'open',
      foldCount: 1,
      reason: 'a kind this build does not know'
    })
    await tick(w)

    const [operation] = await w.service.blockedOperations(w.watcherId)
    expect(operation?.allowedActions).toEqual(['resume'])
    await expect(answerFrom(w, onlyItem(w))).rejects.toThrow('resume the watcher instead')
  })
})
