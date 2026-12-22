import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildStoreState } from './ipc-events-agent-status-store-test-fixtures'
import {
  mountAgentStatusBridge,
  mountIpcEvents
} from './ipc-events-agent-status-window-test-fixtures'
import { buildSshAuthorityReconciliationHarness } from './ipc-events-ssh-authority-test-fixtures'

function connectedState(
  targetId: string,
  providerEpoch: string | null,
  connectionGeneration: number | undefined
) {
  return {
    targetId,
    status: 'connected' as const,
    error: null,
    reconnectAttempt: 0,
    providerEpoch,
    connectionGeneration
  }
}

function portForward(id: string, targetId: string, localPort: number, remotePort: number) {
  return {
    id,
    targetId,
    localPort,
    remoteHost: '127.0.0.1',
    remotePort,
    status: 'active' as const
  }
}

function detectedPortFor(port: number, pid: number) {
  return { port, pid, processName: 'python', command: `python -m http.server ${port}` }
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

describe('useIpcEvents agent status and SSH authority', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.unstubAllGlobals()
  })

  it('retires the exact sleeping record after adopted or exited legacy worker recovery', async () => {
    const clearSleepingAgentSession = vi.fn()
    const bridge = await mountAgentStatusBridge(buildStoreState({ clearSleepingAgentSession }))

    bridge.recover({ paneKey: 'tab-adopted:leaf-adopted', resolution: 'adopted' })
    expect(clearSleepingAgentSession).toHaveBeenCalledWith('tab-adopted:leaf-adopted')

    clearSleepingAgentSession.mockClear()
    bridge.recover({ paneKey: 'tab-exited:leaf-exited', resolution: 'exited' })
    expect(clearSleepingAgentSession).toHaveBeenCalledWith('tab-exited:leaf-exited')
  })

  const latestAuthority = { providerEpoch: 'epoch-current', connectionGeneration: 7 }

  it.each([
    { name: 'generation', partialAuthority: { providerEpoch: 'epoch-current' } },
    { name: 'provider epoch', partialAuthority: { connectionGeneration: 7 } }
  ])('fills a same-watermark partial SSH authority missing its $name', async (row) => {
    const harness = buildSshAuthorityReconciliationHarness({
      partialAuthority: row.partialAuthority,
      latestAuthority
    })
    // The harness stubs `window` itself, so hand its SSH channels on to the mount.
    await mountIpcEvents({ getState: () => harness.storeState }, { ssh: window.api.ssh })

    harness.emitPartialState()

    await vi.waitFor(() => {
      expect(harness.setSshConnectionState).toHaveBeenCalledTimes(2)
    })
    expect(harness.getState).toHaveBeenCalledOnce()
    expect(harness.storedState()).toEqual({
      targetId: 'target-reconciliation',
      status: 'connected',
      error: null,
      reconnectAttempt: 0,
      ...latestAuthority
    })
  })

  it.each([
    { name: 'provider epoch', partialAuthority: { providerEpoch: 'epoch-conflict' } },
    { name: 'generation', partialAuthority: { connectionGeneration: 6 } }
  ])('rejects a reconciliation reply that conflicts with the present $name', async (row) => {
    const harness = buildSshAuthorityReconciliationHarness({
      partialAuthority: row.partialAuthority,
      latestAuthority
    })
    await mountIpcEvents({ getState: () => harness.storeState }, { ssh: window.api.ssh })

    harness.emitPartialState()

    await vi.waitFor(() => {
      expect(harness.getState).toHaveBeenCalledOnce()
    })
    await Promise.resolve()
    expect(harness.setSshConnectionState).toHaveBeenCalledOnce()
    expect(harness.storedState()).toEqual(
      expect.objectContaining({ targetId: 'target-reconciliation', ...row.partialAuthority })
    )
  })

  it('does not let initial SSH port snapshots overwrite newer push events', async () => {
    const targetId = 'target-ports'
    const secondTargetId = 'target-ports-second'
    const rejectingTargetId = 'target-ports-rejecting'
    const partialTargetId = 'target-ports-partial'
    const reconciledPartialState = connectedState(partialTargetId, 'epoch-ports-partial', 4)
    const states: Record<string, unknown> = {
      [targetId]: connectedState(targetId, 'epoch-ports', 3),
      [secondTargetId]: connectedState(secondTargetId, 'epoch-ports-second', 3),
      [rejectingTargetId]: connectedState(rejectingTargetId, 'epoch-ports-rejecting', 3)
    }
    const liveForward = portForward('forward-live', targetId, 17860, 7860)
    const secondForward = portForward('forward-second', secondTargetId, 17861, 7861)
    const rejectingForward = portForward('forward-rejecting-target', rejectingTargetId, 17862, 7862)
    const partialForward = portForward('forward-partial-target', partialTargetId, 17863, 7863)
    const detectedPort = detectedPortFor(7860, 42)
    const secondDetectedPort = detectedPortFor(7861, 43)
    const forwards = deferred<[]>()
    const detected = deferred<(typeof detectedPort)[]>()
    const secondForwards = deferred<(typeof secondForward)[]>()
    const secondDetected = deferred<[]>()
    const forwardSnapshots: Record<string, Promise<unknown>> = {
      [targetId]: forwards.promise,
      [secondTargetId]: secondForwards.promise,
      [rejectingTargetId]: Promise.resolve([rejectingForward]),
      [partialTargetId]: Promise.resolve([partialForward])
    }
    const listPortForwards = vi.fn((args: { targetId: string }) => forwardSnapshots[args.targetId])
    const listDetectedPorts = vi.fn((args: { targetId: string }) => {
      if (args.targetId === rejectingTargetId) {
        return Promise.reject(new Error('detected snapshot unavailable'))
      }
      if (args.targetId === partialTargetId) {
        return Promise.resolve([])
      }
      return args.targetId === targetId ? detected.promise : secondDetected.promise
    })
    let forwardListener:
      | ((data: { targetId: string; forwards: (typeof liveForward)[] }) => void)
      | undefined
    let detectedListener:
      | ((data: { targetId: string; ports: (typeof detectedPort)[] }) => void)
      | undefined
    const setPortForwards = vi.fn()
    const setDetectedPorts = vi.fn()
    const callsFor = (spy: typeof setPortForwards, id: string): unknown[][] =>
      spy.mock.calls.filter(([requestedTargetId]) => requestedTargetId === id)
    const sshConnectionStates = new Map<string, unknown>()
    const targets = [
      { id: rejectingTargetId, label: 'Rejecting Ports Target' },
      { id: partialTargetId, label: 'Partial Ports Target' },
      { id: targetId, label: 'Ports Target' },
      { id: secondTargetId, label: 'Second Ports Target' }
    ]
    const storeState = buildStoreState({
      sshTargetLabels: new Map(targets.map((target) => [target.id, target.label])),
      sshConnectionStates,
      setSshConnectionState: (nextTargetId: string, state: unknown) => {
        sshConnectionStates.set(nextTargetId, state)
      },
      setPortForwards,
      setDetectedPorts,
      setUnrestoredPortForwards: vi.fn(),
      setSshTargetsMetadata: vi.fn(),
      setRemovedSshTargetLabels: vi.fn(),
      fetchRuntimeEnvironmentRepos: vi.fn(async () => []),
      fetchWorktreeLineage: vi.fn(async () => undefined),
      clearRemoteDetectedAgents: vi.fn(),
      clearRemovedSshTargetState: vi.fn()
    })
    let partialTargetStateCalls = 0

    await mountIpcEvents(
      { getState: () => storeState },
      {
        ssh: {
          listTargets: () => Promise.resolve(targets),
          getState: (args: { targetId: string }) => {
            if (args.targetId !== partialTargetId) {
              return Promise.resolve(states[args.targetId])
            }
            partialTargetStateCalls += 1
            return Promise.resolve(
              partialTargetStateCalls === 1
                ? connectedState(partialTargetId, null, undefined)
                : reconciledPartialState
            )
          },
          listPortForwards,
          listDetectedPorts,
          onPortForwardsChanged: (listener: typeof forwardListener) => {
            forwardListener = listener
            return () => {}
          },
          onDetectedPortsChanged: (listener: typeof detectedListener) => {
            detectedListener = listener
            return () => {}
          }
        }
      }
    )

    await vi.waitFor(() => {
      expect(forwardListener).toBeTypeOf('function')
      expect(detectedListener).toBeTypeOf('function')
      expect(partialTargetStateCalls).toBe(2)
      expect(sshConnectionStates.get(partialTargetId)).toEqual(reconciledPartialState)
      expect(listPortForwards).toHaveBeenCalledTimes(4)
      expect(listDetectedPorts).toHaveBeenCalledTimes(4)
      expect(callsFor(setPortForwards, rejectingTargetId)).toEqual([
        [rejectingTargetId, [rejectingForward]]
      ])
      expect(callsFor(setPortForwards, partialTargetId)).toEqual([
        [partialTargetId, [partialForward]]
      ])
    })
    forwardListener?.({ targetId, forwards: [liveForward] })
    forwards.resolve([])
    detected.resolve([detectedPort])

    await vi.waitFor(() => {
      expect(callsFor(setPortForwards, targetId)).toEqual([[targetId, [liveForward]]])
      expect(callsFor(setDetectedPorts, targetId)).toEqual([[targetId, [detectedPort]]])
      expect(listPortForwards).toHaveBeenCalledTimes(4)
      expect(listDetectedPorts).toHaveBeenCalledTimes(4)
    })
    forwardListener?.({ targetId, forwards: [liveForward] })
    detectedListener?.({ targetId: secondTargetId, ports: [secondDetectedPort] })
    secondForwards.resolve([secondForward])
    secondDetected.resolve([])

    await vi.waitFor(() => {
      expect(callsFor(setPortForwards, secondTargetId)).toEqual([[secondTargetId, [secondForward]]])
      expect(callsFor(setDetectedPorts, secondTargetId)).toEqual([
        [secondTargetId, [secondDetectedPort]]
      ])
    })
  })
})
