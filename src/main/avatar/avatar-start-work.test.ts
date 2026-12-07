import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { bindAvatarStores } from '../runtime/rpc/methods/avatar'
import { avatarHoldFor, createAvatarAuthority } from './avatar-authority'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { NOW, setup } from './avatar-runtime.test-fixture'
import { setAvatarSessionIdProvider } from './avatar-session-identity'
import {
  BILLING_WORKTREE,
  SESSION_ID,
  createGateHarness,
  userTurn
} from './avatar-gate.test-fixture'

// the production dispatcher, admission and avatar handlers, so avatar.log reads the real store
vi.mock('../runtime/rpc/methods', async () => ({
  ALL_RPC_METHODS: (await import('../runtime/rpc/methods/avatar')).AVATAR_METHODS
}))

describe('SC-1: a one-file request starts one agent', () => {
  it('creates one worktree with the agent, asks nothing, and logs the action', async () => {
    const harness = createGateHarness(
      userTurn('fix the typo in README.md', { screenWorktreeId: BILLING_WORKTREE })
    )
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.create', () => ({
      worktree: { id: 'repo-billing::/work/fix-readme-typo' }
    }))

    await harness.gate.invoke(SESSION_ID, {
      verb: 'worktree.create',
      args: { repo: 'billing-api', agent: 'claude', prompt: 'fix the typo in README.md' }
    })

    expect(harness.rpc.mutations()).toEqual([
      {
        hostId: AVATAR_LOCAL_HOST_ID,
        method: 'worktree.create',
        params: expect.objectContaining({
          repo: 'billing-api',
          startupAgent: 'claude',
          startupPrompt: 'fix the typo in README.md'
        })
      }
    ])
    expect(harness.floor.holds).toEqual([])
    const [entry] = harness.stores.log.list()
    expect(entry?.kind).toBe('action')
    expect(entry?.body).toMatchObject({ verb: 'worktree.create', method: 'worktree.create' })
    expect(
      harness.stores.targets.findActive({
        kind: 'worktree',
        id: 'repo-billing::/work/fix-readme-typo',
        hostId: AVATAR_LOCAL_HOST_ID
      })
    ).not.toBeNull()
  })
})

describe('SC-14: what happened overnight', () => {
  afterEach(() => {
    setAvatarSessionIdProvider(null)
  })

  it('answers from the log after a restart: the fresh seed carries the recap, and avatar.log returns the night', async () => {
    const rig = setup()
    const evening = NOW - 10 * 60 * 60 * 1000
    rig.stores.log.append({
      kind: 'action',
      target: { kind: 'workstream', id: 'acme-412', hostId: AVATAR_LOCAL_HOST_ID, repoId: null },
      body: { verb: 'workstream.directive', note: 'ACME-412 opened draft PRs #52 and #53' }
    })
    rig.stores.log.append({
      kind: 'delivered-direct',
      target: { kind: 'loop', id: 'loop-docs', hostId: AVATAR_LOCAL_HOST_ID, repoId: null },
      body: { note: 'docs loop finished' }
    })

    // Quirky restarted at 06:00: the avatar comes up in a new session, seeded from Quirky's state
    await rig.runtime.start()
    const [launch] = rig.launcher.launch.mock.calls
    expect(launch?.[0].prompt).toContain('ACME-412 opened draft PRs #52 and #53')
    expect(launch?.[0].prompt).toContain('docs loop finished')

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: avatar.log and admission read only getRuntimeId; the other services are never reached.
    const runtime = { getRuntimeId: () => 'runtime-test' } as QuirkyRuntimeService
    bindAvatarStores(runtime, rig.stores)
    const { gate } = createAvatarAuthority({
      runtime,
      stores: rig.stores,
      userDataPath: '/nonexistent/avatar-sc14-test',
      session: rig.runtime,
      hold: avatarHoldFor(runtime).port
    })
    setAvatarSessionIdProvider(() => rig.runtime.currentSessionId())
    const sessionId = rig.runtime.currentSessionId()!
    const { result } = await gate.invoke(sessionId, {
      verb: 'avatar.log',
      args: { since: evening }
    })
    const { entries } = z
      .object({
        entries: z.array(z.object({ body: z.looseObject({ note: z.string().optional() }) }))
      })
      .parse(result)
    const notes = entries.map((entry) => entry.body.note)
    expect(notes).toEqual(
      expect.arrayContaining(['ACME-412 opened draft PRs #52 and #53', 'docs loop finished'])
    )
  })
})
