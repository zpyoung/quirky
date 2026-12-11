import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EmulatorSessionInfo } from './emulator-types'
import type { SimulatorDevice } from './simctl-simulator-devices'
import type { ServeSimHelperProcess } from './serve-sim-helper-processes'
import type * as ServeSimExecution from './serve-sim-execution'

const {
  execServeSimCommandMock,
  hideNativeSimulatorAppMock,
  killServeSimHelperProcessesForDeviceMock,
  listSimulatorDevicesMock,
  listServeSimHelperProcessesForDeviceMock,
  shutdownSimulatorDeviceMock,
  netFetchMock,
  assertInputNotShadowedMock
} = vi.hoisted(() => ({
  assertInputNotShadowedMock: vi.fn(async (_udid: string) => {}),
  execServeSimCommandMock: vi.fn(async () => ({})),
  hideNativeSimulatorAppMock: vi.fn(async () => {}),
  killServeSimHelperProcessesForDeviceMock: vi.fn(async () => {}),
  listSimulatorDevicesMock: vi.fn(async (): Promise<SimulatorDevice[]> => []),
  listServeSimHelperProcessesForDeviceMock: vi.fn(async (): Promise<ServeSimHelperProcess[]> => []),
  shutdownSimulatorDeviceMock: vi.fn(async () => {}),
  netFetchMock: vi.fn()
}))

vi.mock('electron', () => ({ net: { fetch: netFetchMock } }))

vi.mock('./serve-sim-execution', async (importOriginal) => ({
  execServeSimCommand: execServeSimCommandMock,
  parseServeSimCommandArgs: vi.fn(() => []),
  resolveServeSimExecutable: vi.fn(() => ({ command: '/serve-sim', env: {} })),
  serveSimKillArgs: (await importOriginal<typeof ServeSimExecution>()).serveSimKillArgs,
  stripEmulatorTargetArgs: vi.fn((args: string[]) => args)
}))

vi.mock('./simctl-simulator-devices', () => ({
  ensureSimulatorBooted: vi.fn(async () => {}),
  listSimulatorDevices: listSimulatorDevicesMock,
  resolveSimulatorUdid: vi.fn(async (device: string) => device),
  shutdownSimulatorDevice: shutdownSimulatorDeviceMock
}))

vi.mock('./serve-sim-helper-processes', () => ({
  killServeSimHelperProcessesForDevice: killServeSimHelperProcessesForDeviceMock,
  listServeSimHelperProcessesForDevice: listServeSimHelperProcessesForDeviceMock
}))

vi.mock('./simulator-device-hub-input', () => ({
  assertSimulatorInputNotShadowedByDeviceHub: assertInputNotShadowedMock
}))

vi.mock('./simulator-app-visibility', () => ({
  hideNativeSimulatorApp: hideNativeSimulatorAppMock
}))

// Keep the Android backend inert in these iOS-focused tests (no host SDK, no adb I/O).
vi.mock('./android/android-sdk-host-discovery', () => ({
  discoverAndroidSdkFromHost: () => null,
  setConfiguredAndroidSdkPath: () => {}
}))

// These tests exercise the iOS backend, which is gated to macOS.
vi.mock('os', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return { ...actual, platform: () => 'darwin' }
})

import { EmulatorError } from './emulator-errors'
import { EmulatorBridge } from './emulator-bridge'
import { RuntimeEmulatorCommands } from '../runtime/quirky-runtime-emulator'

function session(deviceUdid: string): EmulatorSessionInfo {
  return {
    deviceUdid,
    streamUrl: `http://127.0.0.1:3100/${deviceUdid}`,
    wsUrl: `ws://127.0.0.1:3100/${deviceUdid}`,
    axUrl: `http://127.0.0.1:3100/${deviceUdid}/ax`,
    helperPid: 1234,
    // iOS serve-sim sessions round-trip through the registry as mjpeg.
    streamCodec: 'mjpeg'
  }
}

describe('EmulatorBridge helper ownership', () => {
  beforeEach(() => {
    assertInputNotShadowedMock.mockReset()
    execServeSimCommandMock.mockReset()
    execServeSimCommandMock.mockImplementation(async () => ({}))
    listSimulatorDevicesMock.mockReset()
    listSimulatorDevicesMock.mockImplementation(async () => [])
    killServeSimHelperProcessesForDeviceMock.mockReset()
    killServeSimHelperProcessesForDeviceMock.mockImplementation(async () => {})
    listServeSimHelperProcessesForDeviceMock.mockReset()
    listServeSimHelperProcessesForDeviceMock.mockImplementation(async () => [
      { pid: 1234, command: 'serve-sim-bin device-1' }
    ])
    hideNativeSimulatorAppMock.mockReset()
    hideNativeSimulatorAppMock.mockImplementation(async () => {})
    shutdownSimulatorDeviceMock.mockReset()
    shutdownSimulatorDeviceMock.mockImplementation(async () => {})
    netFetchMock.mockReset()
  })

  it('routes a registered explicit device without inventory and rediscovers after kill', async () => {
    const bridge = new EmulatorBridge()
    bridge.registerActiveEmulator('wt-1', session('device-1'), { managed: true })

    await bridge.tap(0.25, 0.75, { device: 'device-1' })
    expect(execServeSimCommandMock).toHaveBeenCalledWith(
      { command: '/serve-sim', env: {} },
      ['tap', '0.25', '0.75', '-d', 'device-1'],
      undefined
    )
    expect(listSimulatorDevicesMock).not.toHaveBeenCalled()

    await bridge.kill('device-1')
    expect(bridge.getActiveForWorktree('wt-1')).toBeNull()
    expect(listSimulatorDevicesMock).not.toHaveBeenCalled()
    listSimulatorDevicesMock.mockResolvedValue([
      { udid: 'device-1', name: 'iPhone', state: 'Booted', runtime: 'iOS' }
    ])
    await bridge.tap(0.5, 0.5, { device: 'device-1' })
    expect(listSimulatorDevicesMock).toHaveBeenCalledOnce()
    expect(execServeSimCommandMock).toHaveBeenLastCalledWith(
      { command: '/serve-sim', env: {} },
      ['tap', '0.5', '0.5', '-d', 'device-1'],
      undefined
    )
  })

  it('stops the previous Quirky-managed helper when a worktree switches devices', async () => {
    const bridge = new EmulatorBridge()
    bridge.registerActiveEmulator('wt-1', session('device-old'), { managed: true })

    const stoppedUdid = await bridge.stopActiveManagedForWorktree('wt-1')

    expect(stoppedUdid).toBe('device-old')
    expect(execServeSimCommandMock).toHaveBeenCalledWith(
      { command: '/serve-sim', env: {} },
      ['--kill=device-old', '-q'],
      undefined
    )
    expect(killServeSimHelperProcessesForDeviceMock).toHaveBeenCalledWith('device-old', {
      helperPid: 1234,
      includeOrphaned: false
    })
    expect(bridge.getActiveForWorktree('wt-1')).toBeNull()
  })

  it('shuts down the previous Quirky-managed device when requested', async () => {
    const bridge = new EmulatorBridge()
    bridge.registerActiveEmulator('wt-1', session('device-old'), { managed: true })

    const stoppedUdid = await bridge.stopActiveManagedForWorktree('wt-1', {
      shutdownDevice: true
    })

    expect(stoppedUdid).toBe('device-old')
    expect(execServeSimCommandMock).toHaveBeenCalledWith(
      { command: '/serve-sim', env: {} },
      ['--kill=device-old', '-q'],
      undefined
    )
    expect(killServeSimHelperProcessesForDeviceMock).toHaveBeenCalledWith('device-old', {
      helperPid: 1234,
      includeOrphaned: false
    })
    expect(shutdownSimulatorDeviceMock).toHaveBeenCalledWith('device-old')
    expect(bridge.getActiveForWorktree('wt-1')).toBeNull()
  })

  it('detaches but does not kill a terminal-started helper', async () => {
    const bridge = new EmulatorBridge()
    bridge.registerActiveEmulator('wt-1', session('device-external'))

    const stoppedUdid = await bridge.stopActiveManagedForWorktree('wt-1')

    expect(stoppedUdid).toBeNull()
    expect(execServeSimCommandMock).not.toHaveBeenCalled()
    expect(killServeSimHelperProcessesForDeviceMock).not.toHaveBeenCalled()
    expect(shutdownSimulatorDeviceMock).not.toHaveBeenCalled()
    expect(bridge.getActiveForWorktree('wt-1')).toBeNull()
  })

  it('replaces a rediscovered active helper when a worktree explicitly switches devices', async () => {
    const bridge = new EmulatorBridge()
    bridge.registerActiveEmulator('wt-1', session('device-external'))

    const stoppedUdid = await bridge.stopActiveForWorktree('wt-1', { shutdownDevice: true })

    expect(stoppedUdid).toBe('device-external')
    expect(execServeSimCommandMock).toHaveBeenCalledWith(
      { command: '/serve-sim', env: {} },
      ['--kill=device-external', '-q'],
      undefined
    )
    expect(killServeSimHelperProcessesForDeviceMock).toHaveBeenCalledWith('device-external', {
      helperPid: 1234,
      includeOrphaned: true
    })
    expect(shutdownSimulatorDeviceMock).toHaveBeenCalledWith('device-external')
    expect(bridge.getActiveForWorktree('wt-1')).toBeNull()
  })

  it('only kills Quirky-managed helpers during app shutdown cleanup', async () => {
    const bridge = new EmulatorBridge()
    bridge.registerActiveEmulator('wt-managed', session('device-managed'), { managed: true })
    bridge.registerActiveEmulator('wt-external', session('device-external'))

    await bridge.destroyAllSessions()

    expect(execServeSimCommandMock).toHaveBeenCalledTimes(1)
    expect(execServeSimCommandMock).toHaveBeenCalledWith(
      { command: '/serve-sim', env: {} },
      ['--kill=device-managed', '-q'],
      undefined
    )
    expect(killServeSimHelperProcessesForDeviceMock).toHaveBeenCalledTimes(1)
    expect(killServeSimHelperProcessesForDeviceMock).toHaveBeenCalledWith('device-managed', {
      helperPid: 1234
    })
    expect(shutdownSimulatorDeviceMock).toHaveBeenCalledWith('device-managed')
    expect(bridge.getActiveForWorktree('wt-managed')).toBeNull()
    expect(bridge.getActiveForWorktree('wt-external')).toBeNull()
  })

  it('rejects a capability the resolved backend does not support', async () => {
    const bridge = new EmulatorBridge()
    // device-1 resolves to the iOS backend, which advertises no explicit-verb caps.
    await expect(
      bridge.runCapability('install', { device: 'device-1' }, async () => 'unused')
    ).rejects.toMatchObject({ code: 'emulator_unsupported' })
  })

  it('kills the helper and shuts down the selected simulator', async () => {
    const bridge = new EmulatorBridge()
    bridge.registerActiveEmulator('wt-1', session('device-1'), { managed: true })

    const shutdownUdid = await bridge.shutdown(undefined, 'wt-1')

    expect(shutdownUdid).toBe('device-1')
    expect(execServeSimCommandMock).toHaveBeenCalledWith(
      { command: '/serve-sim', env: {} },
      ['--kill=device-1', '-q'],
      undefined
    )
    expect(killServeSimHelperProcessesForDeviceMock).toHaveBeenCalledWith('device-1', {
      helperPid: 1234,
      includeOrphaned: true
    })
    expect(shutdownSimulatorDeviceMock).toHaveBeenCalledWith('device-1')
    expect(bridge.getActiveForWorktree('wt-1')).toBeNull()
  })

  it('does not clean up a failed attach while another start claim can register the device', async () => {
    const waitForEndpointReady = vi.fn(async () => true)
    execServeSimCommandMock.mockResolvedValue({
      device: 'device-1',
      streamUrl: 'http://127.0.0.1:3102/stream.mjpeg',
      wsUrl: 'ws://127.0.0.1:3102'
    })
    const bridge = new EmulatorBridge({ waitForEndpointReady })

    const failedLease = await bridge.acquireHelperForDevice('device-1')
    const survivingLease = await bridge.acquireHelperForDevice('device-1')

    await failedLease.release({ cleanupIfUnused: true })
    bridge.registerActiveEmulator('wt-surviving', survivingLease.info, { managed: true })
    await survivingLease.release()

    expect(killServeSimHelperProcessesForDeviceMock).not.toHaveBeenCalled()
    expect(shutdownSimulatorDeviceMock).not.toHaveBeenCalled()
    expect(bridge.getActiveForWorktree('wt-surviving')).toMatchObject({
      deviceUdid: 'device-1'
    })
  })

  it('cleans up a failed attach when no start claim or registered workspace remains', async () => {
    const waitForEndpointReady = vi.fn(async () => true)
    execServeSimCommandMock.mockResolvedValue({
      device: 'device-1',
      streamUrl: 'http://127.0.0.1:3102/stream.mjpeg',
      wsUrl: 'ws://127.0.0.1:3102'
    })
    const bridge = new EmulatorBridge({ waitForEndpointReady })

    const lease = await bridge.acquireHelperForDevice('device-1')
    await lease.release({ cleanupIfUnused: true })

    expect(killServeSimHelperProcessesForDeviceMock).toHaveBeenCalledWith('device-1', {
      helperPid: undefined,
      includeOrphaned: true
    })
    expect(shutdownSimulatorDeviceMock).toHaveBeenCalledWith('device-1')
  })

  it('keeps a shared device alive when one registered workspace detaches', async () => {
    const bridge = new EmulatorBridge()
    bridge.registerActiveEmulator('wt-1', session('device-1'), { managed: true })
    bridge.registerActiveEmulator('wt-2', session('device-1'), { managed: true })

    await bridge.stopActiveManagedForWorktree('wt-1', { shutdownDevice: true })

    expect(killServeSimHelperProcessesForDeviceMock).not.toHaveBeenCalled()
    expect(shutdownSimulatorDeviceMock).not.toHaveBeenCalled()
    expect(bridge.getActiveForWorktree('wt-1')).toBeNull()
    expect(bridge.getActiveForWorktree('wt-2')).toMatchObject({ deviceUdid: 'device-1' })
  })

  it('keeps a device alive when its last registered workspace closes during another attach', async () => {
    let finishStart:
      | ((info: Awaited<ReturnType<typeof execServeSimCommandMock>>) => void)
      | undefined
    execServeSimCommandMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishStart = resolve
        })
    )
    const bridge = new EmulatorBridge({ waitForEndpointReady: vi.fn(async () => true) })
    bridge.registerActiveEmulator('wt-closing', session('device-1'), { managed: true })

    const leasePromise = bridge.acquireHelperForDevice('device-1')
    await vi.waitFor(() => expect(execServeSimCommandMock).toHaveBeenCalledOnce())
    const shutdown = bridge.shutdownActiveManagedForWorktree('wt-closing')
    await Promise.resolve()

    expect(killServeSimHelperProcessesForDeviceMock).not.toHaveBeenCalled()
    finishStart?.({
      device: 'device-1',
      streamUrl: 'http://127.0.0.1:3102/stream.mjpeg',
      wsUrl: 'ws://127.0.0.1:3102'
    })
    const lease = await leasePromise
    bridge.registerActiveEmulator('wt-attaching', lease.info, { managed: true })
    await lease.release()
    await shutdown

    expect(killServeSimHelperProcessesForDeviceMock).not.toHaveBeenCalled()
    expect(shutdownSimulatorDeviceMock).not.toHaveBeenCalled()
    expect(bridge.getActiveForWorktree('wt-attaching')).toMatchObject({ deviceUdid: 'device-1' })
  })

  it('reuses the active helper for the same requested device', async () => {
    const waitForEndpointReady = vi.fn(async () => true)
    const bridge = new EmulatorBridge({ waitForEndpointReady })
    bridge.registerActiveEmulator('wt-1', session('device-1'), { managed: true })

    const reusable = await bridge.getReusableActiveForWorktree('wt-1', 'device-1')

    expect(reusable?.deviceUdid).toBe('device-1')
    expect(waitForEndpointReady).toHaveBeenCalledWith('http://127.0.0.1:3100/device-1')
    expect(listServeSimHelperProcessesForDeviceMock).toHaveBeenCalledWith('device-1', {
      helperPid: 1234,
      includeOrphaned: false
    })
    expect(execServeSimCommandMock).not.toHaveBeenCalled()
    expect(killServeSimHelperProcessesForDeviceMock).not.toHaveBeenCalled()
    expect(shutdownSimulatorDeviceMock).not.toHaveBeenCalled()
  })

  it('does not reuse the active helper when switching devices', async () => {
    const waitForEndpointReady = vi.fn(async () => true)
    const bridge = new EmulatorBridge({ waitForEndpointReady })
    bridge.registerActiveEmulator('wt-1', session('device-1'), { managed: true })

    const reusable = await bridge.getReusableActiveForWorktree('wt-1', 'device-2')

    expect(reusable).toBeNull()
    expect(waitForEndpointReady).not.toHaveBeenCalled()
    expect(listServeSimHelperProcessesForDeviceMock).not.toHaveBeenCalled()
  })

  it('does not reuse an active helper with a stale endpoint', async () => {
    const waitForEndpointReady = vi.fn(async () => false)
    const bridge = new EmulatorBridge({ waitForEndpointReady })
    bridge.registerActiveEmulator('wt-1', session('device-1'), { managed: true })

    const reusable = await bridge.getReusableActiveForWorktree('wt-1', 'device-1')

    expect(reusable).toBeNull()
    expect(waitForEndpointReady).toHaveBeenCalledWith('http://127.0.0.1:3100/device-1')
    expect(listServeSimHelperProcessesForDeviceMock).not.toHaveBeenCalled()
  })

  it('retries once when serve-sim returns a stale stream endpoint', async () => {
    const waitForEndpointReady = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    execServeSimCommandMock.mockResolvedValue({
      device: 'device-1',
      streamUrl: 'http://127.0.0.1:3102/stream.mjpeg',
      wsUrl: 'ws://127.0.0.1:3102'
    })
    const bridge = new EmulatorBridge({ waitForEndpointReady })

    const { info } = await bridge.acquireHelperForDevice('device-1')

    expect(info.deviceUdid).toBe('device-1')
    expect(waitForEndpointReady).toHaveBeenCalledTimes(2)
    expect(execServeSimCommandMock).toHaveBeenNthCalledWith(
      1,
      { command: '/serve-sim', env: {} },
      ['--detach', '-q', 'device-1'],
      { json: true }
    )
    expect(execServeSimCommandMock).toHaveBeenNthCalledWith(
      2,
      { command: '/serve-sim', env: {} },
      ['--kill=device-1', '-q'],
      undefined
    )
    expect(killServeSimHelperProcessesForDeviceMock).toHaveBeenCalledWith('device-1', {
      helperPid: undefined,
      includeOrphaned: true
    })
    expect(listServeSimHelperProcessesForDeviceMock).toHaveBeenCalledWith('device-1', {
      helperPid: undefined,
      includeOrphaned: true
    })
    expect(execServeSimCommandMock).toHaveBeenNthCalledWith(
      3,
      { command: '/serve-sim', env: {} },
      ['--detach', '-q', 'device-1'],
      { json: true }
    )
    expect(hideNativeSimulatorAppMock).toHaveBeenCalledTimes(1)
  })

  it('rejects detach results whose stream endpoint never becomes reachable', async () => {
    const waitForEndpointReady = vi.fn(async () => false)
    execServeSimCommandMock.mockResolvedValue({
      device: 'device-1',
      streamUrl: 'http://127.0.0.1:3102/stream.mjpeg',
      wsUrl: 'ws://127.0.0.1:3102'
    })
    const bridge = new EmulatorBridge({ waitForEndpointReady })

    await expect(bridge.acquireHelperForDevice('device-1')).rejects.toMatchObject({
      code: 'emulator_helper_failed'
    })

    expect(waitForEndpointReady).toHaveBeenCalledTimes(2)
    expect(execServeSimCommandMock).toHaveBeenCalledWith(
      { command: '/serve-sim', env: {} },
      ['--kill=device-1', '-q'],
      undefined
    )
    expect(killServeSimHelperProcessesForDeviceMock).toHaveBeenCalledTimes(2)
    expect(listServeSimHelperProcessesForDeviceMock).not.toHaveBeenCalled()
    expect(hideNativeSimulatorAppMock).not.toHaveBeenCalled()
  })

  it('rejects stale reachable endpoints when no exact serve-sim helper is alive', async () => {
    const waitForEndpointReady = vi.fn(async () => true)
    listServeSimHelperProcessesForDeviceMock.mockResolvedValue([])
    execServeSimCommandMock.mockResolvedValue({
      device: 'device-1',
      streamUrl: 'http://127.0.0.1:3102/stream.mjpeg',
      wsUrl: 'ws://127.0.0.1:3102'
    })
    const bridge = new EmulatorBridge({ waitForEndpointReady })

    await expect(bridge.acquireHelperForDevice('device-1')).rejects.toMatchObject({
      code: 'emulator_helper_failed'
    })

    expect(waitForEndpointReady).toHaveBeenCalledTimes(2)
    expect(listServeSimHelperProcessesForDeviceMock).toHaveBeenCalledTimes(2)
    expect(killServeSimHelperProcessesForDeviceMock).toHaveBeenCalledTimes(2)
  })
})

describe('RuntimeEmulatorCommands attach lifecycle', () => {
  beforeEach(() => {
    execServeSimCommandMock.mockReset()
    execServeSimCommandMock.mockImplementation(async () => ({}))
    killServeSimHelperProcessesForDeviceMock.mockReset()
    killServeSimHelperProcessesForDeviceMock.mockImplementation(async () => {})
    listServeSimHelperProcessesForDeviceMock.mockReset()
    listServeSimHelperProcessesForDeviceMock.mockImplementation(async () => [
      { pid: 1234, command: 'serve-sim-bin device-1' }
    ])
    hideNativeSimulatorAppMock.mockReset()
    hideNativeSimulatorAppMock.mockImplementation(async () => {})
    shutdownSimulatorDeviceMock.mockReset()
    shutdownSimulatorDeviceMock.mockImplementation(async () => {})
    netFetchMock.mockReset()
  })

  it('reads iOS accessibility from the active worktree session', async () => {
    const tree = [{ type: 'Application', children: [] }]
    netFetchMock.mockResolvedValue(new Response(JSON.stringify(tree), { status: 200 }))
    const bridge = new EmulatorBridge()
    bridge.registerActiveEmulator('wt-1', session('device-1'), { managed: true })
    const commands = new RuntimeEmulatorCommands({
      getEmulatorBridge: () => bridge,
      resolveEmulatorWorkspaceId: vi.fn(async () => 'wt-1'),
      resolveEmulatorCleanupWorkspaceId: vi.fn(async () => 'wt-1'),
      getAuthoritativeWindow: () => ({ webContents: { send: vi.fn() } }) as never,
      getSettings: () => ({
        mobileEmulatorEnabled: true,
        mobileEmulatorDefaultDeviceUdid: null
      })
    })

    // Routing test: normalization is covered in serve-sim-ax-normalization.test.ts.
    await expect(commands.emulatorAx({ worktree: 'wt-1' })).resolves.toMatchObject([
      { type: 'Application' }
    ])
    expect(netFetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:3100/device-1/ax',
      expect.any(Object)
    )
  })

  it('reads iOS accessibility from an attached device without a worktree', async () => {
    const tree = [{ type: 'Application', children: [] }]
    netFetchMock.mockResolvedValue(new Response(JSON.stringify(tree), { status: 200 }))
    listSimulatorDevicesMock.mockResolvedValue([
      {
        name: 'iPhone attached',
        udid: 'device-1',
        state: 'Booted',
        runtime: 'iOS 26.0'
      }
    ])
    const bridge = new EmulatorBridge()
    bridge.registerActiveEmulator('wt-1', session('device-1'), { managed: true })
    const commands = new RuntimeEmulatorCommands({
      getEmulatorBridge: () => bridge,
      resolveEmulatorWorkspaceId: vi.fn(async () => 'wt-1'),
      resolveEmulatorCleanupWorkspaceId: vi.fn(async () => 'wt-1'),
      getAuthoritativeWindow: () => ({ webContents: { send: vi.fn() } }) as never,
      getSettings: () => ({
        mobileEmulatorEnabled: true,
        mobileEmulatorDefaultDeviceUdid: null
      })
    })

    await expect(commands.emulatorAx({ device: 'device-1' })).resolves.toMatchObject([
      { type: 'Application' }
    ])
    expect(netFetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:3100/device-1/ax',
      expect.any(Object)
    )
  })

  it('reads ax for an explicit device when the worktree has no active session', async () => {
    const tree = [{ type: 'Application', children: [] }]
    netFetchMock.mockResolvedValue(new Response(JSON.stringify(tree), { status: 200 }))
    listSimulatorDevicesMock.mockResolvedValue([
      {
        name: 'iPhone elsewhere',
        udid: 'device-1',
        state: 'Booted',
        runtime: 'iOS 26.0'
      }
    ])
    const bridge = new EmulatorBridge()
    // The session lives under another worktree; the CLI still resolves the
    // caller's cwd worktree, which has nothing attached.
    bridge.registerActiveEmulator('wt-other', session('device-1'), { managed: true })
    const commands = new RuntimeEmulatorCommands({
      getEmulatorBridge: () => bridge,
      resolveEmulatorWorkspaceId: vi.fn(async () => 'wt-1'),
      resolveEmulatorCleanupWorkspaceId: vi.fn(async () => 'wt-1'),
      getAuthoritativeWindow: () => ({ webContents: { send: vi.fn() } }) as never,
      getSettings: () => ({
        mobileEmulatorEnabled: true,
        mobileEmulatorDefaultDeviceUdid: null
      })
    })

    await expect(
      commands.emulatorAx({ device: 'device-1', worktree: 'wt-1' })
    ).resolves.toMatchObject([{ type: 'Application' }])
    expect(netFetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:3100/device-1/ax',
      expect.any(Object)
    )
  })

  it('reports when the requested iOS device differs from the active session', async () => {
    listSimulatorDevicesMock.mockResolvedValue([
      {
        name: 'iPhone requested',
        udid: 'device-requested',
        state: 'Booted',
        runtime: 'iOS 26.0'
      }
    ])
    const bridge = new EmulatorBridge()
    bridge.registerActiveEmulator('wt-1', session('device-active'), { managed: true })
    const commands = new RuntimeEmulatorCommands({
      getEmulatorBridge: () => bridge,
      resolveEmulatorWorkspaceId: vi.fn(async () => 'wt-1'),
      resolveEmulatorCleanupWorkspaceId: vi.fn(async () => 'wt-1'),
      getAuthoritativeWindow: () => ({ webContents: { send: vi.fn() } }) as never,
      getSettings: () => ({
        mobileEmulatorEnabled: true,
        mobileEmulatorDefaultDeviceUdid: null
      })
    })

    await expect(
      commands.emulatorAx({ device: 'device-requested', worktree: 'wt-1' })
    ).rejects.toMatchObject({
      code: 'emulator_no_active',
      message: expect.stringContaining('active: device-active')
    })
    expect(netFetchMock).not.toHaveBeenCalled()
  })

  it('lists only the selected worktree sessions, across backends, and every session for all', async () => {
    const bridge = new EmulatorBridge()
    listSimulatorDevicesMock.mockResolvedValueOnce([
      { name: 'iPhone', udid: 'device-1', state: 'Booted', runtime: 'iOS' }
    ])
    bridge.registerActiveEmulator('wt-ios', session('device-1'), { managed: true })
    bridge.registerActiveEmulator(
      'wt-android',
      { ...session('emulator-5554'), backend: 'android', streamCodec: 'h264' },
      { managed: true }
    )
    const commands = new RuntimeEmulatorCommands({
      getEmulatorBridge: () => bridge,
      resolveEmulatorWorkspaceId: vi.fn(async (selector: string) => selector.replace('id:', '')),
      resolveEmulatorCleanupWorkspaceId: vi.fn(async (selector: string) => selector),
      getAuthoritativeWindow: () => ({ webContents: { send: vi.fn() } }) as never,
      getSettings: () => ({ mobileEmulatorEnabled: true, mobileEmulatorDefaultDeviceUdid: null })
    })

    await expect(commands.emulatorList({ worktree: 'id:wt-android' })).resolves.toEqual({
      sessions: [
        expect.objectContaining({
          worktreeId: 'wt-android',
          backend: 'android',
          deviceUdid: 'emulator-5554'
        })
      ]
    })
    await expect(commands.emulatorList({ worktree: 'id:wt-none' })).resolves.toEqual({
      sessions: []
    })
    const all = (await commands.emulatorList({})).sessions.map((row) => row.worktreeId)
    expect(all.sort()).toEqual(['wt-android', 'wt-ios'])
  })

  it('removes stopped iOS and absent Android sessions, including shared worktree rows', async () => {
    listSimulatorDevicesMock.mockResolvedValueOnce([
      { name: 'Stopped iPhone', udid: 'stopped', state: 'Shutdown', runtime: 'iOS' },
      { name: 'Booting iPhone', udid: 'booting', state: 'Booting', runtime: 'iOS' }
    ])
    const bridge = new EmulatorBridge()
    const android = bridge.listBackends().find(({ kind }) => kind === 'android')!
    vi.spyOn(android, 'listPresentDeviceIds').mockResolvedValue(new Set(['emulator-5556']))
    bridge.registerActiveEmulator('wt-ios', session('stopped'), { managed: true })
    bridge.registerActiveEmulator('wt-ios-shared', session('stopped'), { managed: true })
    bridge.registerActiveEmulator('wt-ios-booting', session('booting'))
    bridge.registerActiveEmulator('wt-android', {
      ...session('emulator-5554'),
      backend: 'android'
    })
    bridge.registerActiveEmulator('wt-android-present', {
      ...session('emulator-5556'),
      backend: 'android'
    })

    const remaining = await bridge.listActiveSessions()
    expect(remaining.map(({ worktreeId }) => worktreeId)).toEqual([
      'wt-ios-booting',
      'wt-android-present'
    ])
    expect(bridge.getActiveForWorktree('wt-ios-shared')).toBeNull()
    expect(bridge.getActiveForWorktree('wt-android')).toBeNull()
    expect(shutdownSimulatorDeviceMock).not.toHaveBeenCalled()
  })

  it('keeps sessions on census failure and does not prune a replacement registered during a census', async () => {
    listSimulatorDevicesMock.mockRejectedValueOnce(new Error('simctl unavailable'))
    const bridge = new EmulatorBridge()
    bridge.registerActiveEmulator('wt-ios', session('device-1'))
    expect(await bridge.listActiveSessions('wt-ios')).toHaveLength(1)

    const census = Promise.withResolvers<SimulatorDevice[]>()
    listSimulatorDevicesMock.mockReturnValueOnce(census.promise)
    const listing = bridge.listActiveSessions('wt-ios')
    bridge.registerActiveEmulator('wt-ios', { ...session('device-1'), helperPid: 5678 })
    census.resolve([])
    expect(await listing).toEqual([expect.objectContaining({ helperPid: 5678 })])
  })

  it('heals a session registered without an axUrl by deriving it from the stream url', async () => {
    const tree = [{ type: 'Application', children: [] }]
    netFetchMock.mockResolvedValue(new Response(JSON.stringify(tree), { status: 200 }))
    const bridge = new EmulatorBridge()
    // No axUrl on the registered session (e.g. reattach path predating derivation).
    bridge.registerActiveEmulator(
      'wt-1',
      {
        deviceUdid: 'device-1',
        streamUrl: 'http://127.0.0.1:3100/helper/device-1/stream.mjpeg',
        wsUrl: 'ws://127.0.0.1:3100/helper/device-1/ws',
        streamCodec: 'mjpeg'
      },
      { managed: true }
    )
    const commands = new RuntimeEmulatorCommands({
      getEmulatorBridge: () => bridge,
      resolveEmulatorWorkspaceId: vi.fn(async () => 'wt-1'),
      resolveEmulatorCleanupWorkspaceId: vi.fn(async () => 'wt-1'),
      getAuthoritativeWindow: () => ({ webContents: { send: vi.fn() } }) as never,
      getSettings: () => ({
        mobileEmulatorEnabled: true,
        mobileEmulatorDefaultDeviceUdid: null
      })
    })

    await expect(commands.emulatorAx({ worktree: 'wt-1' })).resolves.toMatchObject([
      { type: 'Application' }
    ])
    expect(netFetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:3100/helper/device-1/ax',
      expect.any(Object)
    )
  })

  it('does not fabricate an /ax endpoint from a non-mjpeg stream url', async () => {
    const bridge = new EmulatorBridge()
    bridge.registerActiveEmulator(
      'wt-1',
      {
        deviceUdid: 'device-1',
        streamUrl: 'http://127.0.0.1:3100/helper/device-1/stream.h264',
        wsUrl: 'ws://127.0.0.1:3100/helper/device-1/ws',
        streamCodec: 'mjpeg'
      },
      { managed: true }
    )
    const commands = new RuntimeEmulatorCommands({
      getEmulatorBridge: () => bridge,
      resolveEmulatorWorkspaceId: vi.fn(async () => 'wt-1'),
      resolveEmulatorCleanupWorkspaceId: vi.fn(async () => 'wt-1'),
      getAuthoritativeWindow: () => ({ webContents: { send: vi.fn() } }) as never,
      getSettings: () => ({
        mobileEmulatorEnabled: true,
        mobileEmulatorDefaultDeviceUdid: null
      })
    })

    await expect(commands.emulatorAx({ worktree: 'wt-1' })).rejects.toMatchObject({
      code: 'emulator_no_active'
    })
    expect(netFetchMock).not.toHaveBeenCalled()
  })

  it('reconnects to an existing active helper instead of replacing it', async () => {
    const send = vi.fn()
    const waitForEndpointReady = vi.fn(async () => true)
    const bridge = new EmulatorBridge({ waitForEndpointReady })
    const active: EmulatorSessionInfo = { ...session('device-1'), backend: 'ios' }
    bridge.registerActiveEmulator('wt-1', active, { managed: true })
    const commands = new RuntimeEmulatorCommands({
      getEmulatorBridge: () => bridge,
      resolveEmulatorWorkspaceId: vi.fn(async () => 'wt-1'),
      resolveEmulatorCleanupWorkspaceId: vi.fn(async () => 'wt-1'),
      getAuthoritativeWindow: () => ({ webContents: { send } }) as never,
      getSettings: () => ({
        mobileEmulatorEnabled: true,
        mobileEmulatorDefaultDeviceUdid: null
      })
    })

    const res = await commands.emulatorAttach({ device: 'device-1', worktree: 'wt-1' })

    expect(res).toEqual({ attached: true, info: active })
    expect(execServeSimCommandMock).not.toHaveBeenCalled()
    expect(killServeSimHelperProcessesForDeviceMock).not.toHaveBeenCalled()
    expect(shutdownSimulatorDeviceMock).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledWith('ui:emulatorAutoAttach', {
      worktreeId: 'wt-1',
      info: active
    })
  })

  it('checks pane input against Device Hub only for an active iOS session', async () => {
    const bridge = new EmulatorBridge()
    bridge.registerActiveEmulator('wt-ios', session('device-1'), { managed: true })
    bridge.registerActiveEmulator('wt-android', session('emulator-5554'), {
      managed: true,
      backend: 'android'
    })
    const commands = new RuntimeEmulatorCommands({
      getEmulatorBridge: () => bridge,
      resolveEmulatorWorkspaceId: vi.fn(async (worktree: string) => worktree),
      resolveEmulatorCleanupWorkspaceId: vi.fn(async (worktree: string) => worktree),
      getAuthoritativeWindow: () => ({ webContents: { send: vi.fn() } }) as never,
      getSettings: () => ({ mobileEmulatorEnabled: true, mobileEmulatorDefaultDeviceUdid: null })
    })
    assertInputNotShadowedMock.mockRejectedValueOnce(
      new EmulatorError('emulator_input_blocked', 'Device Hub has taken over input')
    )

    await expect(commands.emulatorCheckInput({ worktree: 'wt-ios' })).rejects.toMatchObject({
      code: 'emulator_input_blocked'
    })
    await expect(commands.emulatorCheckInput({ worktree: 'wt-android' })).resolves.toEqual({
      ok: true
    })
    expect(assertInputNotShadowedMock.mock.calls).toEqual([['device-1']])
  })

  it('keeps the live workspace device when reopened without a device', async () => {
    listSimulatorDevicesMock.mockImplementation(async () => [
      {
        udid: 'iphone-1',
        name: 'iPhone 16',
        state: 'Shutdown',
        runtime: 'iOS 18.0',
        isAvailable: true
      }
    ])
    const bridge = new EmulatorBridge({ waitForEndpointReady: vi.fn(async () => true) })
    bridge.registerActiveEmulator('wt-1', session('device-1'), { managed: true })
    const commands = new RuntimeEmulatorCommands({
      getEmulatorBridge: () => bridge,
      resolveEmulatorWorkspaceId: vi.fn(async () => 'wt-1'),
      resolveEmulatorCleanupWorkspaceId: vi.fn(async () => 'wt-1'),
      getAuthoritativeWindow: () => ({ webContents: { send: vi.fn() } }) as never,
      getSettings: () => ({
        mobileEmulatorEnabled: true,
        mobileEmulatorDefaultDeviceUdid: 'iphone-1'
      })
    })

    await expect(commands.emulatorAttach({ worktree: 'wt-1' })).resolves.toEqual({
      attached: true,
      info: { ...session('device-1'), backend: 'ios' }
    })
    expect(execServeSimCommandMock).not.toHaveBeenCalled()
    expect(bridge.getActiveForWorktree('wt-1')?.deviceUdid).toBe('device-1')
  })

  it('rejects attach when mobile emulator is disabled', async () => {
    const bridge = new EmulatorBridge()
    const commands = new RuntimeEmulatorCommands({
      getEmulatorBridge: () => bridge,
      resolveEmulatorWorkspaceId: vi.fn(async () => 'wt-1'),
      resolveEmulatorCleanupWorkspaceId: vi.fn(async () => 'wt-1'),
      getAuthoritativeWindow: () => ({ webContents: { send: vi.fn() } }) as never,
      getSettings: () => ({
        mobileEmulatorEnabled: false,
        mobileEmulatorDefaultDeviceUdid: null
      })
    })

    await expect(
      commands.emulatorAttach({ device: 'device-1', worktree: 'wt-1' })
    ).rejects.toMatchObject({ code: 'emulator_disabled' })
    expect(execServeSimCommandMock).not.toHaveBeenCalled()
  })

  it('uses the configured default device when attach omits a device', async () => {
    const waitForEndpointReady = vi.fn(async () => true)
    execServeSimCommandMock.mockResolvedValue({
      device: 'device-default',
      streamUrl: 'http://127.0.0.1:3102/stream.mjpeg',
      wsUrl: 'ws://127.0.0.1:3102'
    })
    const bridge = new EmulatorBridge({ waitForEndpointReady })
    const commands = new RuntimeEmulatorCommands({
      getEmulatorBridge: () => bridge,
      resolveEmulatorWorkspaceId: vi.fn(async () => 'wt-1'),
      resolveEmulatorCleanupWorkspaceId: vi.fn(async () => 'wt-1'),
      getAuthoritativeWindow: () => ({ webContents: { send: vi.fn() } }) as never,
      getSettings: () => ({
        mobileEmulatorEnabled: true,
        mobileEmulatorDefaultDeviceUdid: 'device-default'
      })
    })

    const res = await commands.emulatorAttach({ worktree: 'wt-1' })

    expect(res.info?.deviceUdid).toBe('device-default')
    expect(execServeSimCommandMock).toHaveBeenCalledWith(
      { command: '/serve-sim', env: {} },
      ['--detach', '-q', 'device-default'],
      { json: true }
    )
  })

  it('auto-selects an available iPhone when no device or default is provided', async () => {
    const waitForEndpointReady = vi.fn(async () => true)
    listSimulatorDevicesMock.mockResolvedValue([
      {
        name: 'iPad Pro',
        udid: 'device-ipad',
        state: 'Shutdown',
        runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-18-0'
      },
      {
        name: 'iPhone 17 Pro',
        udid: 'device-iphone',
        state: 'Shutdown',
        runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-18-0'
      }
    ])
    execServeSimCommandMock.mockResolvedValue({
      device: 'device-iphone',
      streamUrl: 'http://127.0.0.1:3102/stream.mjpeg',
      wsUrl: 'ws://127.0.0.1:3102'
    })
    const bridge = new EmulatorBridge({ waitForEndpointReady })
    const commands = new RuntimeEmulatorCommands({
      getEmulatorBridge: () => bridge,
      resolveEmulatorWorkspaceId: vi.fn(async () => 'wt-1'),
      resolveEmulatorCleanupWorkspaceId: vi.fn(async () => 'wt-1'),
      getAuthoritativeWindow: () => ({ webContents: { send: vi.fn() } }) as never,
      getSettings: () => ({
        mobileEmulatorEnabled: true,
        mobileEmulatorDefaultDeviceUdid: null
      })
    })

    const res = await commands.emulatorAttach({ worktree: 'wt-1' })

    expect(res.info?.deviceUdid).toBe('device-iphone')
    expect(execServeSimCommandMock).toHaveBeenCalledWith(
      { command: '/serve-sim', env: {} },
      ['--detach', '-q', 'device-iphone'],
      { json: true }
    )
  })
})
