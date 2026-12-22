import { describe, expect, it } from 'vitest'
import { parseAgentSessionOperationTimestamp } from '../../../src/shared/agent-session-host-authority'
import { markRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import { LogicalClientCutoverError } from '../transport/stable-logical-rpc-client'
import { rpcFail, rpcOk } from '../test-support/rpc-test-client'
import { WORKTREE_CREATE_DEDUPE_TTL_LEGACY_HOST_MS } from './worktree-create-idempotency-policy'
import { createWorktreeWithNameRetry, type WorktreeCreateResult } from './worktree-create-retry'

type Attempt = { method: string; params: Record<string, unknown> }

const IDEMPOTENT_CREATE_SUPPORT = { dedupeTtlMs: WORKTREE_CREATE_DEDUPE_TTL_LEGACY_HOST_MS }

// Lets a parked replay reach its state wait before the test resumes the transport.
async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

type Outcome =
  | { launched: string }
  | { created: string }
  | { errorCode: string; errorMessage?: string }
  | { throws: unknown; dropsConnection?: boolean }

// Each outcome answers one send and the last one repeats; every send is recorded.
function scriptedLaunchClient(outcomes: Outcome[]) {
  let state: ConnectionState = 'connected'
  const listeners = new Set<(next: ConnectionState) => void>()
  const setState = (next: ConnectionState): void => {
    state = next
    for (const listener of listeners) {
      listener(next)
    }
  }
  const attempts: Attempt[] = []
  const client = {
    getState: () => state,
    getLastInboundAt: () => null,
    onStateChange: (listener: (next: ConnectionState) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    sendRequest: async (method: string, params: Record<string, unknown>) => {
      const outcome = outcomes[Math.min(attempts.length, outcomes.length - 1)]!
      attempts.push({ method, params })
      if ('throws' in outcome) {
        if (outcome.dropsConnection) {
          setState('reconnecting')
        }
        throw outcome.throws
      }
      if ('errorCode' in outcome) {
        return rpcFail(outcome.errorMessage ?? outcome.errorCode, outcome.errorCode)
      }
      // A launch answers with a bare `worktreeId`; `worktree.create` wraps one in `worktree`.
      if ('created' in outcome) {
        return rpcOk({ worktree: { id: outcome.created } })
      }
      return rpcOk({
        worktreeId: outcome.launched,
        outcome: { kind: 'terminal', handle: 'term_x' },
        receipt: {
          mode: 'terminal',
          preferred: 'terminal',
          reason: 'user_default',
          detail: 'Terminal selected'
        }
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the retry loop reads only these members of RpcClient.
  } as unknown as RpcClient
  return { client, attempts, reconnect: () => setState('connected') }
}

// operationId names the full launch; the host owns suffix selection and bypasses the legacy cache.
describe('agent.launch operation id', () => {
  const launchOperationIds = (attempts: Attempt[]): unknown[] =>
    attempts.map((attempt) => attempt.params.operationId)
  const launchCandidateNames = (attempts: Attempt[]): unknown[] =>
    attempts.map((attempt) => {
      const target = attempt.params.target
      if (!target || typeof target !== 'object' || !('create' in target)) {
        return undefined
      }
      const create = target.create
      return create && typeof create === 'object' && 'name' in create ? create.name : undefined
    })

  function launchRetry(args: {
    client: RpcClient
    replay?: boolean
    supported?: boolean
    worktreeCreateIdempotency?: false
    mintLaunchOperationId?: () => string
  }): Promise<WorktreeCreateResult> {
    let minted = 0
    return createWorktreeWithNameRetry({
      client: args.client,
      baseName: 'otter',
      buildParams: (name) => ({ repo: 'id:r', name }),
      worktreeCreateIdempotency: args.worktreeCreateIdempotency ?? IDEMPOTENT_CREATE_SUPPORT,
      mintMutationId: () => 'key-launch',
      agentLaunch: {
        agent: 'claude',
        supported: args.supported === false ? false : { replay: args.replay !== false }
      },
      mintLaunchOperationId: args.mintLaunchOperationId ?? (() => `op-${(minted += 1)}`)
    })
  }

  it('names the launch and reuses that name on an ambiguous replay of the same candidate', async () => {
    const { client, attempts, reconnect } = scriptedLaunchClient([
      {
        throws: markRpcDeliveryUnknown(new Error('Connection interrupted')),
        dropsConnection: true
      },
      { launched: 'wt-launch' }
    ])
    const pending = launchRetry({ client })
    await flush()
    reconnect()

    await expect(pending).resolves.toEqual({ worktreeId: 'wt-launch', name: 'otter' })
    expect(attempts.map((attempt) => attempt.method)).toEqual([
      'agent.launchReplay',
      'agent.launchReplay'
    ])
    // The whole point: the replay is the SAME operation, so the host returns the recorded
    // answer instead of launching a second agent in a second workspace.
    expect(launchOperationIds(attempts)).toEqual(['op-1', 'op-1'])
  })

  it('reuses the launch name across a connection-migration cutover too', async () => {
    const { client, attempts } = scriptedLaunchClient([
      { throws: new LogicalClientCutoverError() },
      { launched: 'wt-mig' }
    ])
    await expect(launchRetry({ client })).resolves.toEqual({
      worktreeId: 'wt-mig',
      name: 'otter'
    })
    expect(launchOperationIds(attempts)).toEqual(['op-1', 'op-1'])
  })

  it('uses launch replay support independently of worktree.create idempotency', async () => {
    const { client, attempts } = scriptedLaunchClient([
      { throws: new LogicalClientCutoverError() },
      { launched: 'wt-replay' }
    ])

    await expect(launchRetry({ client, worktreeCreateIdempotency: false })).resolves.toEqual({
      worktreeId: 'wt-replay',
      name: 'otter'
    })
    expect(launchOperationIds(attempts)).toEqual(['op-1', 'op-1'])
  })

  it('bounds named timeout retries without minting another operation', async () => {
    const error = markRpcDeliveryUnknown(new Error('Request timed out'))
    const { client, attempts } = scriptedLaunchClient([{ throws: error }])

    await expect(launchRetry({ client })).rejects.toBe(error)
    expect(attempts).toHaveLength(3)
    expect(launchOperationIds(attempts)).toEqual(['op-1', 'op-1', 'op-1'])
  })

  it('does not restart the host name search with another operation after a collision', async () => {
    const { client, attempts } = scriptedLaunchClient([
      { errorCode: 'worktree_create_collision', errorMessage: 'already exists locally' },
      { launched: 'wt-bumped' }
    ])
    await expect(launchRetry({ client })).resolves.toEqual({
      error: 'already exists locally'
    })
    expect(launchCandidateNames(attempts)).toEqual(['otter'])
    expect(launchOperationIds(attempts)).toEqual(['op-1'])
  })

  it('sends no launch name to a host that advertises agent.launch without the ledger', async () => {
    const { client, attempts } = scriptedLaunchClient([{ launched: 'wt-plain' }])
    await expect(launchRetry({ client, replay: false })).resolves.toEqual({
      worktreeId: 'wt-plain',
      name: 'otter'
    })
    expect(attempts[0]!.method).toBe('agent.launch')
    expect(attempts[0]!.params.operationId).toBeUndefined()
    // Byte-identical to today: the rest of the payload is untouched.
    expect(attempts[0]!.params.target).toEqual({
      kind: 'create-worktree',
      create: { repo: 'id:r', name: 'otter', clientMutationId: 'key-launch' }
    })
  })

  it('sends no launch name at all when the host has no agent.launch', async () => {
    const { client, attempts } = scriptedLaunchClient([{ created: 'wt-legacy-route' }])
    await expect(launchRetry({ client, supported: false })).resolves.toEqual({
      worktreeId: 'wt-legacy-route',
      name: 'otter'
    })
    expect(attempts[0]!.method).toBe('worktree.create')
    expect(attempts[0]!.params.operationId).toBeUndefined()
  })

  // Each of these can follow a launch that already ran (or, for a conflict, a reused id), so the
  // refusal is surfaced without re-sending, unnamed or re-minted.
  it.each([
    'agent_session_operation_capacity',
    'agent_session_operation_invalid',
    'agent_session_operation_expired',
    'agent_session_operation_unknown',
    'agent_session_operation_conflict'
  ])('preserves the operation identity when the host refuses with %s', async (code) => {
    const { client, attempts } = scriptedLaunchClient([
      { errorCode: code },
      { launched: 'wt-unnamed' }
    ])
    await expect(launchRetry({ client })).resolves.toEqual({ error: code })
    expect(attempts).toHaveLength(1)
    expect(launchOperationIds(attempts)).toEqual(['op-1'])
  })

  // The pre-existing downgrade arm: a host that refuses the method drops to `worktree.create`,
  // which has no operation ledger, so the id must not ride along.
  it('drops the launch name when the host refuses agent.launch itself', async () => {
    const { client, attempts } = scriptedLaunchClient([
      { errorCode: 'method_not_found', errorMessage: 'Unknown method' },
      { created: 'wt-downgraded' }
    ])
    await expect(launchRetry({ client })).resolves.toEqual({
      worktreeId: 'wt-downgraded',
      name: 'otter'
    })
    expect(attempts.map((attempt) => attempt.method)).toEqual([
      'agent.launchReplay',
      'worktree.create'
    ])
    expect(launchOperationIds(attempts)).toEqual(['op-1', undefined])
  })

  it('does not downgrade a launch when a replacement connection refuses the method', async () => {
    const { client, attempts } = scriptedLaunchClient([
      { throws: new LogicalClientCutoverError() },
      { errorCode: 'agent_launch_unsupported' },
      { created: 'wt-duplicate' }
    ])

    await expect(launchRetry({ client })).resolves.toEqual({
      error: 'agent_launch_unsupported'
    })
    expect(attempts.map((attempt) => attempt.method)).toEqual([
      'agent.launchReplay',
      'agent.launchReplay'
    ])
    expect(launchOperationIds(attempts)).toEqual(['op-1', 'op-1'])
  })

  it('mints a real durable id in production', async () => {
    const { client, attempts } = scriptedLaunchClient([{ launched: 'wt-real' }])
    await createWorktreeWithNameRetry({
      client,
      baseName: 'otter',
      buildParams: (name) => ({ repo: 'id:r', name }),
      worktreeCreateIdempotency: IDEMPOTENT_CREATE_SUPPORT,
      agentLaunch: { agent: 'claude', supported: { replay: true } }
    })
    // The host refuses anything else on the wire; parsing it back is what proves the default
    // minter, not a test double, produces the shipped shape.
    expect(
      parseAgentSessionOperationTimestamp(String(attempts[0]!.params.operationId))
    ).toBeCloseTo(Date.now(), -4)
  })
})
