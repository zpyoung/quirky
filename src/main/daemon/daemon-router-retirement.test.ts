import { expect, it, vi } from 'vitest'
import { DaemonRouterRetirement } from './daemon-router-retirement'
import { isDaemonTerminalAdmissionClosed } from './daemon-installed-admission-fence'
import { createAdapter } from './daemon-pty-router-test-fixture'
import { PROTOCOL_VERSION } from './types'

it.each(['inventory', 'protocol', 'spawn', 'live'] as const)(
  'does not reopen admission on a %s retry after partial retirement',
  async (failure) => {
    const current = createAdapter('current', [], undefined, PROTOCOL_VERSION)
    const legacy = createAdapter('legacy', [], undefined, PROTOCOL_VERSION)
    let adapters = [current, legacy]
    const retirement = new DaemonRouterRetirement(() => adapters)
    vi.mocked(legacy.requestIdleRetirement).mockResolvedValueOnce({
      state: 'busy',
      liveSessions: 0
    })
    await expect(retirement.requestIdleRetirement()).resolves.toEqual({ state: 'unverifiable' })
    expect(retirement.admissionClosed).toBe(true)
    if (failure === 'inventory') {
      vi.mocked(current.countLiveSessions).mockRejectedValueOnce(new Error('lost connection'))
    } else if (failure === 'protocol') {
      adapters = [createAdapter('old', [], undefined, 23)]
    } else if (failure === 'spawn') {
      retirement.spawnInFlight = 1
    } else {
      adapters = [createAdapter('live', ['existing'], undefined, PROTOCOL_VERSION)]
    }
    expect(await retirement.requestIdleRetirement()).not.toHaveProperty('admissionReopened')
    expect(retirement.admissionClosed).toBe(true)
  }
)

it('does not reopen when every native result is busy without reopening proof', async () => {
  const current = createAdapter('current', [], undefined, PROTOCOL_VERSION)
  vi.mocked(current.requestIdleRetirement).mockResolvedValue({ state: 'busy', liveSessions: 0 })
  const retirement = new DaemonRouterRetirement(() => [current])
  await expect(retirement.requestIdleRetirement()).resolves.toEqual({ state: 'unverifiable' })
  expect(retirement.admissionClosed).toBe(true)
})

it('keeps the fence through a lost native reply and failed retry inventory', async () => {
  const current = createAdapter('current', [], undefined, PROTOCOL_VERSION)
  vi.mocked(current.requestIdleRetirement).mockRejectedValueOnce(new Error('lost stop reply'))
  const retirement = new DaemonRouterRetirement(() => [current])
  await expect(retirement.requestIdleRetirement()).rejects.toThrow('lost stop reply')
  vi.mocked(current.countLiveSessions).mockRejectedValueOnce(new Error('lost connection'))
  await expect(retirement.requestIdleRetirement()).resolves.toEqual({ state: 'unverifiable' })
  expect(retirement.admissionClosed).toBe(true)
})

it('releases a fence left by an incomplete retirement, but never one that retired', async () => {
  const current = createAdapter('current', [], undefined, PROTOCOL_VERSION)
  vi.mocked(current.requestIdleRetirement).mockResolvedValueOnce({ state: 'busy', liveSessions: 0 })
  const retirement = new DaemonRouterRetirement(() => [current])
  await expect(retirement.requestIdleRetirement()).resolves.toEqual({ state: 'unverifiable' })
  expect(retirement.admissionClosed).toBe(true)
  retirement.releaseFence()
  expect(retirement.admissionClosed).toBe(false)
  expect(current.releaseIdleRetirementFence).toHaveBeenCalledOnce()

  await expect(retirement.requestIdleRetirement()).resolves.toEqual({ state: 'retiring' })
  retirement.releaseFence()
  expect(retirement.admissionClosed).toBe(true)
})

it('leaves every generation serving when only a legacy relay holds uncollected output', async () => {
  const current = createAdapter('current', [], undefined, PROTOCOL_VERSION + 1)
  const legacy = createAdapter('legacy', [], undefined, PROTOCOL_VERSION)
  vi.mocked(legacy.countLiveSessions).mockResolvedValue(1)
  const retirement = new DaemonRouterRetirement(() => [current, legacy])

  await expect(retirement.requestIdleRetirement()).resolves.toEqual({
    state: 'busy',
    liveSessions: 1,
    admissionReopened: true
  })
  expect(current.requestIdleRetirement).not.toHaveBeenCalled()
  expect(legacy.requestIdleRetirement).not.toHaveBeenCalled()
})

it('reports the router fence as closed admission while its census is still pending', async () => {
  const { DaemonPtyRouter } = await import('./daemon-pty-router')
  const { installDaemonProvider } = await import('./daemon-provider-state')
  const current = createAdapter('current', [], undefined, PROTOCOL_VERSION)
  const census = Promise.withResolvers<number>()
  vi.mocked(current.countLiveSessions).mockReturnValueOnce(census.promise)
  const router = new DaemonPtyRouter({ current, legacy: [] })
  installDaemonProvider(null, router)

  const retiring = router.requestIdleRetirement()
  expect(current.isIdleRetirementAdmissionClosed()).toBe(false)
  expect(isDaemonTerminalAdmissionClosed()).toBe(true)
  census.resolve(0)
  await retiring
})
