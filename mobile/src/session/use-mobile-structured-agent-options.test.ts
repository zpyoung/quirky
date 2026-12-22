import { act } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type {
  AgentSessionModelCatalogResult,
  AgentSessionOptionResult,
  AgentSessionOptionsResult
} from '../../../src/shared/agent-session-wire'
import type { SessionOptionDescriptor } from '../../../src/shared/native-chat-session-options'
import { mountHookAsync } from '../test-support/mounted-react'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type {
  StructuredAgentSessionMutate,
  StructuredAgentSessionMutationResult
} from './mobile-structured-agent-session-rpc'
import { useMobileStructuredAgentOptions } from './use-mobile-structured-agent-options'
import { rememberMobileCreatedStructuredSession } from './mobile-created-structured-sessions'

const OPTIONS: AgentSessionOptionsResult = {
  models: [
    {
      id: 'gpt-live',
      label: 'GPT Live',
      isDefault: true,
      defaultEffort: 'medium',
      efforts: [
        { value: 'medium', label: 'Medium' },
        { value: 'high', label: 'High' }
      ]
    },
    {
      id: 'gpt-fast',
      label: 'GPT Fast',
      isDefault: false,
      defaultEffort: 'low',
      efforts: [
        { value: 'low', label: 'Low' },
        { value: 'medium', label: 'Medium' }
      ]
    }
  ],
  current: { model: 'gpt-live', effort: 'medium' }
}

/** Session support and the provider catalog both say yes, which is the only shape
 *  that earns a Fast row. */
const FAST_OPTIONS: AgentSessionOptionsResult = {
  ...OPTIONS,
  models: OPTIONS.models.map((model) => ({ ...model, supportsFastMode: true })),
  fastModeSupport: { supported: true },
  current: { ...OPTIONS.current, fastMode: false, confirmed: ['fastMode'] }
}

const FAST_OPTIONS_ON: AgentSessionOptionsResult = {
  ...FAST_OPTIONS,
  current: { ...FAST_OPTIONS.current, fastMode: true }
}

/** `reads` yields what each successive `agentSession.options` call resolves to, so a test can
 *  make the post-write refresh disagree with the first read. */
function optionsClient(
  reads: () => Promise<AgentSessionOptionsResult>,
  catalog?: (params: unknown) => Promise<AgentSessionModelCatalogResult>
) {
  const client = rpcTestClient(async (method, params) => {
    if (method === 'agentSession.modelCatalog') {
      // Without a scripted catalog, the host predates the method.
      return catalog ? rpcOk(await catalog(params)) : rpcFail('Unknown method', 'method_not_found')
    }
    return rpcOk(method === 'agentSession.options' ? await reads() : {})
  })
  const sent = (name: string) =>
    client.sendRequest.mock.calls.filter(([method]) => method === name).map(([, params]) => params)
  return { client, sent, optionReads: () => sent('agentSession.options').length }
}

/** Resolves the queue in order and repeats the last entry, so a refresh read that a test did not
 *  script still answers instead of hanging. */
function queuedReads(...results: AgentSessionOptionsResult[]) {
  let index = 0
  return () => Promise.resolve(results[Math.min(index++, results.length - 1)]!)
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((accept) => {
    resolve = accept
  })
  return { promise, resolve }
}

/** A read the test resolves by hand. */
const pendingRead = () => deferred<AgentSessionOptionsResult>()

type MutateCall = { method: string; fields: Record<string, unknown> }

/** `next` answers the nth write. An untyped `vi.fn` is what satisfies the generic mutate
 *  signature: a concrete fixture cannot produce the caller's `TValue` on its own. */
function recordingMutate(
  next: (
    call: number
  ) => Promise<StructuredAgentSessionMutationResult<AgentSessionOptionResult>> = async () => ({
    status: 'unknown'
  })
) {
  const calls: MutateCall[] = []
  const mock = vi.fn()
  mock.mockImplementation(
    (method: string, _fingerprintMethod: string, fields: Record<string, unknown>) => {
      calls.push({ method, fields })
      return next(calls.length - 1)
    }
  )
  const mutate: StructuredAgentSessionMutate = mock
  return { calls, mutate }
}

function accepted(
  value: AgentSessionOptionResult,
  sameFence: boolean
): StructuredAgentSessionMutationResult<AgentSessionOptionResult> {
  return { status: 'accepted', value, sameFence }
}

type OptionsArgs = Parameters<typeof useMobileStructuredAgentOptions>[0]

async function settle() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function mountOptions(
  rpc: ReturnType<typeof optionsClient>,
  overrides: Partial<OptionsArgs> = {}
) {
  const args: OptionsArgs = {
    agent: 'codex',
    client: rpc.client,
    sessionId: 'session-1',
    enabled: true,
    fence: 1,
    mutate: recordingMutate().mutate,
    hostSupport: { permissionModes: true },
    ...overrides
  }
  const hook = await mountHookAsync(useMobileStructuredAgentOptions, args)
  await settle()
  return {
    current: () => hook.current,
    renders: hook.renders,
    rerender: async (next: Partial<OptionsArgs>) => {
      await hook.rerenderAsync({ ...args, ...next })
      await settle()
    },
    unmount: hook.unmount
  }
}

type Mounted = Awaited<ReturnType<typeof mountOptions>>

async function pick(hook: Mounted, id: string, value: string | boolean) {
  let outcome: boolean | null = null
  await act(async () => {
    outcome = await hook.current().setStructuredOption(id, value)
  })
  await settle()
  return outcome
}

function descriptorFor(
  snapshot: readonly SessionOptionDescriptor[],
  id: string
): SessionOptionDescriptor | undefined {
  return snapshot.find((entry) => entry.id === id)
}

function currentValueOf(snapshot: readonly SessionOptionDescriptor[], id: string) {
  const kind = descriptorFor(snapshot, id)?.kind
  return kind && 'currentValue' in kind ? kind.currentValue : undefined
}

function choicesOf(snapshot: readonly SessionOptionDescriptor[], id = 'model'): string[] {
  const kind = descriptorFor(snapshot, id)?.kind
  return kind?.type === 'select' ? kind.choices.map((choice) => choice.value) : []
}

const valueOf = (hook: Mounted, id: string) => currentValueOf(hook.current().optionSnapshot, id)

describe('useMobileStructuredAgentOptions fast mode', () => {
  it('round-trips a boolean fastMode pick as the wire string and remembers the decoded pick', async () => {
    const rpc = optionsClient(queuedReads(FAST_OPTIONS, FAST_OPTIONS_ON))
    const { calls, mutate } = recordingMutate(async () =>
      accepted(
        { key: 'fastMode', value: 'true', options: { model: 'gpt-live', fastMode: 'true' } },
        true
      )
    )
    const hook = await mountOptions(rpc, { mutate })

    expect(valueOf(hook, 'fastMode')).toBe(false)
    expect(await pick(hook, 'fastMode', true)).toBe(true)
    // A boolean reaches the wire encoded.
    expect(calls).toEqual([
      { method: 'agentSession.setOption', fields: { key: 'fastMode', value: 'true' } }
    ])
    expect(valueOf(hook, 'fastMode')).toBe(true)

    const persisted = rpc.sent('settings.mutateNativeChatSessionOptions')
    expect(persisted).toHaveLength(1)
    expect(persisted[0]).toMatchObject({
      type: 'apply-picks',
      agent: 'codex',
      // Decoded back to a boolean: the pick a later launch seeds from must not be the string.
      picks: expect.arrayContaining([{ modelId: 'gpt-live', optionId: 'fastMode', value: true }])
    })
  })

  it('offers no Fast row when the provider catalog never claimed support', async () => {
    const { calls, mutate } = recordingMutate(async () =>
      accepted({ key: 'fastMode', value: 'true' }, true)
    )
    const hook = await mountOptions(optionsClient(queuedReads(OPTIONS)), { mutate })

    expect(descriptorFor(hook.current().optionSnapshot, 'model')).toBeDefined()
    expect(descriptorFor(hook.current().optionSnapshot, 'fastMode')).toBeUndefined()
    expect(await pick(hook, 'fastMode', true)).toBe(false)
    expect(calls).toEqual([])
  })

  it.each<[string, AgentSessionOptionsResult]>([
    [
      'the session reports fast mode unsupported',
      { ...FAST_OPTIONS, fastModeSupport: { supported: false, reason: 'account' } }
    ],
    // Absent `supportsFastMode` means the host could not determine support, never "yes".
    ['the model capability is unknown', { ...FAST_OPTIONS, models: OPTIONS.models }]
  ])('offers no Fast row when %s', async (_name, report) => {
    const hook = await mountOptions(optionsClient(queuedReads(report)))
    expect(descriptorFor(hook.current().optionSnapshot, 'fastMode')).toBeUndefined()
  })
})

describe('useMobileStructuredAgentOptions post-write refresh', () => {
  it.each([
    {
      name: 'reads options back after an accepted same-fence write and applies the refreshed value',
      sameFence: true,
      reads: 2,
      value: true
    },
    {
      name: 'skips the refresh when the write landed against a different fence',
      sameFence: false,
      reads: 1,
      value: false
    }
  ])('$name', async ({ sameFence, reads, value }) => {
    const rpc = optionsClient(queuedReads(FAST_OPTIONS, FAST_OPTIONS_ON))
    // `options: {}` commits nothing optimistically, so only the refresh can move the value.
    const { mutate } = recordingMutate(async () =>
      accepted({ key: 'fastMode', value: 'true', options: {} }, sameFence)
    )
    const hook = await mountOptions(rpc, { mutate })

    expect(rpc.optionReads()).toBe(1)
    expect(valueOf(hook, 'fastMode')).toBe(false)
    await pick(hook, 'fastMode', true)
    expect(rpc.optionReads()).toBe(reads)
    expect(valueOf(hook, 'fastMode')).toBe(value)
  })
})

describe('useMobileStructuredAgentOptions effort carry-over', () => {
  it('takes an effort write right after the model write, each as its own option write', async () => {
    const after = (effort: string): AgentSessionOptionsResult => ({
      ...OPTIONS,
      current: { model: 'gpt-fast', effort, confirmed: ['model', 'effort'] }
    })
    const rpc = optionsClient(queuedReads(OPTIONS, after('low'), after('medium')))
    const { calls, mutate } = recordingMutate(async (call) =>
      call === 0
        ? accepted({ key: 'model', value: 'gpt-fast', options: { model: 'gpt-fast' } }, true)
        : accepted(
            { key: 'effort', value: 'medium', options: { model: 'gpt-fast', effort: 'medium' } },
            true
          )
    )
    const hook = await mountOptions(rpc, { mutate })

    await pick(hook, 'model', 'gpt-fast')
    expect(await pick(hook, 'effort', 'medium')).toBe(true)
    expect(calls.map((call) => call.fields)).toEqual([
      { key: 'model', value: 'gpt-fast' },
      { key: 'effort', value: 'medium' }
    ])
    expect(valueOf(hook, 'model')).toBe('gpt-fast')
    expect(valueOf(hook, 'effort')).toBe('medium')
  })
})

describe('useMobileStructuredAgentOptions generation fencing', () => {
  it('drops an options read a later write superseded', async () => {
    const stale = pendingRead()
    // A reconnect hands the hook a new client, so only the read effect re-runs: the record
    // survives and the in-flight read is not marked stale. Generation is the only guard left.
    const reconnected = optionsClient(() => stale.promise)
    const hook = await mountOptions(optionsClient(queuedReads(FAST_OPTIONS)))

    expect(valueOf(hook, 'model')).toBe('gpt-live')
    await hook.rerender({ client: reconnected.client })
    expect(reconnected.optionReads()).toBe(1)

    expect(await pick(hook, 'model', 'gpt-fast')).toBe(true)
    expect(valueOf(hook, 'model')).toBe('gpt-fast')

    await act(async () => {
      stale.resolve({ ...FAST_OPTIONS, conversationCommands: ['compact'] })
    })
    await settle()

    expect(valueOf(hook, 'model')).toBe('gpt-fast')
    expect(hook.current().conversationCommands).toEqual([])
  })
})

describe('useMobileStructuredAgentOptions images', () => {
  it.each([
    ['claude', undefined, true],
    ['grok', undefined, false],
    ['claude', false, false],
    ['grok', true, true]
  ] as const)('offers %s images when its report says %s', async (agent, reported, offered) => {
    const report = reported === undefined ? OPTIONS : { ...OPTIONS, acceptsImages: reported }
    const rpc = optionsClient(queuedReads(report))
    const hook = await mountOptions(rpc, { agent })
    expect(rpc.optionReads()).toBe(1)
    expect(hook.current().acceptsImages).toBe(offered)
  })

  it('keeps the answer through a pick made during the read', async () => {
    const stale = pendingRead()
    const hook = await mountOptions(optionsClient(queuedReads(OPTIONS)), { agent: 'opencode' })
    await hook.rerender({ client: optionsClient(() => stale.promise).client })
    await act(async () => {
      await hook.current().setStructuredOption('model', 'gpt-fast')
    })
    expect(hook.current().acceptsImages).toBe(false)
    await act(async () => {
      stale.resolve({ ...OPTIONS, acceptsImages: true })
    })
    await settle()
    expect(hook.current().acceptsImages).toBe(true)
  })

  it("never shows one chat's answer on the next while its read is in flight", async () => {
    const next = pendingRead()
    let reads = 0
    const rpc = optionsClient(() =>
      reads++ === 0 ? Promise.resolve({ ...OPTIONS, acceptsImages: true }) : next.promise
    )
    const hook = await mountOptions(rpc, { agent: 'grok' })
    expect(hook.current().acceptsImages).toBe(true)
    await hook.rerender({ sessionId: 'session-2' })
    expect(hook.current().acceptsImages).toBe(false)
  })
})

describe('useMobileStructuredAgentOptions pending guard', () => {
  it('refuses an overlapping write and releases the guard once the first one settles', async () => {
    const inFlight = deferred<StructuredAgentSessionMutationResult<AgentSessionOptionResult>>()
    const { calls, mutate } = recordingMutate(async (call) =>
      call === 0 ? inFlight.promise : accepted({ key: 'fastMode', value: 'true' }, false)
    )
    const hook = await mountOptions(optionsClient(queuedReads(FAST_OPTIONS, FAST_OPTIONS_ON)), {
      mutate
    })

    let firstWrite: Promise<boolean> | null = null
    await act(async () => {
      firstWrite = hook.current().setStructuredOption('effort', 'high')
    })
    expect(calls).toHaveLength(1)
    expect(hook.current().pendingOptionId).toBe('effort')
    expect(await pick(hook, 'fastMode', true)).toBe(false)
    expect(calls).toHaveLength(1)

    await act(async () => {
      inFlight.resolve(accepted({ key: 'effort', value: 'high' }, false))
      await firstWrite
    })
    await settle()
    expect(await firstWrite).toBe(true)
    expect(hook.current().pendingOptionId).toBeNull()

    // The guard is a ref, so a write that never clears it wedges every later pick.
    expect(await pick(hook, 'fastMode', true)).toBe(true)
    expect(calls).toHaveLength(2)
  })
})

describe('useMobileStructuredAgentOptions for every agent', () => {
  it('reads and picks for an agent with no built-in list, as the desktop does', async () => {
    const rpc = optionsClient(queuedReads(OPTIONS))
    const { calls, mutate } = recordingMutate(async () =>
      accepted({ key: 'model', value: 'gpt-fast', options: { model: 'gpt-fast' } }, true)
    )
    const hook = await mountOptions(rpc, { agent: 'grok', mutate })

    expect(rpc.optionReads()).toBe(1)
    expect(valueOf(hook, 'model')).toBe('gpt-live')
    await pick(hook, 'model', 'gpt-fast')
    expect(calls).toEqual([
      { method: 'agentSession.setOption', fields: { key: 'model', value: 'gpt-fast' } }
    ])
    expect(rpc.sent('settings.mutateNativeChatSessionOptions')[0]).toMatchObject({ agent: 'grok' })
  })
})

describe('useMobileStructuredAgentOptions host catalog', () => {
  const HOST_CATALOG: AgentSessionModelCatalogResult = {
    origin: 'probe',
    models: [
      {
        id: 'grok-4',
        label: 'Grok 4',
        isDefault: true,
        defaultEffort: 'high',
        efforts: [
          { value: 'low', label: 'Low' },
          { value: 'high', label: 'High' }
        ]
      }
    ],
    fetchedAt: 1,
    listingNamesConfiguredModel: true
  }

  /** A host whose first listing of the account is still running. */
  const coldCatalog = (listing: Promise<AgentSessionModelCatalogResult>) =>
    vi.fn(async (params: unknown): Promise<AgentSessionModelCatalogResult> =>
      typeof params === 'object' && params !== null && 'waitForListing' in params
        ? listing
        : { origin: 'unknown', listingInProgress: true }
    )
  const unanswered = () => pendingRead().promise
  const listedByHost = async () => HOST_CATALOG

  it('lists the host’s models while the session’s own options read is still waiting', async () => {
    const pending = pendingRead()
    const rpc = optionsClient(() => pending.promise, listedByHost)
    const hook = await mountOptions(rpc, { agent: 'grok' })

    expect(rpc.sent('agentSession.modelCatalog')[0]).toEqual({
      agent: 'grok',
      sessionId: 'session-1'
    })
    expect(choicesOf(hook.current().optionSnapshot)).toEqual(['grok-4'])
    // An existing chat may run a model picked in it, so the listing's default is not named.
    expect(valueOf(hook, 'model')).toBeUndefined()

    pending.resolve({ ...OPTIONS, current: { model: 'gpt-live', confirmed: ['model'] } })
    await settle()
    expect(valueOf(hook, 'model')).toBe('gpt-live')
  })

  it.each(['grok', 'codex'])(
    'names the configured model and its effort for a %s chat this phone created',
    async (agent) => {
      const sessionId = `${agent}-created-here`
      rememberMobileCreatedStructuredSession(sessionId, 'id:wt-1')
      const rpc = optionsClient(unanswered, listedByHost)
      const hook = await mountOptions(rpc, { agent, sessionId })

      // As the desktop asks for a chat it launched: the host checks that workspace's config.
      expect(rpc.sent('agentSession.modelCatalog')[0]).toEqual({
        agent,
        sessionId,
        worktree: 'id:wt-1'
      })
      expect(valueOf(hook, 'model')).toBe('grok-4')
      expect(valueOf(hook, 'effort')).toBe('high')
    }
  )

  it('does not name the listed default when a chat this phone created is reopened', async () => {
    const sessionId = 'grok-reopened'
    rememberMobileCreatedStructuredSession(sessionId, 'id:wt-1')
    const live = { ...OPTIONS, current: { model: 'gpt-fast', confirmed: ['model'] } }
    const first = optionsClient(async () => live, listedByHost)
    const opened = await mountOptions(first, { agent: 'grok', sessionId })
    await settle()
    opened.unmount()

    const pending = pendingRead()
    const second = optionsClient(() => pending.promise, listedByHost)
    const reopened = await mountOptions(second, { agent: 'grok', sessionId })
    await settle()

    expect(second.sent('agentSession.modelCatalog')[0]).toEqual({ agent: 'grok', sessionId })
    expect(valueOf(reopened, 'model')).toBeUndefined()
    pending.resolve(live)
    await settle()
    expect(valueOf(reopened, 'model')).toBe('gpt-fast')
  })

  it('waits once for the host’s first listing of the account', async () => {
    const catalog = coldCatalog(Promise.resolve(HOST_CATALOG))
    const hook = await mountOptions(optionsClient(unanswered, catalog), { agent: 'grok' })
    await settle()

    expect(catalog).toHaveBeenCalledTimes(2)
    expect(choicesOf(hook.current().optionSnapshot)).toEqual(['grok-4'])
  })

  it('keeps a cold Codex picker usable on the built-in list and lands the listing in place', async () => {
    const listed = deferred<AgentSessionModelCatalogResult>()
    const { calls, mutate } = recordingMutate()
    const hook = await mountOptions(optionsClient(unanswered, coldCatalog(listed.promise)), {
      mutate
    })
    await settle()

    expect(descriptorFor(hook.current().optionSnapshot, 'model')?.settable).toBe(true)
    const seedChoices = choicesOf(hook.current().optionSnapshot)
    expect(seedChoices.length).toBeGreaterThan(0)
    await act(async () => {
      await hook.current().setStructuredOption('model', seedChoices[0]!)
    })
    expect(calls).toHaveLength(1)

    // A pick made meanwhile does not drop the listing that lands afterwards, and stays picked.
    listed.resolve(HOST_CATALOG)
    await settle()
    expect(choicesOf(hook.current().optionSnapshot)).toEqual(['grok-4', seedChoices[0]])
    expect(valueOf(hook, 'model')).toBe(seedChoices[0])
  })

  it('keeps the provider-default pill when an older host has no catalog method', async () => {
    const hook = await mountOptions(optionsClient(unanswered), { agent: 'grok' })

    expect(descriptorFor(hook.current().optionSnapshot, 'model')).toMatchObject({
      settable: false,
      valueSource: 'unknown'
    })
  })
})

describe('useMobileStructuredAgentOptions after a lost pick reply', () => {
  const tiers = (value: string, label: string) => [{ value, label }]
  const answer = (model: string, serviceTier: string): AgentSessionOptionsResult => ({
    models: [
      {
        id: 'm1',
        label: 'M1',
        isDefault: true,
        efforts: [],
        serviceTiers: tiers('priority', 'Fast')
      },
      { id: 'm2', label: 'M2', isDefault: false, efforts: [], serviceTiers: tiers('flex', 'Flex') }
    ],
    listedModelIds: ['m1', 'm2'],
    current: { model, serviceTier, confirmed: ['model'] }
  })
  const speed = (hook: Mounted) =>
    descriptorFor(hook.current().optionSnapshot, 'serviceTier')?.kind.type === 'select'
      ? {
          value: valueOf(hook, 'serviceTier'),
          choices: choicesOf(hook.current().optionSnapshot, 'serviceTier')
        }
      : null

  it('draws the tier the host reconciled to, stays usable through a failed read, and takes the reconnect read', async () => {
    const stale = pendingRead()
    const reads = [
      () => Promise.resolve(answer('m1', 'priority')),
      () => Promise.reject(new Error('offline')),
      () => stale.promise,
      () => Promise.resolve(answer('m2', 'flex'))
    ]
    const rpc = optionsClient(() => reads.shift()!())
    const hook = await mountOptions(rpc)
    expect(speed(hook)?.value).toBe('priority')

    // The host switched and set Standard, but its reply never arrived.
    await act(async () => {
      await hook.current().setStructuredOption('model', 'm2')
    })
    expect(valueOf(hook, 'model')).toBe('m2')
    expect(speed(hook)).toEqual({ value: 'default', choices: ['default', 'flex'] })
    expect(hook.current().pendingOptionId).toBeNull()

    // The status-triggered read fails: nothing changes.
    await hook.rerender({ optionStamp: 'status-1' })
    expect(speed(hook)?.value).toBe('default')

    // A read in flight when the user picks Flex answers for the old state and is dropped.
    await hook.rerender({ optionStamp: 'status-2' })
    let picked = false
    await act(async () => {
      picked = await hook.current().setStructuredOption('serviceTier', 'flex')
    })
    expect(picked).toBe(true)
    await act(async () => stale.resolve(answer('m1', 'priority')))
    await settle()
    expect(valueOf(hook, 'model')).toBe('m2')
    expect(speed(hook)?.value).toBe('flex')

    // Reconnected, the host's answer stands.
    await hook.rerender({ optionStamp: 'status-3' })
    expect(valueOf(hook, 'model')).toBe('m2')
    expect(speed(hook)?.value).toBe('flex')
    expect(rpc.optionReads()).toBe(4)
  })
})

describe('useMobileStructuredAgentOptions peer session', () => {
  it('reads the peer again on refresh, so its own Start fresh shows the session ended', async () => {
    const peer = { leadSessionId: 'lead', name: 'fable', peerKey: 'saved:fable', retired: false }
    const rpc = optionsClient(
      queuedReads({ ...OPTIONS, peer }, { ...OPTIONS, peer: { ...peer, retired: true } })
    )
    const { mutate } = recordingMutate(() => new Promise(() => {}))
    const hook = await mountOptions(rpc, { mutate })
    expect(hook.current().peerSession?.retired).toBe(false)

    await act(async () => hook.current().refreshPeerSession())
    await settle()

    expect(rpc.optionReads()).toBe(2)
    expect(hook.current().peerSession).toEqual({ ...peer, retired: true })
  })
})

describe('the phone picker’s first frame', () => {
  const HOST_LIST: AgentSessionModelCatalogResult = {
    origin: 'probe',
    models: [{ id: 'gpt-host', label: 'GPT Host', isDefault: true, efforts: [] }],
    fetchedAt: 1_000
  }

  /** Catalog reads take each scripted answer in turn; option reads never answer. */
  const catalogOnly = (catalog: () => Promise<AgentSessionModelCatalogResult>) =>
    optionsClient(() => pendingRead().promise, catalog)
  const frames = (hook: Mounted) => hook.renders.map((options) => choicesOf(options.optionSnapshot))

  it('shows the quiet placeholder, never the built-in list, until the host answers', async () => {
    const listed = deferred<AgentSessionModelCatalogResult>()
    const hook = await mountOptions(catalogOnly(() => listed.promise))
    expect(frames(hook).every((choices) => choices.length === 0)).toBe(true)
    await act(async () => listed.resolve(HOST_LIST))
    expect(frames(hook).at(-1)).toEqual(['gpt-host'])
    // Only the host's list was ever offered.
    for (const choices of frames(hook).filter((offered) => offered.length > 0)) {
      expect(choices).toEqual(['gpt-host'])
    }
  })

  it('keeps the host list through a new fence instead of falling back to the placeholder', async () => {
    let reads = 0
    const hook = await mountOptions(
      catalogOnly(() => (reads++ === 0 ? Promise.resolve(HOST_LIST) : new Promise(() => {})))
    )
    expect(frames(hook).at(-1)).toEqual(['gpt-host'])
    const before = frames(hook).length
    await hook.rerender({ fence: 2 })
    expect(
      frames(hook)
        .slice(before)
        .every((choices) => choices[0] === 'gpt-host')
    ).toBe(true)
  })

  it('makes the built-in list usable when the host refuses the read', async () => {
    const hook = await mountOptions(
      catalogOnly(() => Promise.reject(new Error('method_not_found')))
    )
    expect(frames(hook).at(-1)?.length).toBeGreaterThan(0)
  })
})
