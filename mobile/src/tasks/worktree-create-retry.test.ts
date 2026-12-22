import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc-client'
import { isRpcDeliveryUnknown, markRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import { LogicalClientCutoverError } from '../transport/stable-logical-rpc-client'
import type { ConnectionState } from '../transport/types'
import { deferredPromise } from '../test-support/deferred-promise'
import { rpcFail, rpcOk } from '../test-support/rpc-test-client'
import {
  getWorktreeCreateReplayWindowMs,
  WORKTREE_CREATE_DEDUPE_TTL_LEGACY_HOST_MS,
  type WorktreeCreateIdempotencySupport
} from './worktree-create-idempotency-policy'
import {
  createWorktreeWithNameRetry,
  type CreateWorktreeWithNameRetryArgs
} from './worktree-create-retry'
import { AMBIGUOUS_RECONNECT_WAIT_MS } from './replay-on-ambiguous-delivery'
import { WORKTREE_CREATE_TIMEOUT_MS } from './workspace-create-timeout'

const IDEMPOTENT_CREATE_SUPPORT = {
  dedupeTtlMs: WORKTREE_CREATE_DEDUPE_TTL_LEGACY_HOST_MS
}
const LEGACY_HOST_REPLAY_WINDOW_MS = getWorktreeCreateReplayWindowMs(IDEMPOTENT_CREATE_SUPPORT)

type Outcome =
  | { id: string; displayName?: string; warning?: string }
  | { errorMessage: string }
  // takesMs is how long the ambiguity took to surface: a clean close is instant, a half-open
  // socket waits out the watchdog or the timeout.
  | { throws: unknown; dropsConnection?: boolean; takesMs?: number; reconnectsAfterMs?: number }

type Drop = { takesMs?: number; reconnectsAfterMs?: number; message?: string }

// A socket close rejects the pending frame and also drops the client off 'connected'.
function drop({ message = 'Connection interrupted', ...timing }: Drop = {}): Outcome {
  return { throws: markRpcDeliveryUnknown(new Error(message)), dropsConnection: true, ...timing }
}

// Lets a parked replay reach its state wait before the test resumes the transport.
async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

// Replays the last outcome for any further send, and records every send's params.
function scripted(outcomes: Outcome[], lastInboundAt: () => number | null = () => null) {
  let state: ConnectionState = 'connected'
  const listeners = new Set<(next: ConnectionState) => void>()
  const setState = (next: ConnectionState): void => {
    state = next
    for (const listener of listeners) {
      listener(next)
    }
  }
  const attempts: Record<string, unknown>[] = []
  const client = {
    getState: () => state,
    getLastInboundAt: lastInboundAt,
    onStateChange: (listener: (next: ConnectionState) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    sendRequest: async (_method: string, params: Record<string, unknown>) => {
      const outcome = outcomes[Math.min(attempts.length, outcomes.length - 1)]!
      attempts.push(params)
      if ('throws' in outcome) {
        if (outcome.takesMs !== undefined) {
          await new Promise((resolve) => setTimeout(resolve, outcome.takesMs))
        }
        if (outcome.dropsConnection) {
          setState('reconnecting')
          if (outcome.reconnectsAfterMs !== undefined) {
            setTimeout(() => setState('connected'), outcome.reconnectsAfterMs)
          }
        }
        throw outcome.throws
      }
      if ('errorMessage' in outcome) {
        return rpcFail(outcome.errorMessage)
      }
      const { id, displayName, warning } = outcome
      return rpcOk({ worktree: { id, displayName }, warning })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the create path reads only these four members.
  } as unknown as RpcClient
  return { client, attempts, setState, getState: () => state }
}

function create(
  client: RpcClient,
  baseName: string,
  overrides: Partial<CreateWorktreeWithNameRetryArgs> = {}
) {
  return createWorktreeWithNameRetry({
    client,
    baseName,
    buildParams: (name) => ({ repo: 'id:r', name }),
    worktreeCreateIdempotency: IDEMPOTENT_CREATE_SUPPORT,
    ...overrides
  })
}

const keyed = (key: string) => ({ mintMutationId: () => key })

describe('createWorktreeWithNameRetry', () => {
  // `warning` is the only place the host says the startup terminal failed to spawn.
  it.each([
    [
      'returns the host create warning alongside the worktree',
      'Failed to create the startup terminal for /w: no pty',
      { warning: 'Failed to create the startup terminal for /w: no pty' }
    ],
    ['omits a blank create warning', '  ', {}]
  ])('%s', async (_name, warning, expected) => {
    const { client } = scripted([{ id: 'wt-1', warning }])
    await expect(create(client, 'puffin')).resolves.toEqual({
      worktreeId: 'wt-1',
      name: 'puffin',
      ...expected
    })
  })

  it('waits for capability detection before sending a create', async () => {
    const { client, attempts } = scripted([{ id: 'wt-ready' }])
    const support = deferredPromise<WorktreeCreateIdempotencySupport>()
    const pending = create(client, 'puffin', {
      worktreeCreateIdempotency: support.promise,
      ...keyed('key-ready')
    })

    await Promise.resolve()
    expect(attempts).toHaveLength(0)
    support.resolve(IDEMPOTENT_CREATE_SUPPORT)

    await expect(pending).resolves.toEqual({ worktreeId: 'wt-ready', name: 'puffin' })
    expect(attempts).toHaveLength(1)
    expect(attempts[0]!.clientMutationId).toBe('key-ready')
  })

  it('stamps a clientMutationId on the create request', async () => {
    const { client, attempts } = scripted([{ id: 'wt-1' }])
    await expect(create(client, 'otter', keyed('key-1'))).resolves.toEqual({
      worktreeId: 'wt-1',
      name: 'otter'
    })
    expect(attempts).toHaveLength(1)
    expect(attempts[0]).toMatchObject({ name: 'otter', clientMutationId: 'key-1' })
  })

  // One key on both sends is what lets the host dedupe instead of building a second worktree.
  it('retries a connection-migration cutover with the SAME key, then succeeds', async () => {
    const { client, attempts } = scripted([
      { throws: new LogicalClientCutoverError() },
      { id: 'wt-2' }
    ])
    await expect(create(client, 'seal', keyed('key-mig'))).resolves.toEqual({
      worktreeId: 'wt-2',
      name: 'seal'
    })
    expect(attempts.map((params) => params.clientMutationId)).toEqual(['key-mig', 'key-mig'])
    expect(attempts[1]!.name).toBe('seal')
  })

  it('mints a fresh key per candidate when a name collision bumps the suffix', async () => {
    const { client, attempts } = scripted([
      { errorMessage: 'already exists locally' },
      { id: 'wt-3' }
    ])
    let n = 0
    await expect(
      create(client, 'topic', { mintMutationId: () => `key-${(n += 1)}` })
    ).resolves.toEqual({ worktreeId: 'wt-3', name: 'topic-2' })
    expect(attempts.map((params) => params.clientMutationId)).toEqual(['key-1', 'key-2'])
    expect(attempts[1]!.name).toBe('topic-2')
  })

  it.each([
    {
      title: 'uses the host-selected display name after a collision retry',
      baseName: 'topic',
      displayName: 'topic-3',
      sent: ['topic', 'topic-2'],
      name: 'topic-3'
    },
    {
      title: 'falls back to the client candidate when an older host omits displayName',
      baseName: 'topic',
      sent: ['topic', 'topic-2'],
      name: 'topic-2'
    },
    {
      title: 'advances generated retries without nesting suffixes',
      baseName: 'nautilus-2',
      nameWasGenerated: true,
      sent: ['nautilus-2', 'nautilus-3'],
      name: 'nautilus-3'
    }
  ])('$title', async ({ baseName, displayName, nameWasGenerated, sent, name }) => {
    const { client, attempts } = scripted([
      { errorMessage: 'already exists locally' },
      { id: 'wt-after', displayName }
    ])
    await expect(
      create(client, baseName, { nameWasGenerated, worktreeCreateIdempotency: false })
    ).resolves.toEqual({ worktreeId: 'wt-after', name })
    expect(attempts.map((params) => params.name)).toEqual(sent)
  })

  it.each([
    {
      title: 'gives up after the cutover retry budget and rethrows',
      outcome: { throws: new LogicalClientCutoverError() },
      error: LogicalClientCutoverError,
      // Initial attempt + 5 retries.
      sends: 6,
      key: 'key-x'
    },
    {
      // An unmarked error is a definite failure, so neither retry path may re-issue it.
      title: 'does not treat an ordinary transport error as a cutover',
      outcome: { throws: new Error('Request timed out') },
      error: 'Request timed out',
      key: 'key-t'
    },
    {
      title: 'does not replay an ambiguous cutover when the host lacks idempotency support',
      outcome: { throws: new LogicalClientCutoverError() },
      error: LogicalClientCutoverError,
      support: false as const
    },
    {
      title: 'does not replay a delivery-ambiguous drop when the host lacks idempotency support',
      outcome: { throws: markRpcDeliveryUnknown(new Error('Connection interrupted')) },
      error: 'Connection interrupted',
      support: false as const
    },
    {
      title: 'disables ambiguous replay for a malformed advertisement',
      outcome: drop(),
      error: 'Connection interrupted',
      support: { dedupeTtlMs: 0 },
      key: 'key-malformed'
    },
    {
      // Unmarked means the frame never reached the wire, so a replay would be a second create.
      title: 'does not replay a dropped transport error that was never marked delivery-unknown',
      outcome: { throws: new Error('Socket closed before send'), dropsConnection: true },
      error: 'Socket closed before send',
      key: 'key-unmarked'
    }
  ])('$title', async ({ outcome, error, support, sends = 1, key }) => {
    const { client, attempts } = scripted([outcome])
    await expect(
      create(client, 'crab', {
        worktreeCreateIdempotency: support ?? IDEMPOTENT_CREATE_SUPPORT,
        ...keyed(key ?? 'must-not-be-used')
      })
    ).rejects.toThrow(error)
    expect(attempts.map((params) => params.clientMutationId)).toEqual(Array(sends).fill(key))
  })

  it('replays a delivery-ambiguous socket drop with the SAME key once the transport returns', async () => {
    const { client, attempts, setState } = scripted([drop(), { id: 'wt-drop' }])
    const pending = create(client, 'urchin', keyed('key-drop'))

    await flush()
    // Parked on the reconnect, not resent onto a dead socket.
    expect(attempts).toHaveLength(1)

    setState('connected')
    await expect(pending).resolves.toEqual({ worktreeId: 'wt-drop', name: 'urchin' })
    expect(attempts).toHaveLength(2)
    expect(attempts[1]).toMatchObject({ name: 'urchin', clientMutationId: 'key-drop' })
  })

  // The delivery-unknown mark is a WeakSet keyed on the rejection object, so the caller has to get
  // the very object the transport rejected with, and it must not gain a mark on the way out.
  it.each([
    {
      title: 'rethrows the transport rejection object itself, mark and all',
      rejection: markRpcDeliveryUnknown(new Error('Connection lost')),
      support: false as const,
      unknown: true
    },
    {
      title: 'does not mark a rejection the transport left unmarked',
      rejection: new Error('Socket closed before send'),
      support: IDEMPOTENT_CREATE_SUPPORT,
      unknown: false
    }
  ])('$title', async ({ rejection, support, unknown }) => {
    const { client } = scripted([{ throws: rejection }])
    const caught = await create(client, 'kestrel', { worktreeCreateIdempotency: support }).catch(
      (error: unknown) => error
    )
    expect(caught).toBe(rejection)
    expect(isRpcDeliveryUnknown(caught)).toBe(unknown)
  })

  it('keeps the replay window strictly inside the host dedupe TTL', () => {
    // Widening it to the whole TTL would let the last replay land on a record that just expired.
    expect(LEGACY_HOST_REPLAY_WINDOW_MS).toBeGreaterThan(0)
    expect(LEGACY_HOST_REPLAY_WINDOW_MS).toBeLessThan(WORKTREE_CREATE_DEDUPE_TTL_LEGACY_HOST_MS)
    // A reconnect wait is clamped when a short advertisement leaves less time.
    const shortReplayWindowMs = getWorktreeCreateReplayWindowMs({ dedupeTtlMs: 20_000 })
    expect(Math.min(AMBIGUOUS_RECONNECT_WAIT_MS, shortReplayWindowMs)).toBe(10_000)
  })
})

// The long timeout is because advanceTimersByTimeAsync yields through real macrotasks.
describe('createWorktreeWithNameRetry replay window', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  // Runs the clock until the create rejects, and reports how long that took.
  async function rejectionTime(pending: Promise<unknown>, advanceMs: number, message: string) {
    const startedAt = Date.now()
    let settledAt = -1
    const settled = expect(
      pending.finally(() => {
        settledAt = Date.now()
      })
    ).rejects.toThrow(message)
    await vi.advanceTimersByTimeAsync(advanceMs)
    await settled
    return settledAt - startedAt
  }

  it('gives up after the delivery-ambiguity replay budget, still inside the dedupe TTL', async () => {
    const { client, attempts } = scripted([drop({ reconnectsAfterMs: 1_000 })])
    const elapsed = await rejectionTime(
      create(client, 'barnacle', keyed('key-budget')),
      WORKTREE_CREATE_DEDUPE_TTL_LEGACY_HOST_MS,
      'Connection interrupted'
    )
    // Initial attempt + 2 replays, each of which has to land while the host holds the record.
    expect(attempts).toHaveLength(3)
    expect(elapsed).toBeLessThanOrEqual(LEGACY_HOST_REPLAY_WINDOW_MS)
  })

  it('clamps a later reconnect wait to what is left of the replay window', async () => {
    const { client, attempts } = scripted([
      drop({ takesMs: 30_000, reconnectsAfterMs: 1_000 }),
      drop()
    ])
    const elapsed = await rejectionTime(
      create(client, 'nautilus', keyed('key-clamped')),
      LEGACY_HOST_REPLAY_WINDOW_MS,
      'Connection interrupted'
    )
    expect(attempts).toHaveLength(2)
    // The window is anchored at the first ambiguity, so the second wait gets only the remainder.
    expect(elapsed).toBe(LEGACY_HOST_REPLAY_WINDOW_MS)
  })

  type Refusal = {
    title: string
    outcomes: Outcome[]
    advanceMs: number
    message?: string
    support?: WorktreeCreateIdempotencySupport
    inbound?: (startedAt: number) => () => number
    sends?: number
    state?: ConnectionState
  }

  it.each<Refusal>([
    {
      // A phone that never reconnects must not leave the Create spinner parked.
      title: 'surfaces the original ambiguity when the transport never comes back',
      outcomes: [drop()],
      advanceMs: 60_000,
      state: 'reconnecting'
    },
    {
      title: 'stops replaying when the host-advertised dedupe record has expired',
      outcomes: [drop({ takesMs: 12_000, reconnectsAfterMs: 1_000 }), { id: 'wt-duplicate' }],
      support: { dedupeTtlMs: 20_000 },
      advanceMs: 30_000
    },
    {
      // Nothing rejects until the request timeout, so the ambiguity's staleness is unbounded;
      // probes keep answering, so only the still-connected guard can stop this replay.
      title: 'does not replay an ambiguity that surfaced while the transport stayed connected',
      outcomes: [
        {
          throws: markRpcDeliveryUnknown(new Error('Request timed out: worktree.create')),
          takesMs: WORKTREE_CREATE_TIMEOUT_MS
        },
        { id: 'wt-duplicate' }
      ],
      inbound: () => () => Date.now(),
      advanceMs: WORKTREE_CREATE_TIMEOUT_MS,
      message: 'Request timed out'
    },
    {
      // Backgrounded phone: the drop is only observed ten minutes later.
      title: 'refuses a replay when the ambiguity surfaced long after the last inbound frame',
      outcomes: [drop({ takesMs: 600_000, reconnectsAfterMs: 1_000 })],
      inbound: (startedAt) => () => startedAt + 2_000,
      advanceMs: 700_000
    },
    {
      // The replacement session's fresher stamp says nothing about the original request.
      title:
        'does not extend the replay window when the replacement session reports fresher inbound activity',
      outcomes: [
        drop({ message: 'Connection lost', takesMs: 40_000, reconnectsAfterMs: 1_000 }),
        drop({ message: 'Connection lost', takesMs: 20_000, reconnectsAfterMs: 1_000 }),
        { id: 'wt-third' }
      ],
      inbound: (startedAt) => {
        let lastInboundAt = startedAt + 1_000
        setTimeout(() => {
          lastInboundAt = startedAt + 45_000
        }, 45_000)
        return () => lastInboundAt
      },
      advanceMs: 120_000,
      message: 'Connection lost',
      sends: 2
    }
  ])('$title', async (refusal) => {
    const { outcomes, advanceMs, message = 'Connection interrupted', sends = 1 } = refusal
    const { client, attempts, getState } = scripted(outcomes, refusal.inbound?.(Date.now()))
    const pending = create(client, 'limpet', {
      worktreeCreateIdempotency: refusal.support ?? IDEMPOTENT_CREATE_SUPPORT,
      ...keyed('key-refused')
    })
    await rejectionTime(pending, advanceMs, message)
    expect(attempts).toHaveLength(sends)
    expect(getState()).toBe(refusal.state ?? 'connected')
  })

  // The host's record starts ticking when it resolves, not when the phone sends, and the live
  // socket proves the phone's knowledge was current.
  it('still replays a long-running create whose socket stayed live until it dropped', async () => {
    const startedAt = Date.now()
    const { client, attempts } = scripted(
      [drop({ takesMs: 184_000, reconnectsAfterMs: 1_000 }), { id: 'wt-long' }],
      () => startedAt + 180_000
    )
    const pending = create(client, 'kelp', keyed('key-long'))
    await vi.advanceTimersByTimeAsync(250_000)
    expect(await pending).toEqual({ worktreeId: 'wt-long', name: 'kelp' })
    expect(attempts.map((params) => params.clientMutationId)).toEqual(['key-long', 'key-long'])
  })
}, 30_000)
