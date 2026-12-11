import { expect, test } from '@stablyai/playwright-test'
import {
  BILLING_WORKTREE,
  REMOTE_HOST,
  SESSION_ID,
  createGateHarness,
  inboxTurn,
  type GateHarness
} from '../../src/main/avatar/avatar-gate.test-fixture'
import { AVATAR_LOCAL_HOST_ID, AvatarRpcCallError } from '../../src/main/avatar/avatar-rpc-port'
import type { Member, Workstream } from '../../src/shared/fork-workstreams/workstream-types'
import { folderWorkspaceKey, worktreeWorkspaceKey } from '../../src/shared/workspace-scope'

const LOCAL = AVATAR_LOCAL_HOST_ID
const OTHER_HOST = 'runtime:env-other'
const WORKSTREAM = 'ws-inert-billing'
const WORKSPACE = worktreeWorkspaceKey(BILLING_WORKTREE)
const LOOP = 'loop-billing'
const STOP = 'loops:stop'
const MERGE = 'hostedReview.merge'

type Registration = Pick<Workstream, 'id' | 'ownerHostId' | 'archivedAt'> & {
  members: Pick<Member, 'hostId' | 'workspaceKey'>[]
}

function registration(hostId: string, workspaceKey = WORKSPACE): Registration {
  return {
    id: WORKSTREAM,
    ownerHostId: LOCAL,
    archivedAt: null,
    members: [{ hostId, workspaceKey }]
  }
}

function catalog(harness: GateHarness, onHost: string, record: Registration): void {
  harness.rpc.on(onHost, 'workstream.list', () => ({ workstreams: [{ id: record.id }] }))
  harness.rpc.on(onHost, 'workstream.get', (params) => {
    if (
      typeof params !== 'object' ||
      params === null ||
      !('id' in params) ||
      params.id !== record.id
    ) {
      throw new AvatarRpcCallError('not_found', 'The fixture owner has no such registration')
    }
    return { workstream: record }
  })
}

function rule(harness: GateHarness, verb = STOP, effect: 'refuse' | 'allow' = 'refuse') {
  return harness.stores.rules.add(
    {
      text: 'Private inert owner rule',
      kind: 'action',
      action: { verb, effect },
      scope: { kind: 'workstream', id: WORKSTREAM }
    },
    'user'
  )
}

function stop(harness: GateHarness, host = REMOTE_HOST) {
  return harness.gate.invoke(SESSION_ID, { verb: STOP, args: { loopId: LOOP }, host })
}

function expectNoMutation(harness: GateHarness): void {
  expect(harness.floor.holds).toEqual([])
  expect(harness.rpc.mutations()).toEqual([])
}

const scenario = test.extend<{ harness: GateHarness }>({
  harness: async ({}, use) => {
    const harness = createGateHarness(
      inboxTurn([`loop:${REMOTE_HOST}:${LOOP}`, `loop:${LOCAL}:${LOOP}`])
    )
    try {
      await use(harness)
    } finally {
      harness.close()
    }
  }
})

scenario(
  'an exact active paired member gets the Avatar owner’s refusal before dispatch',
  async ({ harness }) => {
    catalog(harness, LOCAL, registration(REMOTE_HOST))
    const refusal = rule(harness)

    await expect(stop(harness)).rejects.toMatchObject({
      code: 'avatar_rule_refused',
      detail: { ruleId: refusal.id }
    })
    expectNoMutation(harness)
    expect(harness.stores.log.list()).toEqual([expect.objectContaining({ kind: 'refused' })])
  }
)

scenario(
  'a mutation aimed directly at the paired worktree gets the same refusal',
  async ({ harness }) => {
    catalog(harness, LOCAL, registration(REMOTE_HOST))
    const refusal = rule(harness, 'worktree.rm')
    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'worktree.rm',
        args: { worktree: BILLING_WORKTREE },
        host: REMOTE_HOST
      })
    ).rejects.toMatchObject({ code: 'avatar_rule_refused', detail: { ruleId: refusal.id } })
    expectNoMutation(harness)
  }
)

scenario('a paired folder has its own registration key', async ({ harness }) => {
  const folder = folderWorkspaceKey(BILLING_WORKTREE)
  catalog(harness, LOCAL, registration(REMOTE_HOST, folder))
  harness.rpc.on(REMOTE_HOST, 'loops:get', () => ({ id: LOOP, worktreeId: folder }))
  harness.rpc.on(REMOTE_HOST, 'worktree.show', () => ({
    worktree: { id: folder, repoId: 'folder-workspace:fixture' }
  }))
  const refusal = rule(harness)

  await expect(stop(harness)).rejects.toMatchObject({
    code: 'avatar_rule_refused',
    detail: { ruleId: refusal.id }
  })
  expectNoMutation(harness)
})

for (const [name, host, record] of [
  ['a local worktree with the same ID', LOCAL, registration(LOCAL)],
  ['another paired host’s worktree with the same ID', LOCAL, registration(OTHER_HOST)],
  [
    'a folder key with the same bare ID',
    LOCAL,
    registration(REMOTE_HOST, folderWorkspaceKey(BILLING_WORKTREE))
  ],
  ['an archived registration', LOCAL, { ...registration(REMOTE_HOST), archivedAt: '2026-01-01' }],
  ['the paired owner’s same-ID workstream', REMOTE_HOST, registration(LOCAL)],
  [
    'a registration naming a foreign owner',
    LOCAL,
    { ...registration(REMOTE_HOST), ownerHostId: OTHER_HOST }
  ]
] as const) {
  scenario(`does not apply the local refusal from ${name}`, async ({ harness }) => {
    catalog(harness, host, record)
    rule(harness)
    await stop(harness)
    expect(harness.floor.holds).toEqual([])
    expect(harness.rpc.mutations()).toEqual([
      { hostId: REMOTE_HOST, method: STOP, params: { loopId: LOOP, mode: 'after-iteration' } }
    ])
  })
}

scenario('a normal local membership still refuses on its own host', async ({ harness }) => {
  catalog(harness, LOCAL, registration(LOCAL))
  const refusal = rule(harness)
  await expect(stop(harness, LOCAL)).rejects.toMatchObject({
    code: 'avatar_rule_refused',
    detail: { ruleId: refusal.id }
  })
  expectNoMutation(harness)
})

scenario(
  'an exact paired registration does not let a local scoped allow authorize a merge',
  async ({ harness }) => {
    catalog(harness, LOCAL, registration(REMOTE_HOST))
    rule(harness, MERGE, 'allow')
    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: MERGE,
        args: { worktree: BILLING_WORKTREE },
        host: REMOTE_HOST
      })
    ).rejects.toMatchObject({ code: 'avatar_merge_not_allowed' })
    expectNoMutation(harness)
  }
)

scenario('a registration cannot make an unpaired host callable', async ({ harness }) => {
  catalog(harness, LOCAL, registration(OTHER_HOST))
  rule(harness)
  await expect(stop(harness, OTHER_HOST)).rejects.toMatchObject({ code: 'host_not_paired' })
  expectNoMutation(harness)
})

for (const [name, arrange] of Object.entries({
  'disconnected pairing': (h: GateHarness) => {
    h.rpc.pairedWorkspaceHost = () => null
  },
  'unreachable paired owner': (h: GateHarness) =>
    h.rpc.on(REMOTE_HOST, 'loops:get', () => {
      throw new AvatarRpcCallError('host_unreachable', 'Inert offline owner', { unreachable: true })
    }),
  'unavailable Avatar owner catalog': (h: GateHarness) =>
    h.rpc.on(LOCAL, 'workstream.list', () => {
      throw new AvatarRpcCallError('unavailable', 'Inert offline registry')
    }),
  'same environment after re-pairing': (h: GateHarness) => {
    h.rpc.pairedWorkspaceHost = () => ({ revision: 2, replaced: true })
  },
  'pairing changed while reading': (h: GateHarness) =>
    h.rpc.on(LOCAL, 'workstream.get', () => {
      h.rpc.pairedWorkspaceHost = () => ({ revision: 2, replaced: true })
      return { workstream: registration(REMOTE_HOST) }
    }),
  'competing owner registrations': (h: GateHarness) => catalog(h, REMOTE_HOST, registration(LOCAL))
})) {
  scenario(`does not dispatch with ${name}`, async ({ harness }) => {
    catalog(harness, LOCAL, registration(REMOTE_HOST))
    arrange(harness)
    rule(harness)
    await expect(stop(harness)).rejects.toMatchObject({ code: 'avatar_target_unresolved' })
    expectNoMutation(harness)
  })
}

scenario('a held mutation cannot run on a replacement pairing', async ({ harness }) => {
  harness.destructive.add(STOP)
  harness.floor.whileHeld = () => {
    harness.rpc.pairedWorkspaceHost = () => ({ revision: 2, replaced: true })
  }
  await expect(stop(harness)).rejects.toMatchObject({
    code: 'avatar_state_changed',
    detail: { changed: ['workspace host pairing'] }
  })
  expect(harness.floor.holds).toHaveLength(1)
  expect(harness.rpc.mutations()).toEqual([])
})
