import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExecutionHostId } from '../../../shared/execution-host'
import { ISSUE_WORKFLOWS_RUNTIME_CAPABILITY } from '../../../shared/issues/workflows/workflow-capability'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/protocol-version'
import type { RuntimeHostStatusSnapshot } from '../../../shared/runtime-host-status'
import type { RuntimeRpcResponse } from '../../../shared/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../shared/runtime-types'
import { installLocalModuleCapabilities } from './local-modules-capabilities'

type FocusState = {
  activeWorkspaceExecutionHostId: ExecutionHostId | null
  activeWorktreeId: string | null
  settings: { activeRuntimeEnvironmentId: string | null } | null
  runtimeEnvironments: { id: string; pairingRevision: number }[]
}

type Check = (required: readonly string[], chatOverride: boolean) => Promise<void>
const REQUIRED = [ISSUE_WORKFLOWS_RUNTIME_CAPABILITY]

const store = vi.hoisted(() => {
  let state: FocusState = {
    activeWorkspaceExecutionHostId: null,
    activeWorktreeId: null,
    settings: null,
    runtimeEnvironments: []
  }
  const listeners = new Set<(next: FocusState, previous: FocusState) => void>()
  return {
    getState: () => state,
    subscribe(listener: (next: FocusState, previous: FocusState) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    setState(change: Partial<FocusState>) {
      const previous = state
      state = { ...state, ...change }
      for (const listener of listeners) {
        listener(state, previous)
      }
    }
  }
})
vi.mock('../store', () => ({ useAppStore: store }))

function answer(
  runtimeId: string,
  capabilities?: RuntimeStatus['capabilities'],
  runtimeProtocolVersion: number = RUNTIME_PROTOCOL_VERSION
): RuntimeRpcResponse<RuntimeStatus> {
  return {
    id: 'status.get',
    ok: true,
    _meta: { runtimeId },
    result: {
      runtimeId,
      runtimeProtocolVersion,
      rendererGraphEpoch: 0,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0,
      capabilities
    }
  }
}

const disposers: (() => void)[] = []

function launch(options: { bridged?: boolean; startupEnvironmentId?: string } = {}) {
  const checks: Check[] = []
  const snapshots = new Set<(snapshot: RuntimeHostStatusSnapshot) => void>()
  const localCall = vi.fn(async () => answer('installed', REQUIRED))
  const remoteCall = vi.fn(async () => answer('older-remote'))
  const getSettings = vi.fn(async () => ({
    activeRuntimeEnvironmentId: options.startupEnvironmentId
  }))
  vi.stubGlobal('window', {
    api: {
      localModules: options.bridged === false ? undefined : {},
      runtime: { call: localCall },
      runtimeEnvironments: {
        call: remoteCall,
        onStatusChanged(listener: (snapshot: RuntimeHostStatusSnapshot) => void) {
          snapshots.add(listener)
          return () => snapshots.delete(listener)
        }
      },
      settings: { get: getSettings }
    }
  })
  disposers.push(installLocalModuleCapabilities({ setCapabilities: (check) => checks.push(check) }))
  return {
    checks,
    localCall,
    remoteCall,
    getSettings,
    check(required: readonly string[]) {
      const check = checks.at(-1)
      if (!check) {
        throw new Error('No capability check registered')
      }
      return check(required, false)
    },
    publish(snapshot: RuntimeHostStatusSnapshot) {
      for (const listener of snapshots) {
        listener(snapshot)
      }
    }
  }
}

beforeEach(() => {
  store.setState({
    activeWorkspaceExecutionHostId: null,
    activeWorktreeId: null,
    settings: { activeRuntimeEnvironmentId: null },
    runtimeEnvironments: []
  })
})

afterEach(() => {
  for (const dispose of disposers.splice(0)) {
    dispose()
  }
  vi.unstubAllGlobals()
})

describe('local module capability negotiation', () => {
  it('leaves an older runtime usable without requirements, but blocks capability-dependent activation there', async () => {
    store.setState({
      activeWorkspaceExecutionHostId: 'runtime:old',
      activeWorktreeId: 'worktree-1',
      runtimeEnvironments: [{ id: 'old', pairingRevision: 12 }]
    })
    const window = launch()

    await expect(window.check([])).resolves.toBeUndefined()
    expect(window.remoteCall).not.toHaveBeenCalled()
    await expect(window.check(REQUIRED)).rejects.toThrow(
      `Missing local module capabilities on runtime old: ${REQUIRED[0]}`
    )
    expect(window.localCall).not.toHaveBeenCalled()
    expect(window.remoteCall).toHaveBeenCalledWith({
      selector: 'old',
      method: 'status.get',
      params: undefined,
      timeoutMs: expect.any(Number),
      expectedEnvironmentPairingRevision: 12,
      expectedEnvironmentRuntimeId: undefined
    })

    store.setState({ activeWorktreeId: null, activeWorkspaceExecutionHostId: null })
    expect(window.checks).toHaveLength(2)
    await expect(window.check(REQUIRED)).resolves.toBeUndefined()
    expect(window.localCall).toHaveBeenCalledWith({ method: 'status.get', params: undefined })
  })

  it('does not activate against a protocol-incompatible peer that advertises the name', async () => {
    store.setState({ settings: { activeRuntimeEnvironmentId: 'legacy' } })
    const window = launch()
    window.remoteCall.mockResolvedValueOnce(answer('legacy', REQUIRED, 0))

    await expect(window.check(REQUIRED)).rejects.toThrow('The selected Quirky server is too old')
  })

  it('reads the persisted target before the renderer settings have hydrated', async () => {
    store.setState({ settings: null })
    const window = launch({ startupEnvironmentId: 'old' })

    await expect(window.check(REQUIRED)).rejects.toThrow('runtime old')
    expect(window.localCall).not.toHaveBeenCalled()
    expect(window.getSettings).toHaveBeenCalledOnce()
  })

  it('does not treat a late answer from the previous target as permission for the new target', async () => {
    store.setState({ settings: { activeRuntimeEnvironmentId: 'capable' } })
    const window = launch()
    const oldAnswer = Promise.withResolvers<RuntimeRpcResponse<RuntimeStatus>>()
    window.remoteCall.mockReturnValueOnce(oldAnswer.promise)
    const pending = window.check(REQUIRED)

    store.setState({ settings: { activeRuntimeEnvironmentId: 'old' } })
    oldAnswer.resolve(answer('capable', REQUIRED))

    await expect(pending).rejects.toThrow('selected runtime changed')
    expect(window.checks).toHaveLength(2)
    await expect(window.check(REQUIRED)).rejects.toThrow('runtime old')
  })

  it('rejects a stale successful local answer after switching to an older remote host', async () => {
    const window = launch()
    const localAnswer = Promise.withResolvers()
    // SAFETY: infers unknown; this controlled promise only ever resolves with answer()
    window.localCall.mockReturnValueOnce(localAnswer.promise as never)
    const pending = window.check(REQUIRED)
    store.setState({
      activeWorkspaceExecutionHostId: 'runtime:old',
      activeWorktreeId: 'worktree-1',
      runtimeEnvironments: [{ id: 'old', pairingRevision: 12 }]
    })
    localAnswer.resolve(answer('installed', REQUIRED))
    await expect(pending).rejects.toThrow('selected runtime changed')
    expect(window.checks).toHaveLength(2)
    await expect(window.check(REQUIRED)).rejects.toThrow('runtime old')
    expect(window.remoteCall).toHaveBeenCalledWith({
      selector: 'old',
      method: 'status.get',
      params: undefined,
      timeoutMs: expect.any(Number),
      expectedEnvironmentPairingRevision: 12,
      expectedEnvironmentRuntimeId: undefined
    })
  })

  it('revalidates a replaced runtime under the same saved target without looping on heartbeats', async () => {
    store.setState({
      settings: { activeRuntimeEnvironmentId: 'saved' },
      runtimeEnvironments: [{ id: 'saved', pairingRevision: 12 }]
    })
    const window = launch()
    const previous = answer('previous', REQUIRED)
    const replacement = answer('replacement')
    if (!previous.ok || !replacement.ok) {
      throw new Error('Expected successful status fixtures')
    }
    const snapshot: RuntimeHostStatusSnapshot = {
      environmentId: 'saved',
      pairingRevision: 12,
      sequence: 1,
      checkedAt: 1,
      status: previous.result,
      verification: 'verified',
      transport: 'ready'
    }
    window.publish(snapshot)
    window.remoteCall.mockResolvedValueOnce(previous)
    await expect(window.check(REQUIRED)).resolves.toBeUndefined()
    window.publish({ ...snapshot, checkedAt: 2, sequence: 2 })
    expect(window.checks).toHaveLength(1)

    window.publish({ ...snapshot, status: replacement.result, checkedAt: 3, sequence: 3 })
    expect(window.checks).toHaveLength(2)
    window.remoteCall.mockResolvedValueOnce(replacement)
    await expect(window.check(REQUIRED)).rejects.toThrow('Missing local module capabilities')
  })

  it('does not register or dial from a stock or paired web window', () => {
    const stock = launch({ bridged: false })
    vi.stubGlobal('__QUIRKY_WEB_CLIENT__', true)
    const web = launch()

    expect(stock.checks).toHaveLength(0)
    expect(web.checks).toHaveLength(0)
    expect(web.remoteCall).not.toHaveBeenCalled()
    expect(web.localCall).not.toHaveBeenCalled()
  })
})
