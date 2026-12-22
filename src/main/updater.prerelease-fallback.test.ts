import { describe, expect, it, vi } from 'vitest'
import {
  checkedRecently,
  expectFeed,
  expectRetryAfterOneHour,
  genericFeed,
  MISSING_MANIFEST,
  offering,
  scriptChecks,
  sentStatuses,
  startUpdater,
  tagFeed,
  UNREACHABLE_MESSAGE,
  updaterMocks,
  useUpdaterDefaults,
  waitForChecks,
  type CheckStep
} from './updater-suite-fixture'

const { appMock, autoUpdaterMock, fetchNewerReleaseTagsMock } = updaterMocks

const missing = new Error(MISSING_MANIFEST)
const UNREACHABLE = { state: 'error', message: UNREACHABLE_MESSAGE, userInitiated: true }
const NOT_AVAILABLE = { state: 'not-available', userInitiated: true }
const anyError = expect.objectContaining({ state: 'error' })
const rawError = expect.objectContaining({ state: 'error', message: MISSING_MANIFEST })

const manifestError = { event: 'error', payload: missing } as const
const errorThenHang: CheckStep = { emit: manifestError, returns: 'hang' }
const errorThenReject: CheckStep = { emit: manifestError, returns: missing }
const rejectOnly: CheckStep = { checking: false, returns: missing }
const notAvailable: CheckStep = { emit: { event: 'update-not-available' } }
const hang: CheckStep = { returns: 'hang' }

function onReleaseCandidate(version = '1.3.51-rc.6'): void {
  appMock.getVersion.mockReturnValue(version)
  fetchNewerReleaseTagsMock.mockResolvedValue(['v1.3.51-rc.7', 'v1.3.51-rc.6'])
}

function useFrozenClock(): void {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-04-03T12:00:00Z'))
}

describe('updater prerelease fallback after a missing manifest', () => {
  useUpdaterDefaults()

  it('retries a prerelease check once against the previous feed tag when the manifest is missing', async () => {
    onReleaseCandidate()
    scriptChecks(errorThenReject, notAvailable)
    const { send, checkForUpdatesFromMenu } = await startUpdater(checkedRecently)
    checkForUpdatesFromMenu()

    await vi.waitFor(() => {
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(2)
      expect(autoUpdaterMock.setFeedURL).toHaveBeenCalledWith(genericFeed(tagFeed('v1.3.51-rc.7')))
      expectFeed(tagFeed('v1.3.51-rc.6'))
    })

    expect(sentStatuses(send)).toContainEqual(NOT_AVAILABLE)
    expect(sentStatuses(send)).not.toContainEqual(anyError)
  })

  it('surfaces a promise-only prerelease fallback failure after the primary error event', async () => {
    onReleaseCandidate()
    scriptChecks(errorThenHang, { returns: missing })
    const { send, checkForUpdatesFromMenu } = await startUpdater(checkedRecently)
    checkForUpdatesFromMenu()

    await vi.waitFor(() => {
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(2)
      expect(sentStatuses(send)).toContainEqual(UNREACHABLE)
    })
  })

  it('allows the short background retry to launch after a promise-only prerelease fallback failure', async () => {
    useFrozenClock()
    onReleaseCandidate()
    scriptChecks(errorThenHang, rejectOnly, { checking: false, returns: 'hang' })
    const { send } = await startUpdater({ getLastUpdateCheckAt: () => null })

    await vi.waitFor(() => {
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(2)
      expect(sentStatuses(send)).toContainEqual({ state: 'idle' })
    })
    await expectRetryAfterOneHour(2)
  })

  it('does not let user-initiated promise-only fallback failures taint the next background check', async () => {
    let lastUpdateCheckAt = Date.now()
    onReleaseCandidate()
    scriptChecks(errorThenHang, rejectOnly, notAvailable)
    const { send, checkForUpdatesFromMenu } = await startUpdater({
      getLastUpdateCheckAt: () => lastUpdateCheckAt
    })
    checkForUpdatesFromMenu()
    await vi.waitFor(() => {
      expect(sentStatuses(send)).toContainEqual(UNREACHABLE)
    })

    send.mockClear()
    lastUpdateCheckAt = Date.now() - 25 * 60 * 60 * 1000
    appMock.emit('browser-window-focus')

    await vi.waitFor(() => {
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(3)
      expect(sentStatuses(send)).toContainEqual({ state: 'not-available' })
      expect(sentStatuses(send)).not.toContainEqual({ state: 'checking', userInitiated: true })
      expect(sentStatuses(send)).not.toContainEqual(NOT_AVAILABLE)
    })
  })

  it('preserves user-initiated state for delayed prerelease fallback not-available', async () => {
    vi.useFakeTimers()
    onReleaseCandidate()
    scriptChecks(errorThenReject, {
      checking: false,
      emit: { event: 'update-not-available', after: 10 }
    })
    const { send, checkForUpdatesFromMenu } = await startUpdater(checkedRecently)
    checkForUpdatesFromMenu()
    await waitForChecks(2)
    await vi.advanceTimersByTimeAsync(10)

    expect(sentStatuses(send)).toContainEqual(NOT_AVAILABLE)
  })

  it('ignores a delayed primary error after a promise-launched prerelease fallback', async () => {
    useFrozenClock()
    onReleaseCandidate()
    scriptChecks(
      { emit: { ...manifestError, after: 10 }, returns: missing },
      { emit: { event: 'update-not-available', after: 20 } },
      hang
    )
    const setLastUpdateCheckAt = vi.fn()
    const { send } = await startUpdater({
      getLastUpdateCheckAt: () => null,
      setLastUpdateCheckAt
    })
    await waitForChecks(2)
    await vi.advanceTimersByTimeAsync(30)

    expect(sentStatuses(send)).toContainEqual({ state: 'not-available' })
    expect(sentStatuses(send)).not.toContainEqual(anyError)
    expect(setLastUpdateCheckAt).not.toHaveBeenCalled()
    await expectRetryAfterOneHour(2)
  })

  it('handles an event-only fallback error after a promise-only primary failure', async () => {
    onReleaseCandidate()
    // Distinct instances with one message: suppression must not pair them by text alone.
    scriptChecks(
      { returns: new Error(MISSING_MANIFEST) },
      { emit: { event: 'error', payload: new Error(MISSING_MANIFEST) }, returns: 'hang' }
    )
    const { send, checkForUpdatesFromMenu } = await startUpdater(checkedRecently)
    checkForUpdatesFromMenu()

    await vi.waitFor(() => {
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(2)
      expect(sentStatuses(send).at(-1)).toEqual(UNREACHABLE)
    })
  })

  it('suppresses a delayed background fallback error after the fallback promise handled it', async () => {
    useFrozenClock()
    onReleaseCandidate()
    scriptChecks(errorThenHang, { emit: { ...manifestError, after: 10 }, returns: missing }, hang)
    const { send } = await startUpdater({ getLastUpdateCheckAt: () => null })
    await vi.waitFor(() => {
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(2)
      expect(sentStatuses(send)).toContainEqual({ state: 'idle' })
    })

    send.mockClear()
    await vi.advanceTimersByTimeAsync(10)
    expect(sentStatuses(send)).not.toContainEqual(rawError)
    await expectRetryAfterOneHour(2)
  })

  it('suppresses a delayed user fallback error after the fallback promise handled it', async () => {
    vi.useFakeTimers()
    onReleaseCandidate()
    scriptChecks(errorThenHang, { emit: { ...manifestError, after: 10 }, returns: missing })
    const { send, checkForUpdatesFromMenu } = await startUpdater(checkedRecently)
    checkForUpdatesFromMenu()
    await vi.waitFor(() => {
      expect(sentStatuses(send)).toContainEqual(UNREACHABLE)
    })

    send.mockClear()
    await vi.advanceTimersByTimeAsync(10)
    expect(sentStatuses(send)).not.toContainEqual(rawError)
  })

  it.each<{
    name: string
    userInitiated: boolean
    version?: string
    second: CheckStep
    status: object
  }>([
    {
      name: 'background prerelease fallback not-available',
      userInitiated: false,
      second: notAvailable,
      status: { state: 'not-available' }
    },
    {
      name: 'user prerelease fallback not-available',
      userInitiated: true,
      second: notAvailable,
      status: NOT_AVAILABLE
    },
    {
      name: 'user prerelease fallback available',
      userInitiated: true,
      version: '1.3.51-rc.5',
      second: offering('1.3.51-rc.6'),
      status: { state: 'available', version: '1.3.51-rc.6', changelog: null }
    }
  ])('keeps $name on the short retry cadence', async (row) => {
    useFrozenClock()
    onReleaseCandidate(row.version)
    scriptChecks(errorThenHang, row.second, hang)
    const setLastUpdateCheckAt = vi.fn()
    const { send, checkForUpdatesFromMenu } = await startUpdater({
      getLastUpdateCheckAt: () => (row.userInitiated ? Date.now() : null),
      setLastUpdateCheckAt
    })
    if (row.userInitiated) {
      checkForUpdatesFromMenu()
    }

    await vi.waitFor(() => {
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(2)
      expect(sentStatuses(send)).toContainEqual(row.status)
    })
    expect(setLastUpdateCheckAt).not.toHaveBeenCalled()
    await expectRetryAfterOneHour(2)
  })

  it('surfaces the failure when the bounded prerelease fallback also misses its manifest', async () => {
    onReleaseCandidate()
    scriptChecks(errorThenReject)
    const { send, checkForUpdatesFromMenu } = await startUpdater(checkedRecently)
    checkForUpdatesFromMenu()

    await waitForChecks(2)
    await vi.waitFor(() => {
      expect(sentStatuses(send)).toContainEqual(UNREACHABLE)
    })
  })

  // Why: /releases/latest/download is a moving redirect; a relative ZIP URL from an old manifest can resolve against a newer release and 404.
  it('pins the generic feed to a concrete stable tag for a stable user', async () => {
    appMock.getVersion.mockReturnValue('1.3.17')
    fetchNewerReleaseTagsMock.mockResolvedValue(['v1.3.18'])
    autoUpdaterMock.checkForUpdates.mockResolvedValue(undefined)
    const { checkForUpdatesFromMenu } = await startUpdater(checkedRecently)

    checkForUpdatesFromMenu()

    await vi.waitFor(() => {
      expect(fetchNewerReleaseTagsMock).toHaveBeenCalledWith('1.3.17', 1, {
        includePrerelease: false
      })
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(1)
    })
    expectFeed(tagFeed('v1.3.18'))
  })
})
