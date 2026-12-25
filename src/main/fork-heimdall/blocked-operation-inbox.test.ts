import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { parseHoldKey } from '../../shared/avatar/avatar-hold-keys'
import { HEIMDALL_BLOCKED_OPERATION_RUNTIME_CAPABILITY } from '../../shared/fork-heimdall/capability'
import type { LedgerEntry } from '../../shared/fork-heimdall/ledger-types'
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
import {
  action,
  enrollmentInput,
  harness,
  kind,
  runningDispatch
} from './kernel-service-test-harness'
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
async function world(
  overrides: Parameters<typeof kind>[0] = {},
  options: Omit<NonNullable<Parameters<typeof harness>[0]>, 'now'> = {}
) {
  const clock = { now: 1_000 }
  const now = () => clock.now
  const service = await harness({ ...options, now })
  service.service.registerKind(kind({ owner: fakeOwner(null), ...overrides }))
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

function answerFrom(
  w: World,
  item: ReturnType<typeof onlyItem>,
  answer: Parameters<typeof runItemAction>[2] = { text: 'Use main.' }
) {
  const stored = w.hold.items(['direct', 'resolved']).find((candidate) => candidate.id === item.id)!
  return runItemAction(w.run, stored, answer, 'user')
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

  it('gives the deviation a fresh owner turn when its parked watcher is enrolled again', async () => {
    const w = await world()
    await escalate(w)
    const first = onlyItem(w)

    w.clock.now += 1_000
    await expect(w.service.enroll(input())).resolves.toMatchObject({ status: 're-armed' })
    expect(openItems(w)).toEqual([])

    observe(w)
    await tick(w)
    await expect(w.service.blockedOperations(w.watcherId)).resolves.toMatchObject([
      { kind: 'owner-decision', responder: { kind: 'owner' }, openedAtMs: w.clock.now }
    ])

    await tick(w, OWNER_STALL_THRESHOLD_MS)
    await tick(w, OWNER_STALL_THRESHOLD_MS)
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

/** Workers whose attempts are isolated, so their escalations park nothing. */
const ISOLATED = {
  concurrency: {
    canRunAlongside: () => false,
    shouldDrainBudget: () => false,
    preserveAttemptOnContentChange: () => false,
    canRunWhenBudgetExhausted: () => false,
    isIsolatedAttempt: () => true,
    retainWorker: () => false
  }
}

/** A worker that goes silent until the stall reaches you. */
async function escalateStall(w: World): Promise<void> {
  w.clock.now += 10
  for (const entry of runningDispatch(w.watcherId)) {
    w.ledgerStore.append({ ...entry, atMs: w.clock.now })
  }
  await tick(w, OWNER_STALL_THRESHOLD_MS)
  await tick(w, OWNER_STALL_THRESHOLD_MS)
  await tick(w, OWNER_STALL_THRESHOLD_MS)
}

function endDispatch(w: World): void {
  const running = runningDispatch(w.watcherId)[1]!
  if (running.kind !== 'attempt') {
    throw new Error('expected an attempt')
  }
  w.ledgerStore.append({
    ...running,
    eventId: 'attempt-ended',
    atMs: w.clock.now,
    state: 'settled',
    effect: 'not-landed'
  })
}

/** What an earlier release left behind: an item nothing ever ended. */
function leaveItemOpen(w: World, entryId: string): void {
  w.hold.offer(
    heimdallEscalationOfferInput(
      { watcherId: w.watcherId, entryId, repoId: null, worktreeId: null },
      'left open'
    )
  )
}

function escalationIdOf(w: World, item: ReturnType<typeof onlyItem>): string {
  const key = parseHoldKey(item.holdKey)
  if (key?.kind !== 'heimdall' || key.watcherId !== w.watcherId) {
    throw new Error('expected a watcher item')
  }
  return key.entryId
}

const DISMISSABLE = {
  blocked: true,
  group: 'blocking',
  counted: true,
  answerShape: 'options',
  answerOptions: [{ id: 'dismiss', label: 'Dismiss' }]
}

/** A worker's mailbox message the owner cannot take up, so it reaches you. */
async function worldWithWorkerMail(
  type: 'escalation' | 'question',
  overrides: Parameters<typeof kind>[0] = {}
): Promise<World> {
  brief.unsendable = true
  const mail: LedgerEntry[] = []
  const w = await world(overrides, { mailbox: () => mail })
  for (const entry of runningDispatch(w.watcherId)) {
    w.ledgerStore.append({ ...entry, atMs: w.clock.now })
  }
  mail.push({
    eventId: 'mail',
    watcherId: w.watcherId,
    atMs: w.clock.now,
    origin: 'owner',
    class: 'fact',
    kind: 'evidence',
    evidenceKind: 'orchestration-mailbox',
    source: {
      kind: 'orchestration',
      sequence: 1,
      messageId: 'message-1',
      deliveryId: 'delivery-1'
    },
    payload: {
      type,
      subject: 'Blocked',
      body: 'Which branch?',
      payload: { dispatchId: 'dispatch-1' }
    }
  })
  await tick(w, 10)
  await tick(w, 10)
  return w
}

function resolutionOf(w: World, itemId: string) {
  return w.inbox.get(itemId)?.resolution
}

function appendOldDisarm(w: World): void {
  w.ledgerStore.append({
    eventId: 'old-disarm',
    watcherId: w.watcherId,
    atMs: w.clock.now,
    origin: 'owner',
    class: 'fact',
    kind: 'escalation',
    escalationId: 'control-disarm:old',
    escalationKind: 'control-disarm',
    status: 'resolved',
    foldCount: 1
  })
}

describe('Heimdall inbox items whose wait is over', () => {
  it('ends an item an earlier release left open once nothing recurs, as ended by its source', async () => {
    const w = await world()
    await escalate(w)
    const escalationId = escalationIdOf(w, onlyItem(w))
    await command(w, { kind: 'resume' })
    w.clock.now += 10
    leaveItemOpen(w, escalationId)
    const stale = onlyItem(w)
    const claim = { by: 'you' as const, reason: 'answered' as const, at: w.clock.now }
    const heard: (string | undefined)[] = []
    w.inbox.onChange((item) => heard.push(item.resolution?.by))

    w.inbox.claim(stale.id, claim)
    await expect(answerFrom(w, stale)).rejects.toThrow('no longer waiting')
    w.inbox.unclaim(stale.id, claim)

    expect(heard.at(-1)).toBe('source')

    expect(openItems(w)).toEqual([])
    expect(resolutionOf(w, stale.id)).toMatchObject({ by: 'source' })
  })

  it('ends the item when the watcher reaches a terminal state, and on a later read', async () => {
    let done = false
    const w = await world({
      ...ISOLATED,
      stopPredicates: [
        {
          id: 'done',
          disposition: 'terminal',
          evaluate: () => (done ? { stop: true, reason: 'done' } : { stop: false })
        }
      ]
    })
    await escalateStall(w)
    const item = onlyItem(w)
    const escalationId = escalationIdOf(w, item)
    endDispatch(w)
    leaveItemOpen(w, escalationId)
    const second = onlyItem(w)

    done = true
    await tick(w, 10)

    expect(openItems(w)).toEqual([])
    expect(resolutionOf(w, second.id)).toMatchObject({ by: 'source' })

    leaveItemOpen(w, escalationId)
    await w.service.blockedOperations(w.watcherId)
    expect(openItems(w)).toEqual([])
  })

  it('ends an item of a removed watcher when it is read', async () => {
    const w = await world()
    w.hold.offer(
      heimdallEscalationOfferInput(
        { watcherId: 'removed', entryId: 'gone', repoId: null, worktreeId: null },
        'left open'
      )
    )

    await expect(w.service.blockedOperations('removed')).rejects.toThrow()

    expect(openItems(w)).toEqual([])
  })

  it('offers only Dismiss for an escalation that parks nothing, and still counts it', async () => {
    const w = await world(ISOLATED)
    await escalateStall(w)
    const item = onlyItem(w)

    expect(item).toMatchObject(DISMISSABLE)
    expect(item.originalText).toContain('The watcher is not waiting for a reply.')
    await expect(answerFrom(w, item)).rejects.toThrow('Choose Dismiss')
    await expect(answerFrom(w, item, { optionId: 'dismiss', text: 'Why?' })).rejects.toThrow(
      'Choose Dismiss'
    )
    await expect(answerFrom(w, item, { optionId: 'dismiss' })).resolves.toEqual([])
    expect(deviationStatus(w)).not.toBe('open')
  })

  it('lets an item an earlier release left for an unparked wait be dismissed', async () => {
    const w = await world(ISOLATED)
    await escalateStall(w)
    const current = onlyItem(w)
    w.hold.resolveHoldKey(current.holdKey)
    leaveItemOpen(w, escalationIdOf(w, current))
    const old = onlyItem(w)
    expect(old.answerOptions).toBeUndefined()

    await expect(answerFrom(w, old)).rejects.toThrow('Dismiss')

    const replacement = onlyItem(w)
    expect(replacement.id).not.toBe(old.id)
    expect(replacement).toMatchObject(DISMISSABLE)
    await expect(answerFrom(w, replacement, { optionId: 'dismiss' })).resolves.toEqual([])
  })

  it('counts an isolated worker question while the worker waits', async () => {
    const w = await worldWithWorkerMail('question', ISOLATED)

    expect(
      w.ledgerStore
        .read(w.watcherId)
        .entries.findLast(
          (entry) => entry.kind === 'escalation' && entry.escalationKind === 'worker-question'
        )
    ).toMatchObject({ status: 'open' })
    const item = onlyItem(w)
    expect(item).toMatchObject(DISMISSABLE)
    expect(item.originalText).toContain(
      "A worker is waiting for a reply. Answer it in the watcher's worker list. Dismiss only closes this notice."
    )
    expect(item.originalText).not.toContain('not waiting')
    await expect(answerFrom(w, item)).rejects.toThrow(
      'This item sends no reply. Choose Dismiss to close this notice.'
    )
  })

  it.each([
    ['escalation', 'resume the watcher first'],
    ['question', "reply to the worker's question first"]
  ] as const)(
    'names what releases the park a worker %s holds, and keeps the item counted',
    async (type, step) => {
      const w = await worldWithWorkerMail(type)
      const item = onlyItem(w)

      expect(item).toMatchObject({ blocked: true, counted: true })
      expect(item.answerOptions).toBeUndefined()
      await expect(answerFrom(w, item)).rejects.toThrow(step)
      expect(onlyItem(w).id).toBe(item.id)
    }
  )

  it('ends an unparked escalation item when its dispatch ends', async () => {
    const w = await world(ISOLATED)
    await escalateStall(w)
    const item = onlyItem(w)

    endDispatch(w)

    expect(openItems(w)).toEqual([])
    expect(resolutionOf(w, item.id)).toMatchObject({ by: 'source' })
    await w.service.blockedOperations(w.watcherId)
    expect(openItems(w)).toEqual([])
  })

  it('raises a stall again that an earlier release left escalated across a disarm', async () => {
    const w = await world(ISOLATED)
    await escalateStall(w)
    const first = onlyItem(w)
    appendOldDisarm(w)

    await tick(w, OWNER_STALL_THRESHOLD_MS)

    const [operation] = await w.service.blockedOperations(w.watcherId)
    expect(operation).toMatchObject({ openedAtMs: w.clock.now, responder: { kind: 'owner' } })
    expect(openItems(w).map((item) => item.id)).not.toContain(first.id)
  })

  it('still waits on an unresolved attempt after a disarm and a re-arm', async () => {
    const w = await world({ resolveOutcome: () => ({ effect: 'indeterminate' }) })
    const attempted: LedgerEntry = {
      eventId: 'attempted',
      watcherId: w.watcherId,
      atMs: w.clock.now,
      origin: 'owner',
      class: 'fact',
      kind: 'attempt',
      attemptId: 'attempt-1',
      fingerprint: 'fingerprint-1',
      action: action('revision-1'),
      state: 'attempted'
    }
    w.ledgerStore.append(attempted)
    w.ledgerStore.append({
      ...attempted,
      eventId: 'indeterminate',
      atMs: w.clock.now,
      state: 'settled',
      effect: 'indeterminate'
    })
    await command(w, { kind: 'disarm' })
    await expect(w.service.blockedOperations(w.watcherId)).resolves.toEqual([])

    w.clock.now += 1_000
    await w.service.enroll(input())
    await tick(w)

    await expect(w.service.blockedOperations(w.watcherId)).resolves.toMatchObject([
      { kind: 'automatic-retry' }
    ])
    expect(w.ledgerStore.readTickTraces(w.watcherId).at(-1)?.snapshot).toMatchObject({
      blockedOperations: [{ disposition: 'waiting' }]
    })
  })

  it('traces a cancelled wait once when the same deviation recurs on the first tick', async () => {
    const w = await world()
    await escalate(w)
    await command(w, { kind: 'disarm' })
    w.clock.now += 1_000
    await w.service.enroll(input())
    observe(w)
    const reports = () => w.ledgerStore.readTickTraces(w.watcherId).at(-1)?.snapshot

    await tick(w)
    expect(reports()).toMatchObject({
      blockedOperations: [{ disposition: 'cancelled' }, { disposition: 'waiting' }]
    })

    await tick(w, 10)
    expect(reports()).toMatchObject({ blockedOperations: [{ disposition: 'waiting' }] })
    expect(reports()).not.toMatchObject({
      blockedOperations: [{ disposition: 'cancelled' }, { disposition: 'waiting' }]
    })
  })
})
