import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  BlockedOperation,
  BlockedOperationCommand
} from '../../shared/fork-heimdall/blocked-operation'
import { BLOCKED_OPERATION_HANDOFF_FIXTURE } from '../../shared/fork-heimdall/blocked-operation-handoff-fixture'
import { getLatestApproval, getLatestEscalations } from '../../shared/fork-heimdall/ledger-queries'
import type { LedgerEntry } from '../../shared/fork-heimdall/ledger-types'
import type { Deviation } from '../../shared/fork-heimdall/owner/deviation'
import { HEIMDALL_CHANNELS, BlockedOperationsResultSchema } from '../../shared/fork-heimdall/api'
import { HEIMDALL_BLOCKED_OPERATION_RUNTIME_CAPABILITY } from '../../shared/fork-heimdall/capability'
import { eraseRpcMethods, isStreamingMethod } from '../runtime/rpc/core'
import { HEIMDALL_METHODS } from '../runtime/rpc/methods/fork-heimdall/heimdall'
import { bindHeimdallKernel } from '../runtime/rpc/methods/fork-heimdall/kernel-binding'
import { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import {
  HEIMDALL_ENGINE_RESPONDER,
  HEIMDALL_OPERATOR_RESPONDER,
  heimdallBlockedOperations
} from './blocked-operation-projection'
import { HeimdallKernelHost } from './kernel-host'
import { enrollmentInput, harness, kind } from './kernel-service-test-harness'
import {
  escalateDeviationToHuman,
  findOwnerDeviationEscalation,
  ownerDeviationWakeToken,
  recordDeviation,
  resolveDeviation,
  type DeviationRecordDependencies
} from './owner/deviation-ledger'
import type * as OwnerReportIo from './owner/owner-report-io'
import { fakeOwner } from './owner/deviation-routing-test-harness'
import { OWNER_STALL_THRESHOLD_MS } from './owner/stall-detector'

const offer = vi.hoisted(() => vi.fn(() => 'held' as const))

vi.mock('electron', () => ({}))
vi.mock('../avatar/avatar-offer', () => ({
  offerToAvatar: offer,
  isHeldByAvatar: () => false,
  resolveAvatarItem: () => {},
  hasAvatarItemOlderThan: () => false,
  hasAvatarItemWithoutOptions: () => false,
  resolveAvatarItemOlderThan: () => {},
  resolveAvatarItemsWhere: () => {}
}))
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

const DEVIATION: Deviation = {
  kind: 'check-failed',
  criterionId: 'unit',
  command: 'pnpm test',
  exitCode: 1,
  timedOut: false
}

beforeEach(() => {
  offer.mockClear()
  vi.spyOn(HeimdallKernelHost.prototype, 'resolveLeaseTarget').mockResolvedValue({
    kind: 'folder',
    executionHostId: 'local',
    workspacePath: '/workspace/review-1',
    watcherId: 'id-1'
  })
})

function ownedKind() {
  return kind({ owner: fakeOwner(null) })
}

async function world(directory?: string) {
  const clock = { now: 1_000 }
  const service = await harness({ now: () => clock.now, ...(directory ? { directory } : {}) })
  service.service.registerKind(ownedKind())
  let id = 0
  const record: DeviationRecordDependencies = {
    ledgerStore: {
      read: (watcherId) => service.ledgerStore.read(watcherId),
      append: (_watcherId, entry) => void service.ledgerStore.append(entry)
    },
    now: () => clock.now,
    createId: () => `seed-${directory ? 'b' : 'a'}-${++id}`
  }
  return { ...service, clock, record }
}

type World = Awaited<ReturnType<typeof world>>

async function enroll(w: World): Promise<string> {
  const result = await w.service.enroll({
    ...enrollmentInput({ wallClockActiveMs: 100_000_000, turns: 100 }),
    owner: { agent: 'claude' }
  })
  if (result.status !== 'enrolled') {
    throw new Error('expected enrollment')
  }
  return result.entry.enrollment.watcherId
}

async function tick(w: World, watcherId: string, advanceMs = 0): Promise<void> {
  w.clock.now += advanceMs
  await w.service.reconcileForTesting(watcherId)
}

/** The owner is woken, times out, is re-woken, times out again. */
async function timeOutOwner(w: World, watcherId: string): Promise<void> {
  recordDeviation(w.record, watcherId, DEVIATION)
  await tick(w, watcherId)
  await tick(w, watcherId, OWNER_STALL_THRESHOLD_MS)
  await tick(w, watcherId, OWNER_STALL_THRESHOLD_MS)
}

async function onlyOperation(w: World, watcherId: string, kindName: string) {
  const operation = (await w.service.blockedOperations(watcherId)).find(
    (candidate) => candidate.kind === kindName
  )
  if (!operation) {
    throw new Error(`expected a ${kindName} operation`)
  }
  return operation
}

function answer(
  operation: BlockedOperation,
  operationId: string,
  body = 'Use main.'
): BlockedOperationCommand {
  return {
    version: 1,
    operationId,
    scope: {
      host: operation.host,
      project: operation.project,
      sourceEngine: operation.sourceEngine,
      runId: operation.runId
    },
    occurrenceId: operation.occurrenceId,
    generation: operation.generation,
    expectedRevision: operation.revision,
    responder: operation.responder,
    action: 'answer',
    body
  }
}

function deviationRows(w: World, watcherId: string) {
  return w.ledgerStore
    .read(watcherId)
    .entries.filter(
      (entry): entry is Extract<LedgerEntry, { kind: 'escalation' }> =>
        entry.kind === 'escalation' && entry.escalationKind === 'owner-deviation'
    )
}

function ownerParks(w: World, watcherId: string) {
  return w.ledgerStore
    .read(watcherId)
    .entries.filter(
      (entry) =>
        entry.kind === 'escalation' &&
        entry.escalationKind === 'park-owner-escalation' &&
        entry.status === 'open'
    )
}

function currentDeviation(w: World, watcherId: string) {
  const entry = findOwnerDeviationEscalation(w.ledgerStore.read(watcherId), watcherId, DEVIATION)
  if (!entry) {
    throw new Error('expected a deviation')
  }
  return entry
}

describe('Heimdall blocked operations', () => {
  it('escalates a twice-silent owner once and settles competing answers once', async () => {
    const w = await world()
    const watcherId = await enroll(w)
    recordDeviation(w.record, watcherId, DEVIATION)
    await tick(w, watcherId)
    const waiting = await onlyOperation(w, watcherId, 'owner-decision')
    expect(waiting).toMatchObject({
      responder: { kind: 'owner', id: 'claude' },
      generation: 1,
      allowedActions: ['intervene'],
      fallback: 're-wake'
    })
    await tick(w, watcherId, OWNER_STALL_THRESHOLD_MS)
    await tick(w, watcherId, OWNER_STALL_THRESHOLD_MS)
    await tick(w, watcherId, OWNER_STALL_THRESHOLD_MS)

    expect(deviationRows(w, watcherId).filter((row) => row.status === 'escalated')).toHaveLength(1)
    expect(ownerParks(w, watcherId)).toHaveLength(1)
    expect(offer).toHaveBeenCalledTimes(1)
    const escalated = await onlyOperation(w, watcherId, 'owner-decision')
    expect(escalated).toMatchObject({
      occurrenceId: waiting.occurrenceId,
      responder: HEIMDALL_OPERATOR_RESPONDER,
      generation: 2,
      allowedActions: ['answer'],
      wait: { policy: 'indefinite' }
    })

    // the owner, displaced by the transfer, replies with what it read before
    await expect(
      w.service.answerBlockedOperation({ ...answer(waiting, 'late'), action: 'intervene' })
    ).resolves.toMatchObject({ status: 'refused', reason: 'displaced-responder' })

    const [first, second] = await Promise.all([
      w.service.answerBlockedOperation(answer(escalated, 'op-1')),
      w.service.answerBlockedOperation(answer(escalated, 'op-2', 'Use dev.'))
    ])
    expect(first).toMatchObject({ status: 'applied', operationId: 'op-1' })
    expect(second).toMatchObject({ status: 'refused', reason: 'displaced-responder' })
    expect(currentDeviation(w, watcherId).humanReply?.body).toBe('Use main.')

    w.clock.now += 5
    await expect(w.service.answerBlockedOperation(answer(escalated, 'op-1'))).resolves.toEqual(
      first
    )
    await expect(
      w.service.answerBlockedOperation(answer(escalated, 'op-1', 'Use dev.'))
    ).resolves.toMatchObject({ reason: 'operation-conflict' })
    expect(deviationRows(w, watcherId).filter((row) => row.humanReply)).toHaveLength(1)
  })

  it('reproduces the shared handoff fixture through the real Heimdall path', async () => {
    const fixture = BLOCKED_OPERATION_HANDOFF_FIXTURE
    const w = await world()
    const watcherId = await enroll(w)
    const transferred = (operation: BlockedOperation) => ({
      kind: operation.kind,
      responder: operation.responder,
      generation: operation.generation,
      allowedActions: operation.allowedActions,
      fallback: operation.fallback,
      policy: operation.wait.policy,
      history: operation.history.map((event) => event.event)
    })
    recordDeviation(w.record, watcherId, DEVIATION)
    await tick(w, watcherId)
    // two clients read the same occurrence, and one of them goes offline with it
    const offline = await onlyOperation(w, watcherId, 'owner-decision')
    const online = await onlyOperation(w, watcherId, 'owner-decision')
    expect(online).toEqual(offline)
    expect(transferred(offline)).toEqual(transferred(fixture.beforeTransfer))
    await tick(w, watcherId, OWNER_STALL_THRESHOLD_MS)
    await tick(w, watcherId, OWNER_STALL_THRESHOLD_MS)
    const current = await onlyOperation(w, watcherId, 'owner-decision')
    expect(transferred(current)).toEqual(transferred(fixture.afterTransfer))

    const replay = { ...answer(offline, 'offline-reply'), action: 'intervene' as const }
    await expect(w.service.answerBlockedOperation(replay)).resolves.toMatchObject({
      reason: fixture.cases[0]?.refusal
    })
    await expect(
      w.service.answerBlockedOperation({
        ...answer(current, 'old-generation'),
        generation: offline.generation
      })
    ).resolves.toMatchObject({ reason: fixture.cases[1]?.refusal })
    await expect(
      w.service.answerBlockedOperation(answer(current, 'current-reply'))
    ).resolves.toMatchObject({ status: 'applied' })

    resolveDeviation(w.record, watcherId, currentDeviation(w, watcherId))
    recordDeviation(w.record, watcherId, DEVIATION)
    await tick(w, watcherId)
    const next = await onlyOperation(w, watcherId, 'owner-decision')
    expect(next.occurrenceId).not.toBe(offline.occurrenceId)
    expect(transferred(next)).toEqual(transferred(fixture.nextOccurrence))
    await expect(
      w.service.answerBlockedOperation(answer(current, 'late-reply'))
    ).resolves.toMatchObject({ reason: fixture.cases[3]?.refusal })
  })

  it('gives a reader without the grant no detail and a delayed replay no second effect', async () => {
    const w = await world()
    const watcherId = await enroll(w)
    await timeOutOwner(w, watcherId)
    const runtime = new QuirkyRuntimeService(null)
    bindHeimdallKernel(runtime, w.service)
    const call = async (name: string, params: unknown, capabilities: string[]) => {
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
    const target = { watcherId, connectionId: null, pairingRevision: null }
    const read = async (capabilities: string[]) => {
      const result = await call(HEIMDALL_CHANNELS.blockedOperations, target, capabilities)
      return BlockedOperationsResultSchema.parse(result).operations?.[0]
    }
    const granted = await read([HEIMDALL_BLOCKED_OPERATION_RUNTIME_CAPABILITY])
    expect(granted?.reason).toContain('check-failed')
    const revoked = await read([])
    expect(revoked).toMatchObject({
      occurrenceId: granted?.occurrenceId,
      reason: null,
      evidence: []
    })
    expect(JSON.stringify(revoked)).not.toContain('check-failed: ')

    const request = { target, command: answer(granted!, 'op-1', 'private words') }
    const applied = await call(HEIMDALL_CHANNELS.answerBlockedOperation, request, [
      HEIMDALL_BLOCKED_OPERATION_RUNTIME_CAPABILITY
    ])
    const delayed = await call(HEIMDALL_CHANNELS.answerBlockedOperation, request, [])
    expect(delayed).toEqual(applied)
    expect(JSON.stringify(delayed)).not.toContain('private words')
    expect(deviationRows(w, watcherId).filter((row) => row.humanReply)).toHaveLength(1)
    await expect(
      call(
        HEIMDALL_CHANNELS.answerBlockedOperation,
        { ...request, target: { ...target, watcherId: 'another' } },
        []
      )
    ).resolves.toMatchObject({ reason: 'wrong-scope' })
  })

  it('gives an answered turn a new wake token and keeps a later occurrence out of reach', async () => {
    const w = await world()
    const watcherId = await enroll(w)
    recordDeviation(w.record, watcherId, DEVIATION)
    const firstToken = ownerDeviationWakeToken(currentDeviation(w, watcherId))
    await timeOutOwner(w, watcherId)
    const earlier = await onlyOperation(w, watcherId, 'owner-decision')
    const applied = await w.service.answerBlockedOperation(answer(earlier, 'op-1'))
    const reopened = currentDeviation(w, watcherId)
    expect(reopened.foldCount).toBe(1)
    expect(ownerDeviationWakeToken(reopened)).not.toBe(firstToken)
    expect((await onlyOperation(w, watcherId, 'owner-decision')).occurrenceId).toBe(
      earlier.occurrenceId
    )

    resolveDeviation(w.record, watcherId, reopened)
    await timeOutOwner(w, watcherId)
    const later = await onlyOperation(w, watcherId, 'owner-decision')
    expect(later.occurrenceId).not.toBe(earlier.occurrenceId)
    expect(later.history.some((event) => event.event === 'answered')).toBe(false)
    expect(currentDeviation(w, watcherId).humanReply).toBeUndefined()

    await expect(w.service.answerBlockedOperation(answer(earlier, 'op-2'))).resolves.toMatchObject({
      reason: 'stale-occurrence'
    })
    await expect(w.service.answerBlockedOperation(answer(earlier, 'op-1'))).resolves.toEqual(
      applied
    )
    expect(currentDeviation(w, watcherId).status).toBe('escalated')
  })

  it('finishes a transfer a crash left unnotified and unparked, exactly once', async () => {
    const before = await world()
    const watcherId = await enroll(before)
    recordDeviation(before.record, watcherId, DEVIATION)
    const crashing: DeviationRecordDependencies = {
      ...before.record,
      ledgerStore: {
        read: before.record.ledgerStore.read,
        append: (id, entry) => {
          before.record.ledgerStore.append(id, entry)
          throw new Error('crash after the transfer')
        }
      }
    }
    expect(() =>
      escalateDeviationToHuman(
        crashing,
        watcherId,
        currentDeviation(before, watcherId),
        'no reply',
        { parks: true }
      )
    ).toThrow('crash after the transfer')
    offer.mockClear()

    const after = await world(before.directory)
    await tick(after, watcherId)
    await tick(after, watcherId)

    expect(offer).toHaveBeenCalledTimes(1)
    expect(ownerParks(after, watcherId)).toHaveLength(1)
    expect((await onlyOperation(after, watcherId, 'owner-decision')).allowedActions).toEqual([
      'answer'
    ])
  })

  it('never revives a disarmed wait or accepts its delayed reply', async () => {
    const w = await world()
    const watcherId = await enroll(w)
    await timeOutOwner(w, watcherId)
    const escalated = await onlyOperation(w, watcherId, 'owner-decision')
    const { watcher } = await w.service.detail({
      watcherId,
      connectionId: null,
      pairingRevision: null
    })
    await w.service.command({
      target: watcher.target,
      expectedOwner: watcher.ownerFence,
      command: { kind: 'disarm' }
    })
    offer.mockClear()

    await expect(
      w.service.answerBlockedOperation(answer(escalated, 'op-1'))
    ).resolves.toMatchObject({ status: 'refused', reason: 'already-settled' })
    await expect(
      w.service.answerBlockedOperation({
        ...answer(escalated, 'op-2'),
        scope: { ...answer(escalated, 'op-2').scope, project: 'another' }
      })
    ).resolves.toMatchObject({ reason: 'wrong-scope' })
    await tick(w, watcherId)

    expect(offer).not.toHaveBeenCalled()
    expect(ownerParks(w, watcherId)).toHaveLength(1)
    expect(w.enrollmentStore.get(watcherId)?.enabled).toBe(false)
    expect(await w.service.blockedOperations(watcherId)).toEqual([])
  })

  it('waits on approval, a pause and an unknown outcome without letting an answer move them', async () => {
    const w = await world()
    const watcherId = await enroll(w)
    const scope = { actionKind: 'merge', contentIdentity: 'revision-1', evidenceKey: 'merge:1' }
    w.ledgerStore.append({
      eventId: 'approval-hold',
      watcherId,
      atMs: w.clock.now,
      origin: 'owner',
      class: 'fact',
      kind: 'escalation',
      escalationId: 'approval-1',
      escalationKind: 'awaiting-approval',
      status: 'open',
      foldCount: 1,
      approvalScope: scope
    })
    w.ledgerStore.append({
      eventId: 'unknown-outcome',
      watcherId,
      atMs: w.clock.now,
      origin: 'owner',
      class: 'fact',
      kind: 'attempt',
      attemptId: 'attempt-1',
      fingerprint: 'fingerprint-1',
      action: {
        kind: 'apply-review-fix',
        capability: 'write',
        visibility: 'external',
        contentIdentity: 'revision-1',
        evidenceKey: 'review:1'
      },
      state: 'settled',
      effect: 'indeterminate'
    })

    const approval = await onlyOperation(w, watcherId, 'user-approval')
    expect(approval.allowedActions).toEqual(['approve'])
    await expect(w.service.answerBlockedOperation(answer(approval, 'op-1'))).resolves.toMatchObject(
      { status: 'refused', reason: 'not-permitted' }
    )
    expect(w.ledgerStore.read(watcherId).entries.some((entry) => entry.kind === 'approval')).toBe(
      false
    )
    expect(await onlyOperation(w, watcherId, 'automatic-retry')).toMatchObject({
      responder: { kind: 'engine' },
      allowedActions: [],
      occurrenceId: 'attempt-1'
    })

    const { watcher } = await w.service.detail({
      watcherId,
      connectionId: null,
      pairingRevision: null
    })
    await w.service.command({
      target: watcher.target,
      expectedOwner: watcher.ownerFence,
      command: { kind: 'pause' }
    })
    expect(await onlyOperation(w, watcherId, 'intentional-pause')).toMatchObject({
      allowedActions: ['resume'],
      openedAtMs: null,
      wait: { policy: 'indefinite' }
    })
  })

  it('dates a cancellation at the stop, not at the last thing the wait recorded', async () => {
    const w = await world()
    const watcherId = await enroll(w)
    await timeOutOwner(w, watcherId)
    const stoppedAtMs = w.clock.now + 1_000
    // an earlier release's disarm, which left the escalated row unresolved
    w.ledgerStore.append({
      eventId: 'old-disarm',
      watcherId,
      atMs: stoppedAtMs,
      origin: 'owner',
      class: 'fact',
      kind: 'escalation',
      escalationId: 'control-disarm:old',
      escalationKind: 'control-disarm',
      status: 'resolved',
      foldCount: 1
    })

    const operation = heimdallBlockedOperations(
      w.enrollmentStore.get(watcherId)!,
      w.ledgerStore.read(watcherId)
    ).find((candidate) => candidate.kind === 'owner-decision')

    expect(operation?.settled).toEqual({ disposition: 'cancelled', atMs: stoppedAtMs })
    expect(operation?.history.at(-1)).toMatchObject({
      event: 'settled',
      disposition: 'cancelled',
      atMs: stoppedAtMs
    })
  })

  it('names no one to act on a deviation when no owner is configured', async () => {
    const w = await world()
    const enrolled = await w.service.enroll(
      enrollmentInput({ wallClockActiveMs: 100_000_000, turns: 100 })
    )
    if (enrolled.status !== 'enrolled') {
      throw new Error('expected enrollment')
    }
    const watcherId = enrolled.entry.enrollment.watcherId
    recordDeviation(w.record, watcherId, DEVIATION)
    await tick(w, watcherId)

    expect(await onlyOperation(w, watcherId, 'owner-decision')).toMatchObject({
      responder: HEIMDALL_ENGINE_RESPONDER,
      allowedActions: [],
      fallback: 'none'
    })
    expect(offer).not.toHaveBeenCalled()
  })

  it('gives a new approval wait nothing from the one approved before it', async () => {
    const w = await world()
    const watcherId = await enroll(w)
    const scope = (contentIdentity: string) => ({
      actionKind: 'merge',
      contentIdentity,
      evidenceKey: 'merge:1'
    })
    const hold = (eventId: string, contentIdentity: string) =>
      w.ledgerStore.append({
        eventId,
        watcherId,
        atMs: w.clock.now,
        origin: 'owner',
        class: 'fact',
        kind: 'escalation',
        escalationId: 'approval-1',
        escalationKind: 'awaiting-approval',
        status: 'open',
        foldCount: 1,
        approvalScope: scope(contentIdentity)
      })
    hold('first-hold', 'revision-1')
    const earlier = await onlyOperation(w, watcherId, 'user-approval')
    const { watcher } = await w.service.detail({
      watcherId,
      connectionId: null,
      pairingRevision: null
    })
    await w.service.command({
      target: watcher.target,
      expectedOwner: watcher.ownerFence,
      command: { kind: 'approve', scope: scope('revision-1') }
    })
    hold('second-hold', 'revision-2')

    const later = await onlyOperation(w, watcherId, 'user-approval')
    expect(later.occurrenceId).not.toBe(earlier.occurrenceId)
    expect(later).toMatchObject({ allowedActions: ['approve'], settled: null })
    expect(later.history.map((event) => event.event)).toEqual(['opened'])
    expect(getLatestApproval(w.ledgerStore.read(watcherId), scope('revision-2'))).toBeNull()
  })

  it('reports wait age, transfers and the final disposition in the tick trace', async () => {
    const w = await world()
    const watcherId = await enroll(w)
    await timeOutOwner(w, watcherId)
    const reports = () => w.ledgerStore.readTickTraces(watcherId).at(-1)?.snapshot

    await tick(w, watcherId, 10)
    expect(reports()).toMatchObject({
      blockedOperations: [
        {
          responder: 'user',
          transfers: 1,
          waitAgeMs: 2 * OWNER_STALL_THRESHOLD_MS + 10,
          disposition: 'waiting'
        }
      ]
    })
    expect(getLatestEscalations(w.ledgerStore.read(watcherId))).not.toEqual([])

    resolveDeviation(w.record, watcherId, currentDeviation(w, watcherId))
    await tick(w, watcherId)
    expect(reports()).toMatchObject({ blockedOperations: [{ disposition: 'resolved' }] })
  })
})
