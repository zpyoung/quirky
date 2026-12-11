import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AvatarLogEntry } from '../../shared/avatar/avatar-types'
import {
  BILLING_WORKTREE,
  REMOTE_HOST,
  SESSION_ID,
  createGateHarness,
  userTurn,
  type GateHarness
} from './avatar-gate.test-fixture'
import { AVATAR_LOCAL_HOST_ID, AvatarRpcCallError } from './avatar-rpc-port'
import { watcherGeneration } from './avatar-target-lifecycle'
import { AvatarUserActions } from './avatar-user-actions'

const DAY_MS = 24 * 60 * 60 * 1000
const STARTED_AT = Date.UTC(2026, 11, 1, 9)
const BILLING_LOOP = { kind: 'loop' as const, id: 'loop-billing', hostId: AVATAR_LOCAL_HOST_ID }

function yourActions(harness: GateHarness) {
  const queued: AvatarLogEntry[] = []
  const actions = new AvatarUserActions({
    stores: harness.stores,
    rpc: harness.rpc,
    currentTurnId: () => null,
    steer: async () => false,
    queue: (entry) => queued.push(entry)
  })
  return { actions, queued }
}

function billingTurn() {
  return createGateHarness(
    userTurn('keep the billing loop going', { screenWorktreeId: BILLING_WORKTREE })
  )
}

describe('avatar_targets', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('logs your stop of a loop the avatar steered 3 days ago, and that stop ends the row', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(STARTED_AT)
    const harness = billingTurn()
    await harness.gate.invoke(SESSION_ID, {
      verb: 'loops:steer',
      args: { loopId: 'loop-billing', text: 'keep going' }
    })
    vi.setSystemTime(STARTED_AT + 3 * DAY_MS)
    const { actions, queued } = yourActions(harness)

    const stop = { loopId: BILLING_LOOP.id, mode: 'now' }
    await actions.observe('loops:stop', stop, AVATAR_LOCAL_HOST_ID, {
      id: 'other-loop',
      state: 'stopped'
    })
    expect(harness.stores.targets.findActive(BILLING_LOOP)).not.toBeNull()
    expect(queued).toEqual([])
    await actions.observe('loops:stop', stop, AVATAR_LOCAL_HOST_ID, {
      id: BILLING_LOOP.id,
      state: 'stopped'
    })

    expect(queued).toEqual([
      expect.objectContaining({
        kind: 'user-acted',
        target: expect.objectContaining(BILLING_LOOP),
        body: { method: 'loops:stop' }
      })
    ])
    expect(harness.stores.targets.findActive(BILLING_LOOP)).toBeNull()
    await actions.observe('loops:resume', { loopId: 'loop-billing' })
    expect(queued).toHaveLength(1)
  })

  it('stops matching once the avatar itself stops the loop', async () => {
    const harness = billingTurn()
    await harness.gate.invoke(SESSION_ID, {
      verb: 'loops:steer',
      args: { loopId: 'loop-billing', text: 'keep going' }
    })
    await harness.gate.invoke(SESSION_ID, { verb: 'loops:stop', args: { loopId: 'loop-billing' } })
    const { actions, queued } = yourActions(harness)

    await actions.observe('loops:resume', { loopId: 'loop-billing' })

    expect(harness.stores.targets.findActive(BILLING_LOOP)).toBeNull()
    expect(queued).toEqual([])
  })

  it('does not retire a tracked loop from a not-found read', async () => {
    const harness = billingTurn()
    const gone = { kind: 'loop' as const, id: 'loop-gone', hostId: AVATAR_LOCAL_HOST_ID }
    harness.stores.targets.touch({ ...gone, repoId: null })

    await expect(
      harness.gate.invoke(SESSION_ID, { verb: 'loops:get', args: { loopId: 'loop-gone' } })
    ).rejects.toMatchObject({ code: 'loop_not_found' })
    expect(harness.stores.targets.findActive(gone)).not.toBeNull()
    expect(harness.stores.log.list()).toEqual([])
  })

  it('passes only a successful exact paired read to settlement, even when no user acts', async () => {
    const harness = billingTurn()
    const target = { ...BILLING_LOOP, hostId: REMOTE_HOST, repoId: null }
    const duplicate = { ...target, hostId: AVATAR_LOCAL_HOST_ID }
    harness.stores.targets.touch(target, { generation: target.id, pairingRevision: 1 })
    harness.stores.targets.touch(duplicate)
    const read = () =>
      harness.gate.invoke(SESSION_ID, {
        verb: 'loops:get',
        args: { loopId: target.id },
        host: REMOTE_HOST
      })
    harness.rpc.on(REMOTE_HOST, 'loops:get', () => ({ id: 'other-loop', state: 'completed' }))
    await read()
    expect(harness.stores.targets.findActive(target)).not.toBeNull()
    harness.rpc.on(REMOTE_HOST, 'loops:get', () => ({ id: target.id, state: 'completed' }))
    await read()

    expect(harness.stores.targets.findActive(target)).toBeNull()
    expect(harness.stores.targets.findActive(duplicate)).not.toBeNull()
    expect(harness.stores.log.list()).toEqual([])
    expect(harness.rpc.mutations()).toEqual([])
  })

  it('rejects watcher fixtures from an unverifiable owner or a different enrollment generation', async () => {
    const harness = billingTurn()
    const target = { kind: 'watcher' as const, id: 'watcher-1', hostId: REMOTE_HOST, repoId: null }
    const locator = { watcherId: target.id, connectionId: null, pairingRevision: null }
    const enrollment = {
      watcherId: target.id,
      createdAtMs: 200,
      executionHostId: 'local',
      schedulerOwner: 'remote_host_service' as const,
      terminalAtMs: 510
    }
    harness.stores.targets.touch(target, {
      generation: watcherGeneration(enrollment),
      pairingRevision: 1
    })
    const { actions, queued } = yourActions(harness)
    const observe = (overrides: object, createdAtMs = enrollment.createdAtMs) =>
      actions.observe(
        'heimdall:detail',
        locator,
        REMOTE_HOST,
        {
          watcher: {
            target: locator,
            contact: 'live',
            readOnlyReason: null,
            entry: { enrollment: { ...enrollment, createdAtMs } },
            ...overrides
          }
        },
        1
      )
    await observe({ contact: 'unverifiable' })
    await observe({ readOnlyReason: 'owned by another runtime' })
    await observe({}, 201)
    expect(harness.stores.targets.findActive(target)).not.toBeNull()
    await observe({})
    expect(harness.stores.targets.findActive(target)).toBeNull()
    expect(queued).toEqual([])
    expect(harness.stores.log.list()).toEqual([])
    actions.dispose()
  })

  it('keeps an active workstream on its own Run after wrong-Run and foreign-owner archive reads', async () => {
    const harness = billingTurn()
    const target = { kind: 'workstream' as const, id: 'ws-1', hostId: REMOTE_HOST, repoId: null }
    harness.stores.targets.touch(target, { generation: 'run-current', pairingRevision: 1 })
    const { actions, queued } = yourActions(harness)
    const archived = {
      id: target.id,
      runId: 'run-current',
      ownerHostId: 'local',
      archivedAt: '2026-12-01T12:00:00Z'
    }
    const read = (workstream: object) =>
      actions.observe('workstream.get', { id: target.id }, REMOTE_HOST, { workstream }, 1)
    await read({ ...archived, runId: 'run-retired' })
    await read({ ...archived, ownerHostId: 'runtime:transitive' })
    expect(harness.stores.targets.findActive(target)).not.toBeNull()

    await actions.observe(
      'workstream.updateSettings',
      { id: target.id },
      REMOTE_HOST,
      {
        workstream: { ...archived, archivedAt: null }
      },
      1
    )
    expect(harness.stores.targets.findActive(target)).not.toBeNull()
    expect(queued).toEqual([expect.objectContaining({ kind: 'user-acted', target })])
    await read(archived)
    expect(harness.stores.targets.findActive(target)).toBeNull()
    expect(queued).toHaveLength(1)
    actions.dispose()
  })

  it('keeps tracking when an authenticated owner read fails, or an old read returns after re-pairing', async () => {
    const harness = billingTurn()
    const target = { ...BILLING_LOOP, hostId: REMOTE_HOST, repoId: null }
    harness.stores.targets.touch(target, { generation: target.id, pairingRevision: 1 })
    const { actions, queued } = yourActions(harness)
    const edit = () =>
      actions.observe('loops:edit', { loopId: target.id }, REMOTE_HOST, undefined, 1)
    harness.rpc.on(REMOTE_HOST, 'loops:get', () => {
      throw new AvatarRpcCallError('loop_not_found', 'transport contact lost', {
        unreachable: true
      })
    })
    await edit()
    expect(harness.stores.targets.findActive(target)).not.toBeNull()
    expect(queued).toEqual([expect.objectContaining({ kind: 'user-acted', target })])

    const { promise, resolve } = Promise.withResolvers<unknown>()
    harness.rpc.on(REMOTE_HOST, 'loops:get', () => promise)
    const pending = edit()
    vi.spyOn(harness.rpc, 'pairedWorkspaceHost').mockReturnValue({ revision: 2, replaced: true })
    resolve({ id: target.id, state: 'completed' })
    await pending
    await actions.observe(
      'loops:get',
      { loopId: target.id },
      REMOTE_HOST,
      {
        id: target.id,
        state: 'completed'
      },
      2
    )
    expect(harness.stores.targets.findActive(target)).not.toBeNull()
    expect(queued).toHaveLength(1)
    actions.dispose()
  })

  it('does not record or retire a watcher when the owner refuses the delete', async () => {
    const harness = billingTurn()
    const target = {
      kind: 'watcher' as const,
      id: 'watcher-1',
      hostId: AVATAR_LOCAL_HOST_ID,
      repoId: null
    }
    harness.stores.targets.touch(target, { generation: 'watcher-generation' })
    const { actions, queued } = yourActions(harness)
    await actions.observe(
      'heimdall:command',
      {
        target: { watcherId: target.id, connectionId: null, pairingRevision: null },
        command: { kind: 'delete' }
      },
      AVATAR_LOCAL_HOST_ID,
      { status: 'refused', reason: 'stale-revision', detail: 'changed' }
    )
    expect(harness.stores.targets.findActive(target)).not.toBeNull()
    expect(queued).toEqual([])
    expect(harness.stores.log.list()).toEqual([])
    actions.dispose()
  })
})
