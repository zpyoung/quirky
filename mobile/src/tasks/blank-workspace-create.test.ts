import { describe, expect, it } from 'vitest'
import type { RpcResponse } from '../transport/types'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { createBlankWorkspace } from './blank-workspace-create'
import { PI_BOLT_AGENT_ID } from '../../../src/shared/plugins/pi-bolt-agent-id'
import { WORKTREE_CREATE_DEDUPE_TTL_LEGACY_HOST_MS } from './worktree-create-idempotency-policy'

const IDEMPOTENT_CREATE_SUPPORT = {
  dedupeTtlMs: WORKTREE_CREATE_DEDUPE_TTL_LEGACY_HOST_MS
}

const COLLISION = rpcFail(
  'Branch "octopus" already exists locally. Pick a different branch name.',
  'x'
)
const created = (id: string): RpcResponse => rpcOk({ worktree: { id } })
const launched = (worktreeId: string): RpcResponse =>
  rpcOk({ worktreeId, outcome: { kind: 'structured' } })
const withAgent = {
  repoId: 'repo-2',
  baseName: 'manatee',
  createdWithAgentId: 'claude' as const
}

// Each reply answers one send; a send past the list rejects. Defaults to an old host.
async function createBlank(
  replies: RpcResponse[],
  overrides: Partial<Parameters<typeof createBlankWorkspace>[0]> = {}
) {
  const client = rpcTestClient(replies)
  const result = createBlankWorkspace({
    client,
    repoId: 'repo-1',
    baseName: 'octopus',
    createdWithAgentId: undefined,
    comment: undefined,
    setupDecision: 'inherit',
    nameWasGenerated: false,
    worktreeCreateIdempotency: IDEMPOTENT_CREATE_SUPPORT,
    agentLaunchSupported: false,
    ...overrides
  })
  await result.catch(() => {})
  const { calls } = client.sendRequest.mock
  return {
    result,
    methods: calls.map(([method]) => method),
    params: calls.map(([, params]) => params)
  }
}

describe('createBlankWorkspace', () => {
  it('never starts a terminal when a Pi-Bolt create is unsupported or refused', async () => {
    const old = await createBlank([], { piBolt: true, agentLaunchSupported: { replay: false } })
    expect(old.methods).toEqual([])
    await expect(old.result).resolves.toHaveProperty('error')
    const refused = await createBlank([rpcFail('unsupported', 'method_not_found')], {
      piBolt: true,
      agentLaunchSupported: { replay: false, surface: true }
    })
    expect(refused.methods).toEqual(['agent.launch'])
    expect(refused.params[0]).toMatchObject({ agent: PI_BOLT_AGENT_ID, surface: 'chat' })
    await expect(refused.result).resolves.toHaveProperty('error')
  })

  it('pins a manually entered blank-workspace name and sends no agent-launch fields', async () => {
    const { result, methods, params } = await createBlank([created('wt-1')])

    await expect(result).resolves.toEqual({ worktreeId: 'wt-1', name: 'octopus' })
    expect(methods).toEqual(['worktree.create'])
    expect(params[0]).toStrictEqual({
      repo: 'id:repo-1',
      setupDecision: 'inherit',
      name: 'octopus',
      displayName: 'octopus',
      displayNameKind: 'user',
      clientMutationId: expect.any(String)
    })
  })

  // The host retires generated names permanently; a name the user chose must stay reusable.
  it('marks the name as generated only when the user typed nothing', async () => {
    const { params } = await createBlank([created('wt-3')], { nameWasGenerated: true })

    expect(params[0]).toMatchObject({ nameWasGenerated: true })
  })

  // A bare startupCommand would skip the host's default `--dangerously-skip-permissions`.
  it('sends startupAgent (not a pre-built command) so the host resolves launch args', async () => {
    const { params } = await createBlank([created('wt-2')], {
      ...withAgent,
      comment: 'spike',
      setupDecision: 'run'
    })

    expect(params[0]).toMatchObject({
      repo: 'id:repo-2',
      name: 'manatee',
      startupAgent: 'claude',
      setupDecision: 'run',
      createdWithAgent: 'claude',
      comment: 'spike'
    })
    expect(params[0]).not.toHaveProperty('startupCommand')
  })

  // `worktree.create` + `startupAgent` would make the startup terminal the agent, so the user's
  // structured-chat default could never apply.
  it('routes a picked agent through agent.launch on a host that advertises it', async () => {
    const { result, methods, params } = await createBlank([launched('wt-9')], {
      ...withAgent,
      comment: 'spike',
      setupDecision: 'run',
      agentLaunchSupported: { replay: false }
    })

    await expect(result).resolves.toEqual({ worktreeId: 'wt-9', name: 'manatee' })
    expect(methods).toEqual(['agent.launch'])
    expect(params[0]).toMatchObject({
      agent: 'claude',
      target: {
        kind: 'create-worktree',
        create: {
          repo: 'id:repo-2',
          name: 'manatee',
          setupDecision: 'run',
          displayName: 'manatee',
          displayNameKind: 'user',
          comment: 'spike',
          clientMutationId: expect.any(String)
        }
      }
    })
    expect(params[0]).not.toHaveProperty(['target', 'create', 'startupAgent'])
  })

  it('keeps the agent-first create on a host that does not advertise agent.launch', async () => {
    const { result, methods, params } = await createBlank([created('wt-10')], withAgent)

    await expect(result).resolves.toEqual({ worktreeId: 'wt-10', name: 'manatee' })
    expect(methods).toEqual(['worktree.create'])
    expect(params[0]).toMatchObject({ startupAgent: 'claude', createdWithAgent: 'claude' })
  })

  it('never launches for a blank choice, however capable the host is', async () => {
    const { methods, params } = await createBlank([created('wt-11')], {
      agentLaunchSupported: { replay: false }
    })

    expect(methods).toEqual(['worktree.create'])
    expect(params[0]).not.toHaveProperty('startupAgent')
    expect(params[0]).not.toHaveProperty('createdWithAgent')
    expect(params[0]).not.toHaveProperty('comment')
  })

  it('keeps the name-collision retry when the create goes through agent.launch', async () => {
    const { result, methods, params } = await createBlank([COLLISION, launched('wt-12')], {
      createdWithAgentId: 'codex',
      agentLaunchSupported: { replay: false }
    })

    await expect(result).resolves.toEqual({ worktreeId: 'wt-12', name: 'octopus-2' })
    expect(methods).toEqual(['agent.launch', 'agent.launch'])
    expect(params[1]).toMatchObject({ target: { create: { name: 'octopus-2' } } })
  })

  // The status.get probe can win the race against this client's own capability advertisement.
  it('downgrades to worktree.create when the host refuses the method itself', async () => {
    const refusal = rpcFail("Method 'agent.launch' is not available to mobile clients", 'forbidden')
    const { result, methods, params } = await createBlank([refusal, created('wt-13')], {
      createdWithAgentId: 'codex',
      agentLaunchSupported: { replay: false }
    })

    await expect(result).resolves.toEqual({ worktreeId: 'wt-13', name: 'octopus' })
    expect(methods).toEqual(['agent.launch', 'worktree.create'])
    expect(params[1]).toMatchObject({ startupAgent: 'codex' })
  })

  it.each([
    ['retries with a numeric suffix on a branch-collision error', COLLISION],
    [
      'retries on the bare older-runtime collision message',
      rpcFail('Branch "octopus" already exists.', 'x')
    ]
  ])('%s', async (_name, collision) => {
    const { result, methods, params } = await createBlank([collision, created('wt-3')])

    await expect(result).resolves.toEqual({ worktreeId: 'wt-3', name: 'octopus-2' })
    expect(methods).toHaveLength(2)
    expect(params[1]).toMatchObject({ name: 'octopus-2' })
  })

  it('surfaces a non-collision error without retrying', async () => {
    const { result, methods } = await createBlank(
      [rpcFail('SSH connection is not available', 'x')],
      { setupDecision: 'skip' }
    )

    await expect(result).resolves.toEqual({ error: 'SSH connection is not available' })
    expect(methods).toHaveLength(1)
  })

  // The create screen reads `worktree.id` into the session route, so the checked reader requires
  // it and names the unreadable reply.
  it('names an accepted worktree.create reply that carries no workspace id', async () => {
    const { result, methods } = await createBlank([rpcOk({ worktree: {} })])

    await expect(result).rejects.toThrow('worktree.create')
    expect(methods).toHaveLength(1)
  })

  it('fails without retrying when an accepted agent.launch reply names no workspace', async () => {
    const { result, methods } = await createBlank(
      [rpcOk({ outcome: { kind: 'structured', sessionId: 's-1' } })],
      { createdWithAgentId: 'codex', agentLaunchSupported: { replay: false } }
    )

    await expect(result).resolves.toEqual({ error: 'Failed to create workspace' })
    expect(methods).toHaveLength(1)
  })
})
