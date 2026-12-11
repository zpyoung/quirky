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
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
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

    await actions.observe('loops:stop', { loopId: 'loop-billing', mode: 'now' })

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

  it('treats a not-found read of the target as terminal', async () => {
    const harness = billingTurn()
    const gone = { kind: 'loop' as const, id: 'loop-gone', hostId: AVATAR_LOCAL_HOST_ID }
    harness.stores.targets.touch({ ...gone, repoId: null })

    await expect(
      harness.gate.invoke(SESSION_ID, { verb: 'loops:get', args: { loopId: 'loop-gone' } })
    ).rejects.toMatchObject({ code: 'loop_not_found' })
    const { actions, queued } = yourActions(harness)
    await actions.observe('loops:stop', { loopId: 'loop-gone', mode: 'now' })

    expect(harness.stores.targets.findActive(gone)).toBeNull()
    expect(queued).toEqual([])
  })

  it.each([
    {
      kind: 'loop',
      method: 'loops:edit',
      mutation: { loopId: 'target-1', patch: { name: 'New name' } },
      read: 'loops:get',
      reply: { id: 'target-1', state: 'completed' }
    },
    {
      kind: 'watcher',
      method: 'heimdall:command',
      mutation: { target: { watcherId: 'target-1' }, command: { kind: 'pause' } },
      read: 'heimdall:detail',
      reply: { watcher: { entry: { enrollment: { watcherId: 'target-1', terminalAtMs: 500 } } } }
    },
    {
      kind: 'workstream',
      method: 'workstream.ruleRemove',
      mutation: { id: 'target-1', ruleId: 'rule-1' },
      read: 'workstream.get',
      reply: { workstream: { id: 'target-1', archivedAt: '2026-12-01T12:00:00Z' } }
    }
  ] as const)('ends a $kind row when its owner says it is terminal', async (scenario) => {
    const harness = billingTurn()
    const target = { kind: scenario.kind, id: 'target-1', hostId: REMOTE_HOST, repoId: null }
    harness.stores.targets.touch(target)
    harness.rpc.on(REMOTE_HOST, scenario.read, () => scenario.reply)
    const { actions, queued } = yourActions(harness)

    await actions.observe(scenario.method, scenario.mutation, REMOTE_HOST)

    expect(harness.stores.targets.findActive(target)).toBeNull()
    expect(queued).toEqual([])
    expect(harness.stores.log.list()).toEqual([])
    actions.dispose()
  })
})
