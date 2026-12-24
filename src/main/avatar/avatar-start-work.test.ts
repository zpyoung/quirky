import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { bindAvatarStores } from '../runtime/rpc/methods/avatar'
import { avatarHoldFor, createAvatarAuthority } from './avatar-authority'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { NOW, setup } from './avatar-runtime.test-fixture'
import { setAvatarSessionIdProvider } from './avatar-session-identity'
import { TEST_PI_AGENT } from '../runtime/structured-agent-roster.test-support'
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

describe('a plugin agent on new work', () => {
  // the person's own request from the avatar chat
  const REQUEST =
    "ShopScout, two more from that list: at most two calls at once to a source, and turning sources on and off on the Sources page. File both issues and start both now, Pi-Bolt on the first and Codex on the second. Each reviews the other's once, then merge when green."
  // the gate fixture knows only billing-api, so it stands in for ShopScout
  const WORKTREE = 'repo-billing::/work/source-call-limit'

  it('creates the worktree with Pi-Bolt as its chat, with no idle terminal agent', async () => {
    const harness = createGateHarness(
      userTurn(REQUEST, { screenWorktreeId: BILLING_WORKTREE })
    )
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'agent.launch', () => ({
      outcome: { kind: 'structured', sessionId: 'pi-session', handle: 'chat-handle' },
      worktreeId: WORKTREE,
      receipt: { mode: 'structured', preferred: 'structured', reason: 'requested', detail: 'Chat' },
      prompt: { outcome: 'journaled', messageId: 'launch-send', delivery: 'submit' }
    }))

    await harness.gate.invoke(SESSION_ID, {
      verb: 'worktree.create',
      args: {
        repo: 'billing-api',
        agent: TEST_PI_AGENT,
        name: 'source-call-limit',
        prompt: 'Allow at most two calls at once to a source.'
      }
    })

    expect(harness.rpc.mutations()).toEqual([
      {
        hostId: AVATAR_LOCAL_HOST_ID,
        method: 'agent.launch',
        params: expect.objectContaining({
          agent: TEST_PI_AGENT,
          surface: 'chat',
          target: {
            kind: 'create-worktree',
            create: expect.objectContaining({
              repo: 'billing-api',
              name: 'source-call-limit'
            })
          },
          prompt: expect.objectContaining({
            text: expect.stringContaining('Allow at most two calls at once to a source.'),
            delivery: 'submit'
          })
        })
      }
    ])
    const [sent] = harness.rpc.mutations()
    expect(sent?.params).not.toHaveProperty('startupAgent')
    expect(harness.floor.holds).toEqual([])
    const [entry] = harness.stores.log.list()
    expect(entry?.body).toMatchObject({ verb: 'worktree.create', method: 'agent.launch' })
    expect(
      harness.stores.targets.findActive({
        kind: 'worktree',
        id: WORKTREE,
        hostId: AVATAR_LOCAL_HOST_ID
      })
    ).not.toBeNull()
  })

  it('still starts Codex in the new worktree\'s terminal', async () => {
    const harness = createGateHarness(
      userTurn(REQUEST, { screenWorktreeId: BILLING_WORKTREE })
    )
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.create', () => ({
      worktree: { id: 'repo-billing::/work/source-toggles' }
    }))

    await harness.gate.invoke(SESSION_ID, {
      verb: 'worktree.create',
      args: { repo: 'billing-api', agent: 'codex', prompt: 'Turn sources on and off.' }
    })

    expect(harness.rpc.mutations().map((call) => call.method)).toEqual(['worktree.create'])
    expect(harness.rpc.mutations()[0]?.params).toMatchObject({ startupAgent: 'codex' })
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
      body: { verb: 'avatar_directive', note: 'ACME-412 opened draft PRs #52 and #53' }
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
