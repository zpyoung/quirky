import { describe, expect, it, vi } from 'vitest'
import {
  daemonInit,
  expectDegradedProvider,
  queueSpawnerResult,
  useDaemonInitLifecycle
} from './daemon-init-launch-fixture'

const {
  isPackagedMock,
  probeSocketExistsMock,
  readFileSyncMock,
  unlinkSyncMock,
  checkDaemonHealthMock,
  parseDaemonPidFileMock,
  spawnerInstances,
  ensureRunningOverrides,
  adoptionLeaseReleases,
  lifecycleLeaseErrors,
  disconnectOnlyErrors,
  routerSubscriptionError,
  adapterInstances,
  listProcessesControl,
  getLocalPtyProviderMock,
  localFallbackProvider,
  setLocalPtyProviderMock,
  rebindLocalProviderListenersMock,
  importFresh,
  mockOnlyDaemonSocketAlive
} = daemonInit

function legacyUnlinks(extensions: string[]) {
  return unlinkSyncMock.mock.calls.filter(
    ([path]) => typeof path === 'string' && extensions.some((ext) => path.includes(ext))
  )
}

describe('daemon-init: installing the daemon provider', () => {
  useDaemonInitLifecycle()

  it('re-binds listeners after the first daemon provider is installed', async () => {
    const mod = await importFresh()
    await mod.initDaemonPtyProvider()

    expect(setLocalPtyProviderMock).toHaveBeenCalledTimes(1)
    expect(rebindLocalProviderListenersMock).toHaveBeenCalledTimes(1)
    expect(rebindLocalProviderListenersMock.mock.invocationCallOrder[0]).toBeGreaterThan(
      setLocalPtyProviderMock.mock.invocationCallOrder[0]
    )
    expect(adapterInstances[0].establishLifecycleLease).toHaveBeenCalledOnce()
    expect(adapterInstances[0].establishLifecycleLease.mock.invocationCallOrder[0]).toBeLessThan(
      setLocalPtyProviderMock.mock.invocationCallOrder[0]
    )
    expect(adoptionLeaseReleases[0]).toHaveBeenCalledOnce()
    expect(adapterInstances[0].options.packagedAppVersion).toBeNull()
    expect(adapterInstances[0].establishLifecycleLease.mock.invocationCallOrder[0]).toBeLessThan(
      adoptionLeaseReleases[0].mock.invocationCallOrder[0]
    )
  })

  it.each<{
    name: string
    packaged: boolean
    optIn: boolean
    version: string | null
  }>([
    {
      name: 'passes the packaged app version to runtime stale-bundle retirement',
      packaged: true,
      optIn: false,
      version: process.platform === 'darwin' ? '1.2.3' : null
    },
    {
      name: 'passes the app version on every platform when the launch policy opts in',
      packaged: true,
      optIn: true,
      version: '1.2.3'
    },
    {
      name: 'never recycles an unpackaged daemon even when the policy opts in',
      packaged: false,
      optIn: true,
      version: null
    }
  ])('$name', async ({ packaged, optIn, version }) => {
    const mod = await importFresh()
    isPackagedMock.mockReturnValue(packaged)

    // No policy at all without the opt-in, so the launcher's own default is what gets exercised.
    const policy = optIn ? { recycleStaleDaemonOnEveryPlatform: true } : undefined
    await mod.initDaemonPtyProvider(undefined, policy)

    expect(spawnerInstances[0].staleDaemonRecycleVersion).toBe(version)
    expect(adapterInstances[0].options.packagedAppVersion).toBe(version)
  })

  it('uses daemon-owned idle retirement when a fresh launch fails permanent adoption', async () => {
    const mod = await importFresh()
    queueSpawnerResult('launched')
    lifecycleLeaseErrors.push(new Error('lease identity mismatch'))

    await expect(mod.initDaemonPtyProvider()).rejects.toThrow('lease identity mismatch')

    expect(adoptionLeaseReleases[0]).toHaveBeenCalledOnce()
    expect(adapterInstances[0].disconnectOnly).toHaveBeenCalledOnce()
    expect(adapterInstances[0].dispose).not.toHaveBeenCalled()
    expect(spawnerInstances[0].shutdown).not.toHaveBeenCalled()
    expect(adapterInstances[0].establishLifecycleLease.mock.invocationCallOrder[0]).toBeLessThan(
      adoptionLeaseReleases[0].mock.invocationCallOrder[0]
    )
    expect(setLocalPtyProviderMock).not.toHaveBeenCalled()
  })

  it('does not install a late daemon provider after startup fallback aborts the init attempt', async () => {
    const mod = await importFresh()
    let resolveEnsureRunning!: (value: { socketPath: string; tokenPath: string }) => void
    ensureRunningOverrides.push(
      () =>
        new Promise((resolve) => {
          resolveEnsureRunning = resolve
        })
    )
    const abortController = new AbortController()

    const started = mod.initDaemonPtyProvider(abortController.signal)
    await Promise.resolve()

    expect(spawnerInstances).toHaveLength(1)
    expect(spawnerInstances[0].ensureRunning).toHaveBeenCalledTimes(1)

    abortController.abort()
    resolveEnsureRunning({
      socketPath: '/fake/socket-late',
      tokenPath: '/fake/token-late'
    })
    await started

    expect(adapterInstances).toHaveLength(1)
    expect(adapterInstances[0].disconnectOnly).toHaveBeenCalledOnce()
    expect(adapterInstances[0].establishLifecycleLease).not.toHaveBeenCalled()
    expect(setLocalPtyProviderMock).not.toHaveBeenCalled()
    expect(rebindLocalProviderListenersMock).not.toHaveBeenCalled()
    expect(mod.getDaemonProvider()).toBeNull()
  })

  it('disconnects uninstalled adapter leases when startup aborts during legacy discovery', async () => {
    const mod = await importFresh()
    probeSocketExistsMock.mockImplementation((p) => p?.endsWith('daemon-v9.sock') ?? false)
    mockOnlyDaemonSocketAlive('daemon-v9.sock')
    let resolveDiscovery!: (sessions: { sessionId: string }[]) => void
    const discovery = new Promise<{ sessionId: string }[]>((resolve) => {
      resolveDiscovery = resolve
    })
    listProcessesControl.current = () => discovery
    const abortController = new AbortController()

    const started = mod.initDaemonPtyProvider(abortController.signal)
    await vi.waitFor(() => {
      expect(adapterInstances.some((instance) => instance.protocolVersion === 9)).toBe(true)
      expect(
        adapterInstances.some((instance) => instance.listProcesses.mock.calls.length > 0)
      ).toBe(true)
    })
    abortController.abort()
    resolveDiscovery([])
    await started

    expect(adapterInstances).toHaveLength(2)
    expect(adapterInstances[0].disconnectOnly).toHaveBeenCalledOnce()
    expect(adapterInstances[1].disconnectOnly).toHaveBeenCalledOnce()
    expect(setLocalPtyProviderMock).not.toHaveBeenCalled()
    expect(mod.getDaemonProvider()).toBeNull()
  })

  it('retains every adapter cleanup failure when legacy router setup aborts', async () => {
    const mod = await importFresh()
    probeSocketExistsMock.mockImplementation(
      (path?: string) => path?.endsWith('daemon-v9.sock') ?? false
    )
    mockOnlyDaemonSocketAlive('daemon-v9.sock')
    const discoveryError = new Error('router subscription failed')
    const currentCleanupError = new Error('current cleanup failed')
    const legacyCleanupError = new Error('legacy cleanup failed')
    routerSubscriptionError.current = discoveryError
    disconnectOnlyErrors.push(currentCleanupError, legacyCleanupError)

    const error = await mod.initDaemonPtyProvider().catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(AggregateError)
    const topLevelErrors = (error as AggregateError).errors
    expect(topLevelErrors[0]).toBe(discoveryError)
    expect(topLevelErrors[1]).toBeInstanceOf(AggregateError)
    expect((topLevelErrors[1] as AggregateError).errors).toEqual([
      legacyCleanupError,
      currentCleanupError
    ])
    expect(adapterInstances[0].disconnectOnly).toHaveBeenCalledOnce()
    expect(adapterInstances[1].disconnectOnly).toHaveBeenCalledOnce()
  })

  it('routes fresh PTYs to the local fallback when a preserved daemon cannot spawn new PTYs', async () => {
    const mod = await importFresh()
    queueSpawnerResult('degraded', { mode: 'degraded-new-pty-fallback' })

    await mod.initDaemonPtyProvider()

    const provider = await expectDegradedProvider(mod)
    expect(getLocalPtyProviderMock).toHaveBeenCalledOnce()
    expect(setLocalPtyProviderMock).toHaveBeenCalledWith(provider)

    const result = await provider.spawn({ cols: 80, rows: 24 })

    expect(result.id).toBe('local-fallback-pty')
    expect(localFallbackProvider.spawn).toHaveBeenCalledWith({
      cols: 80,
      rows: 24
    })
    expect(adapterInstances[0].listProcesses).toHaveBeenCalled()
  })

  it('answers daemonOwnsFreshPersistentPtys honestly for each installed provider', async () => {
    // What quirkyd publishes as `canRecoverPersistentLocalPtys` and as the readiness health
    // verdict. Answering true under degraded routing would advertise recovery for terminals
    // that die with the runtime process.
    const mod = await importFresh()
    expect(mod.daemonOwnsFreshPersistentPtys()).toBe(false)

    await mod.initDaemonPtyProvider()
    expect(mod.daemonOwnsFreshPersistentPtys()).toBe(true)

    const degraded = await importFresh()
    queueSpawnerResult('degraded', { mode: 'degraded-new-pty-fallback' })
    await degraded.initDaemonPtyProvider()
    await expectDegradedProvider(degraded)
    expect(degraded.daemonOwnsFreshPersistentPtys()).toBe(false)
  })

  it('rechecks the preserved daemon endpoint before recovering fresh-spawn routing', async () => {
    const mod = await importFresh()
    queueSpawnerResult('degraded', { mode: 'degraded-new-pty-fallback' })
    await mod.initDaemonPtyProvider()
    checkDaemonHealthMock.mockClear()

    const degradedProvider = await expectDegradedProvider(mod)

    await expect(degradedProvider.recoverFreshSpawnRouting()).resolves.toBe(true)
    expect(checkDaemonHealthMock).toHaveBeenCalledWith(
      '/fake/degraded-socket',
      '/fake/degraded-token'
    )
    expect(degradedProvider.routesFreshSpawnsToLocalProvider).toBeUndefined()
  })

  it('keeps legacy daemon pid/token files when the probe fails but the pid-file process is alive', async () => {
    // Why: deleting a live legacy daemon's token file makes its sessions permanently unadoptable.
    const mod = await importFresh()
    readFileSyncMock.mockReturnValue('{"pid":123}')
    // process.pid is guaranteed alive, so the liveness probe succeeds.
    parseDaemonPidFileMock.mockReturnValue({
      pid: process.pid,
      startedAtMs: null
    })

    await mod.initDaemonPtyProvider()

    expect(legacyUnlinks(['.token', '.pid'])).toEqual([])
  })

  it('cleans up legacy daemon pid/token files when the probe fails and the process is gone', async () => {
    const mod = await importFresh()
    readFileSyncMock.mockReturnValue('{"pid":123}')
    // Why: spy process.kill to force a deterministic ESRCH instead of relying on an unallocated real pid.
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw new Error('ESRCH')
    })
    parseDaemonPidFileMock.mockReturnValue({ pid: 999_999, startedAtMs: null })

    await mod.initDaemonPtyProvider()

    expect(legacyUnlinks(['.token']).length).toBeGreaterThan(0)
  })
})
