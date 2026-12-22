import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../shared/electron-remote-runtime-client-capabilities'
import {
  STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '../../../shared/protocol-version'
import { PLUGIN_AGENTS_RUNTIME_CAPABILITY } from '../../../shared/structured-agent-session-surface-capabilities'
import type { RuntimeEnvironmentStatus } from '../../../shared/runtime-host-status'
import type { RuntimeCapability } from '../../../shared/protocol-version'

type Statuses = Map<string, RuntimeEnvironmentStatus>
type StoreState = {
  runtimeStatusByEnvironmentId: Statuses
  ensureNativeDetectedAgents: () => Promise<string[]>
}

const mocks = vi.hoisted(() => {
  const state: StoreState = {
    runtimeStatusByEnvironmentId: new Map(),
    ensureNativeDetectedAgents: async () => []
  }
  return {
    callRuntimeRpc: vi.fn(),
    subscribeRuntimeRpc: vi.fn(),
    ensureLocalRuntimeCapabilities: vi.fn(),
    capabilitiesKnown: new Set<(capabilities: readonly string[]) => void>(),
    state,
    listeners: new Set<(state: StoreState, previous: StoreState) => void>()
  }
})

vi.mock('./runtime-rpc-subscribe', () => ({ subscribeRuntimeRpc: mocks.subscribeRuntimeRpc }))
vi.mock('./runtime-rpc-client', () => ({ callRuntimeRpc: mocks.callRuntimeRpc }))
vi.mock('./local-runtime-capabilities', () => ({
  ensureLocalRuntimeCapabilities: mocks.ensureLocalRuntimeCapabilities,
  subscribeLocalRuntimeCapabilitiesKnown: (listener: (capabilities: readonly string[]) => void) => {
    mocks.capabilitiesKnown.add(listener)
    return () => mocks.capabilitiesKnown.delete(listener)
  }
}))
vi.mock('./local-structured-chats', () => ({ localStructuredChatsInUse: async () => true }))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => mocks.state,
    subscribe: (listener: (state: StoreState, previous: StoreState) => void) => {
      mocks.listeners.add(listener)
      return () => mocks.listeners.delete(listener)
    }
  }
}))

import {
  readHostStructuredAgents,
  hostStructuredAgentsReadFailed,
  loadHostStructuredAgents,
  noteHostStructuredAgentsRevision,
  relearnHostStructuredAgents,
  resetHostStructuredAgentsForTests,
  retainHostStructuredAgents
} from './host-structured-agents'
import { installHostStructuredAgentsSync } from './host-structured-agents-sync'

const REGISTERED: RuntimeCapability[] = [
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
]
const GROK_LIST = {
  agents: [
    { agent: 'claude', capabilities: { imagePrompts: true } },
    { agent: 'grok', capabilities: { contextUsage: true, steering: 'queue' } }
  ]
}

function pairedStatus(
  runtimeId: string,
  capabilities: RuntimeCapability[]
): RuntimeEnvironmentStatus {
  return {
    status: {
      runtimeId,
      capabilities,
      rendererGraphEpoch: 0,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0
    },
    checkedAt: 1
  }
}

function setStatuses(statuses: Statuses): void {
  const previous = mocks.state
  mocks.state = { ...previous, runtimeStatusByEnvironmentId: statuses }
  mocks.listeners.forEach((listener) => listener(mocks.state, previous))
}

const agentIds = (hostId: string): string[] | undefined =>
  readHostStructuredAgents(hostId, mocks.state.runtimeStatusByEnvironmentId)?.map(
    (row) => row.agent
  )

let uninstall: (() => void) | undefined

beforeEach(() => {
  resetHostStructuredAgentsForTests()
  mocks.state = {
    runtimeStatusByEnvironmentId: new Map(),
    ensureNativeDetectedAgents: async () => []
  }
  mocks.listeners.clear()
  mocks.capabilitiesKnown.clear()
  mocks.callRuntimeRpc.mockReset().mockResolvedValue(GROK_LIST)
  mocks.ensureLocalRuntimeCapabilities.mockReset().mockResolvedValue(REGISTERED)
})

afterEach(() => {
  uninstall?.()
  uninstall = undefined
})

describe('host structured agents', () => {
  // The capability promises a renderer that reads the list; it ships only with that reader.
  it('is advertised to paired hosts, whose lists this reader serves', () => {
    expect(ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES).toContain(
      STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
    )
  })

  it("reads the local host's agents once it advertises them", async () => {
    uninstall = installHostStructuredAgentsSync()
    await vi.waitFor(() => expect(agentIds('local')).toEqual(['claude', 'grok']))
    expect(mocks.callRuntimeRpc).toHaveBeenCalledWith(
      { kind: 'local' },
      'agentSession.agents',
      {},
      {}
    )
  })

  it('never asks a host that does not advertise registered agents', async () => {
    mocks.ensureLocalRuntimeCapabilities.mockResolvedValue([
      STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
    ])
    uninstall = installHostStructuredAgentsSync()
    setStatuses(
      new Map([['env-1', pairedStatus('rt-1', [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY])]])
    )
    await Promise.resolve()
    await Promise.resolve()

    expect(mocks.callRuntimeRpc).not.toHaveBeenCalled()
    expect(agentIds('local')).toBeUndefined()
    expect(agentIds('runtime:env-1')).toBeUndefined()
  })

  it("reads a paired host's agents per runtime, and a restarted host is unlearned until it answers", async () => {
    mocks.ensureLocalRuntimeCapabilities.mockResolvedValue(null)
    uninstall = installHostStructuredAgentsSync()
    setStatuses(new Map([['env-1', pairedStatus('rt-1', REGISTERED)]]))
    await vi.waitFor(() => expect(agentIds('runtime:env-1')).toEqual(['claude', 'grok']))
    expect(mocks.callRuntimeRpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'env-1' },
      'agentSession.agents',
      {},
      { expectedEnvironmentRuntimeId: 'rt-1' }
    )

    let answer!: (value: unknown) => void
    mocks.callRuntimeRpc.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    setStatuses(new Map([['env-1', pairedStatus('rt-2', REGISTERED)]]))
    expect(agentIds('runtime:env-1')).toBeUndefined()

    answer({ agents: [{ agent: 'claude', capabilities: {} }] })
    await vi.waitFor(() => expect(agentIds('runtime:env-1')).toEqual(['claude']))
  })

  it("reads the local host's agents once its capabilities land, when startup asked too early", async () => {
    mocks.ensureLocalRuntimeCapabilities.mockResolvedValue(null)
    uninstall = installHostStructuredAgentsSync()
    await Promise.resolve()
    await Promise.resolve()
    expect(mocks.callRuntimeRpc).not.toHaveBeenCalled()

    mocks.ensureLocalRuntimeCapabilities.mockResolvedValue(REGISTERED)
    mocks.capabilitiesKnown.forEach((listener) => listener(REGISTERED))

    await vi.waitFor(() => expect(agentIds('local')).toEqual(['claude', 'grok']))
  })

  it('leaves a host unlearned when its reply is not an agent list', async () => {
    mocks.callRuntimeRpc.mockResolvedValue({ unexpected: true })
    uninstall = installHostStructuredAgentsSync()
    await vi.waitFor(() => expect(mocks.callRuntimeRpc).toHaveBeenCalled())
    await Promise.resolve()

    expect(agentIds('local')).toBeUndefined()
    expect(hostStructuredAgentsReadFailed('local', null)).toBe(true)
  })

  it('keeps a completed failure while explicitly rechecking and clears it only on a valid result', async () => {
    mocks.callRuntimeRpc.mockRejectedValueOnce(new Error('host unreachable'))
    await loadHostStructuredAgents('local', REGISTERED, null)
    expect(hostStructuredAgentsReadFailed('local', null)).toBe(true)
    const result = Promise.withResolvers<unknown>()
    mocks.callRuntimeRpc.mockReturnValueOnce(result.promise)
    const retry = loadHostStructuredAgents('local', REGISTERED, null)
    expect(hostStructuredAgentsReadFailed('local', null)).toBe(true)
    result.resolve(GROK_LIST)
    await retry
    expect(hostStructuredAgentsReadFailed('local', null)).toBe(false)
    expect(agentIds('local')).toEqual(['claude', 'grok'])
  })
})

describe('a roster revision', () => {
  it('reads the list again when it changes, and not when it repeats', async () => {
    mocks.callRuntimeRpc.mockResolvedValue(GROK_LIST)
    await loadHostStructuredAgents('local', REGISTERED, null)
    mocks.callRuntimeRpc.mockClear()

    await noteHostStructuredAgentsRevision('local', REGISTERED, null, 3)
    await noteHostStructuredAgentsRevision('local', REGISTERED, null, 3)
    await loadHostStructuredAgents('local', REGISTERED, null)

    expect(mocks.callRuntimeRpc).toHaveBeenCalledTimes(1)
  })

  it('reads once more when it changes while a read is in flight', async () => {
    let answer: (value: unknown) => void = () => undefined
    mocks.callRuntimeRpc.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    mocks.callRuntimeRpc.mockResolvedValue(GROK_LIST)
    const first = loadHostStructuredAgents('local', REGISTERED, null)
    const noted = noteHostStructuredAgentsRevision('local', REGISTERED, null, 4)
    answer(GROK_LIST)
    await Promise.all([first, noted])

    expect(mocks.callRuntimeRpc).toHaveBeenCalledTimes(2)
  })

  it('is watched on a host that runs plugin agents', async () => {
    mocks.callRuntimeRpc.mockResolvedValue(GROK_LIST)
    mocks.subscribeRuntimeRpc.mockResolvedValue({ unsubscribe: vi.fn() })
    const capabilities: RuntimeCapability[] = [
      ...REGISTERED,
      STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY,
      PLUGIN_AGENTS_RUNTIME_CAPABILITY
    ]
    mocks.state.runtimeStatusByEnvironmentId = new Map([
      ['env-1', pairedStatus('runtime-1', capabilities)]
    ])
    mocks.ensureLocalRuntimeCapabilities.mockResolvedValue(REGISTERED)

    const pairedReads = () =>
      mocks.callRuntimeRpc.mock.calls.filter(([target]) => target.kind === 'environment').length

    const stop = installHostStructuredAgentsSync()
    await vi.waitFor(() => expect(mocks.subscribeRuntimeRpc).toHaveBeenCalledOnce())
    const [target, method, , handlers] = mocks.subscribeRuntimeRpc.mock.calls[0]
    expect(target).toEqual({ kind: 'environment', environmentId: 'env-1' })
    expect(method).toBe('agentSession.subscribeAvailability')
    await vi.waitFor(() =>
      expect(
        readHostStructuredAgents('runtime:env-1', mocks.state.runtimeStatusByEnvironmentId)
      ).toBeDefined()
    )
    handlers.onEvent({ type: 'availability', agents: [], rosterRevision: 7 })

    await vi.waitFor(() => expect(pairedReads()).toBe(2))
    stop()
  })
})

describe('a failed read', () => {
  const PAIRED = 'runtime:env-1'
  const unreachable = () => mocks.callRuntimeRpc.mockRejectedValue(new Error('host unreachable'))
  const reads = () => mocks.callRuntimeRpc.mock.calls.length

  afterEach(() => {
    resetHostStructuredAgentsForTests()
    vi.useRealTimers()
  })

  it('is made again when the host announces the same revision again', async () => {
    mocks.callRuntimeRpc.mockRejectedValueOnce(new Error('host unreachable'))
    await noteHostStructuredAgentsRevision('local', REGISTERED, null, 3)
    await noteHostStructuredAgentsRevision('local', REGISTERED, null, 3)
    await noteHostStructuredAgentsRevision('local', REGISTERED, null, 3)

    expect(reads()).toBe(2)
    expect(agentIds('local')).toEqual(['claude', 'grok'])
  })

  it('is made again by itself, less often each time and at least once a minute', async () => {
    vi.useFakeTimers()
    unreachable()
    await loadHostStructuredAgents('local', REGISTERED, null)
    await vi.advanceTimersByTimeAsync(999)
    expect(reads()).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(reads()).toBe(2)
    await vi.advanceTimersByTimeAsync(1_999)
    expect(reads()).toBe(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(reads()).toBe(3)

    await vi.advanceTimersByTimeAsync(600_000)
    const before = reads()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(reads()).toBe(before + 1)

    mocks.callRuntimeRpc.mockResolvedValue(GROK_LIST)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(agentIds('local')).toEqual(['claude', 'grok'])
    const settled = reads()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(reads()).toBe(settled)
  })

  it('is never made beside a read that is already out', async () => {
    vi.useFakeTimers()
    mocks.callRuntimeRpc.mockRejectedValueOnce(new Error('host unreachable'))
    await loadHostStructuredAgents('local', REGISTERED, null)
    const answer = Promise.withResolvers<unknown>()
    mocks.callRuntimeRpc.mockReturnValueOnce(answer.promise)
    const out = loadHostStructuredAgents('local', REGISTERED, null)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(reads()).toBe(2)

    answer.resolve(GROK_LIST)
    await out
    await vi.advanceTimersByTimeAsync(600_000)
    expect(reads()).toBe(2)
  })

  it('waits for contact with a paired host, and ends with its pairing', async () => {
    vi.useFakeTimers()
    unreachable()
    setStatuses(new Map([['env-1', pairedStatus('rt-1', REGISTERED)]]))
    await loadHostStructuredAgents(PAIRED, REGISTERED, 'rt-1')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(reads()).toBe(2)

    setStatuses(new Map([['env-1', { status: null, checkedAt: 2 }]]))
    await vi.advanceTimersByTimeAsync(600_000)
    expect(reads()).toBe(2)

    setStatuses(new Map([['env-1', pairedStatus('rt-1', REGISTERED)]]))
    await loadHostStructuredAgents(PAIRED, REGISTERED, 'rt-1')
    retainHostStructuredAgents(new Set(['local']))
    await vi.advanceTimersByTimeAsync(600_000)
    expect(reads()).toBe(3)
  })

  it('is not hidden by an older list when a launch asks again', async () => {
    await loadHostStructuredAgents('local', REGISTERED, null)
    mocks.callRuntimeRpc.mockRejectedValueOnce(new Error('host unreachable'))
    await noteHostStructuredAgentsRevision('local', REGISTERED, null, 2)
    await relearnHostStructuredAgents('local', REGISTERED, undefined)
    await relearnHostStructuredAgents('local', REGISTERED, undefined)

    expect(reads()).toBe(3)
  })
})

describe('a lost roster stream', () => {
  const ANNOUNCING: RuntimeCapability[] = [
    ...REGISTERED,
    STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY,
    PLUGIN_AGENTS_RUNTIME_CAPABILITY
  ]
  const unsubscribe = vi.fn()
  const opened = () => mocks.subscribeRuntimeRpc.mock.calls.length
  const stream = () => mocks.subscribeRuntimeRpc.mock.calls.at(-1)![3]
  const announce = (rosterRevision: number) =>
    stream().onEvent({ type: 'availability', agents: [], rosterRevision })
  const passes = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  const reads = (kind: 'local' | 'environment') =>
    mocks.callRuntimeRpc.mock.calls.filter(([target]) => target.kind === kind).length
  const pair = (runtimeId: string, capabilities = ANNOUNCING) =>
    setStatuses(new Map([['env-1', pairedStatus(runtimeId, capabilities)]]))
  const loseContact = () => setStatuses(new Map([['env-1', { status: null, checkedAt: 2 }]]))

  beforeEach(() => {
    vi.useFakeTimers()
    unsubscribe.mockReset()
    mocks.subscribeRuntimeRpc.mockReset().mockResolvedValue({ unsubscribe })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  async function installLocal(): Promise<void> {
    mocks.ensureLocalRuntimeCapabilities.mockResolvedValue(ANNOUNCING)
    uninstall = installHostStructuredAgentsSync()
    await passes(0)
    announce(3)
    await passes(0)
  }

  async function installPaired(): Promise<void> {
    mocks.ensureLocalRuntimeCapabilities.mockResolvedValue(null)
    uninstall = installHostStructuredAgentsSync()
    pair('rt-1')
    await passes(0)
    announce(3)
    await passes(0)
  }

  it('is reopened on the local host, less often each time, and reads the list again once open', async () => {
    await installLocal()
    const before = reads('local')

    stream().onError(new Error('lost'))
    await passes(999)
    expect(opened()).toBe(1)
    await passes(1)
    expect(opened()).toBe(2)
    stream().onError(new Error('lost'))
    await passes(1_999)
    expect(opened()).toBe(2)
    await passes(1)
    expect(opened()).toBe(3)
    expect(reads('local')).toBe(before)

    announce(3)
    announce(3)
    await passes(0)
    expect(reads('local')).toBe(before + 1)

    stream().onError(new Error('lost'))
    await passes(1_000)
    expect(opened()).toBe(4)
  })

  it('is tried at least once a minute while the host stays connected', async () => {
    await installPaired()
    for (let loss = 0; loss < 12; loss += 1) {
      stream().onClose()
      await passes(60_000)
    }

    expect(opened()).toBe(13)
    const before = reads('environment')
    announce(3)
    await passes(0)
    expect(reads('environment')).toBe(before + 1)
  })

  it('waits for contact with a paired host before it is reopened', async () => {
    await installPaired()
    stream().onClose()
    loseContact()
    await passes(600_000)
    expect(opened()).toBe(1)

    pair('rt-1')
    await passes(0)
    expect(opened()).toBe(2)
    const before = reads('environment')
    announce(3)
    await passes(0)
    expect(reads('environment')).toBe(before + 1)
  })

  it.each([
    ['is no longer paired', () => setStatuses(new Map())],
    ['restarted without the stream', () => pair('rt-2', REGISTERED)],
    ['is no longer watched', () => uninstall?.()]
  ])('is not reopened once the host %s', async (_name, end) => {
    await installPaired()
    stream().onClose()
    end()
    await passes(600_000)

    expect(opened()).toBe(1)
  })

  it('is not opened for capabilities that land after the sync is disposed', async () => {
    const capabilities = Promise.withResolvers<RuntimeCapability[]>()
    mocks.ensureLocalRuntimeCapabilities.mockReturnValue(capabilities.promise)
    installHostStructuredAgentsSync()()
    capabilities.resolve(ANNOUNCING)
    await passes(0)

    expect(opened()).toBe(0)
  })
})
