import { describe, expect, it } from 'vitest'
import {
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_REPLAY_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_RUNTIME_CAPABILITY
} from '../../../src/shared/agent-launch-runtime-capability'
import { LogicalClientCutoverError } from '../transport/stable-logical-rpc-client'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { readNewWorktreeRuntimeCapabilities } from './worktree-create-capability'
import {
  WORKTREE_CREATE_DEDUPE_TTL_CLIENT_CEILING_MS,
  WORKTREE_CREATE_DEDUPE_TTL_LEGACY_HOST_MS
} from './worktree-create-idempotency-policy'

type Status = { capabilities?: string[]; worktreeCreateIdempotency?: unknown }

// Each outcome answers one probe, and the last one repeats.
function read(...outcomes: (Status | 'cutover' | 'error')[]) {
  let call = 0
  const client = rpcTestClient(() => {
    const outcome = outcomes[Math.min(call++, outcomes.length - 1)]!
    if (outcome === 'cutover') {
      throw new LogicalClientCutoverError()
    }
    if (outcome === 'error') {
      throw new Error('offline')
    }
    return rpcOk({ ...outcome, hostPlatform: 'darwin' })
  })
  return readNewWorktreeRuntimeCapabilities(client)
}

const IDEMPOTENT = ['worktree.create-idempotency.v1']
const NOTHING = {
  tasksSupported: false,
  worktreeCreateIdempotency: false,
  agentLaunch: false,
  hostPlatform: 'darwin'
}
const ttl = (dedupeTtlMs: number) => ({ ...NOTHING, worktreeCreateIdempotency: { dedupeTtlMs } })
const advertising = (worktreeCreateIdempotency: unknown) => ({
  capabilities: IDEMPOTENT,
  worktreeCreateIdempotency
})

describe('readNewWorktreeRuntimeCapabilities', () => {
  it('reads task and idempotent-create support from status.get', async () => {
    const status = {
      capabilities: ['mobile.tasks.v1', ...IDEMPOTENT],
      worktreeCreateIdempotency: { dedupeTtlMs: 20_000 }
    }
    await expect(read(status)).resolves.toEqual({ ...ttl(20_000), tasksSupported: true })
  })

  // Advertising the method is not advertising the ledger, so the two are answered separately; the
  // ledger alone cannot turn on a method the host does not have.
  it.each([
    {
      title: 'reads agent.launch support from the same status.get probe',
      capabilities: [AGENT_LAUNCH_RUNTIME_CAPABILITY],
      agentLaunch: { replay: false }
    },
    {
      title: 'reads launch replay support only when the host advertises the ledger',
      capabilities: [
        AGENT_LAUNCH_RUNTIME_CAPABILITY,
        AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY
      ],
      agentLaunch: { replay: true }
    },
    {
      title: 'ignores the replay capability on a host without agent.launch',
      capabilities: [AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY],
      agentLaunch: false
    },
    {
      title: 'does not authorize replay from the optional-identity capability alone',
      capabilities: [AGENT_LAUNCH_RUNTIME_CAPABILITY, AGENT_LAUNCH_REPLAY_RUNTIME_CAPABILITY],
      agentLaunch: { replay: false }
    }
  ])('$title', async ({ capabilities, agentLaunch }) => {
    await expect(read({ capabilities })).resolves.toEqual({ ...NOTHING, agentLaunch })
  })

  it('uses the bounded fallback for an old idempotent host without an advertisement', async () => {
    await expect(read({ capabilities: IDEMPOTENT })).resolves.toEqual(
      ttl(WORKTREE_CREATE_DEDUPE_TTL_CLIENT_CEILING_MS)
    )
  })

  it('fails closed when a valid idempotency container omits dedupeTtlMs', async () => {
    await expect(read(advertising({}))).resolves.toEqual(ttl(0))
  })

  it.each([
    { label: 'null', value: null },
    { label: 'string', value: 'nonsense' },
    { label: 'number', value: 20_000 },
    { label: 'empty array', value: [] }
  ])('fails closed for a malformed idempotency container ($label)', async ({ value }) => {
    await expect(read(advertising(value))).resolves.toEqual(ttl(0))
  })

  it('clamps an over-large host advertisement to the client fallback ceiling', async () => {
    await expect(read(advertising({ dedupeTtlMs: 600_000 }))).resolves.toEqual(
      ttl(WORKTREE_CREATE_DEDUPE_TTL_LEGACY_HOST_MS)
    )
  })

  it.each(['60000', -1, Number.NaN, 60_000.5, {}])(
    'fails closed for malformed host advertisement %j',
    async (dedupeTtlMs) => {
      await expect(read(advertising({ dedupeTtlMs }))).resolves.toEqual(ttl(0))
    }
  )

  it('retries the safe status probe after a connection cutover', async () => {
    await expect(read('cutover', advertising({ dedupeTtlMs: 30_000 }))).resolves.toEqual(
      ttl(30_000)
    )
  })

  it('fails closed when capability detection is unavailable', async () => {
    await expect(read('error')).resolves.toEqual({ ...NOTHING, hostPlatform: null })
  })
})
