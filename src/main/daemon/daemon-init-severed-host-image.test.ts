import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  daemonInit,
  expectDegradedProvider,
  forkNextDaemonChild,
  inventoryClient,
  liveSessions,
  queueSpawnerResult,
  startDaemonLauncher,
  useDaemonInitLifecycle
} from './daemon-init-launch-fixture'

const {
  forkMock,
  checkDaemonHealthMock,
  getDaemonLaunchIdentityMock,
  killStaleDaemonMock,
  daemonClientMock,
  localFallbackProvider,
  importFresh
} = daemonInit

const hostImage = vi.hoisted(() => {
  const state: { verdict: 'intact' | 'severed' | 'unknown' | 'not-ephemeral'; pid: number } = {
    verdict: 'not-ephemeral',
    pid: 4288
  }
  return state
})

vi.mock('./daemon-host-image', () => ({
  inspectDaemonHostImage: () => ({
    verdict: hostImage.verdict,
    pid: hostImage.pid,
    linuxStartTicks: '777',
    bootId: 'boot-1'
  })
}))

const SEVERED = {
  verdict: 'severed',
  pid: 4288,
  linuxStartTicks: '777',
  bootId: 'boot-1'
} as const

function mockDaemonWithLiveSessions(count: number): void {
  daemonClientMock.mockImplementation(function MockDaemonClient() {
    return inventoryClient(liveSessions(count))
  })
}

/** Starts with a quarantined daemon already noted and preserved by the spawner. */
async function initQuarantined() {
  const mod = await importFresh()
  const state = await import('./daemon-host-image-state')
  state.noteSeveredDaemon(SEVERED)
  queueSpawnerResult('severed', {
    mode: 'degraded-new-pty-fallback',
    quarantine: 'host-image-severed'
  })
  await mod.initDaemonPtyProvider()
  checkDaemonHealthMock.mockResolvedValue('healthy')
  return { state, provider: await expectDegradedProvider(mod) }
}

describe('daemon-init: a daemon whose AppImage files are gone', () => {
  useDaemonInitLifecycle()

  beforeEach(() => {
    hostImage.verdict = 'severed'
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(async () => {
    hostImage.verdict = 'not-ephemeral'
    hostImage.pid = 4288
    ;(await import('./daemon-host-image-state')).clearSeveredDaemon()
  })

  it('keeps a busy daemon from another mount but quarantines it from fresh terminals', async () => {
    const { launch } = await startDaemonLauncher()
    // A previous mount always reads as a different app path; that branch would adopt it normally.
    getDaemonLaunchIdentityMock.mockReturnValueOnce('mismatch')
    mockDaemonWithLiveSessions(2)

    const handle = await launch()

    expect(handle.mode).toBe('degraded-new-pty-fallback')
    expect(handle.quarantine).toBe('host-image-severed')
    expect(forkMock).not.toHaveBeenCalled()
    expect(killStaleDaemonMock).not.toHaveBeenCalled()
    const state = await import('./daemon-host-image-state')
    expect(state.getSeveredDaemon()).toEqual({
      pid: 4288,
      linuxStartTicks: '777',
      bootId: 'boot-1'
    })
    handle.releaseAdoptionLease?.()
  })

  it('replaces an idle daemon whose AppImage files are gone', async () => {
    const { launch } = await startDaemonLauncher()
    forkNextDaemonChild()

    await launch()

    expect(forkMock).toHaveBeenCalledTimes(1)
  })

  it('quarantines a daemon kept by the failed-health branch too', async () => {
    const { launch } = await startDaemonLauncher()
    checkDaemonHealthMock.mockResolvedValueOnce('unresponsive')
    mockDaemonWithLiveSessions(1)

    const handle = await launch()

    expect(handle.quarantine).toBe('host-image-severed')
    expect(handle.mode).toBe('degraded-new-pty-fallback')
    expect(forkMock).not.toHaveBeenCalled()
    handle.releaseAdoptionLease?.()
  })

  it('leaves intact and non-AppImage daemons on the existing adoption policy', async () => {
    hostImage.verdict = 'intact'
    const { launch } = await startDaemonLauncher()
    mockDaemonWithLiveSessions(1)

    const handle = await launch()

    expect(handle.mode).toBeUndefined()
    expect(handle.quarantine).toBeUndefined()
    handle.releaseAdoptionLease?.()
  })

  it('never re-admits fresh terminals to a quarantined daemon on a healthy check', async () => {
    const { provider } = await initQuarantined()

    await expect(provider.recoverFreshSpawnRouting()).resolves.toBe(false)
    const result = await provider.spawn({ cols: 80, rows: 24 })
    expect(result.id).toBe('local-fallback-pty')
    expect(localFallbackProvider.spawn).toHaveBeenCalled()
  })

  it('lets fresh terminals back once a new daemon incarnation owns the endpoint', async () => {
    const { state, provider } = await initQuarantined()

    // The severed daemon crashed and its adapter respawned a new one at the endpoint.
    hostImage.verdict = 'intact'
    hostImage.pid = 9000

    await expect(provider.recoverFreshSpawnRouting()).resolves.toBe(true)
    expect(state.getSeveredDaemon()).toBeNull()
  })
})
