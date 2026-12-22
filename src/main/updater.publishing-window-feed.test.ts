import { describe, expect, it, vi } from 'vitest'
import {
  checkedRecently,
  expectFeed,
  expectRetryAfterOneHour,
  genericFeed,
  LATEST_FEED,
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

const anyError = expect.objectContaining({ state: 'error' })
const NOT_READY = { tags: [], state: 'not-ready' }
const LAST_GOOD = { ...NOT_READY, lastGoodTag: 'v1.4.26' }

function onVersion(version: string, tagsResult: unknown): void {
  appMock.getVersion.mockReturnValue(version)
  fetchNewerReleaseTagsMock.mockResolvedValue(tagsResult)
}

function feedsSetSince(callCount: number) {
  return autoUpdaterMock.setFeedURL.mock.calls.slice(callCount)
}

describe('updater release feed selection', () => {
  useUpdaterDefaults()

  // Why: native github provider + allowPrerelease traps RC users on the RC channel, so resolve the newest tag ourselves and pin the generic feed to it.
  it('repins the generic feed to the newest RC tag for a prerelease user', async () => {
    onVersion('1.3.17-rc.1', ['v1.3.17-rc.2'])
    autoUpdaterMock.checkForUpdates.mockResolvedValue(undefined)
    const { checkForUpdatesFromMenu } = await startUpdater(checkedRecently)

    // Setup pins the default generic feed; resolver only runs per check.
    expectFeed(LATEST_FEED)
    expect(autoUpdaterMock.allowPrerelease).not.toBe(true)

    checkForUpdatesFromMenu()

    await vi.waitFor(() => {
      expect(fetchNewerReleaseTagsMock).toHaveBeenCalledWith('1.3.17-rc.1', 2, {
        includePrerelease: true
      })
      expectFeed(tagFeed('v1.3.17-rc.2'))
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(1)
    })
  })

  // Why: RC users couldn't upgrade to newer stable (PR #1053); resolver must pick the stable tag for a prerelease user.
  // If the atom resolver fails or finds nothing newer, fall back to /releases/latest/download so the check completes as "not-available" instead of erroring.
  it.each([
    {
      name: 'repins the generic feed to a newer stable tag for a prerelease user',
      tags: ['v1.3.19'],
      url: tagFeed('v1.3.19')
    },
    {
      name: 'falls back to /releases/latest/download when the atom resolver returns null',
      tags: [],
      url: LATEST_FEED
    }
  ])('$name', async ({ tags, url }) => {
    onVersion('1.3.19-rc.6', tags)
    autoUpdaterMock.checkForUpdates.mockResolvedValue(undefined)
    const { checkForUpdatesFromMenu } = await startUpdater(checkedRecently)

    checkForUpdatesFromMenu()

    await waitForChecks(1)
    await vi.waitFor(() => expectFeed(url))
    expect(autoUpdaterMock.allowPrerelease).not.toBe(true)
  })

  it('keeps unavailable release probes on generic copy without launching a moving feed', async () => {
    onVersion('1.4.141', { tags: [], state: 'unavailable', unavailableReason: 'manifest' })
    const { send, checkForUpdatesFromMenu } = await startUpdater(checkedRecently)
    const feedCallsBeforeCheck = autoUpdaterMock.setFeedURL.mock.calls.length
    checkForUpdatesFromMenu()

    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith('updater:status', {
        state: 'error',
        message: UNREACHABLE_MESSAGE,
        userInitiated: true
      })
    })
    expect(autoUpdaterMock.checkForUpdates).not.toHaveBeenCalled()
    expect(feedsSetSince(feedCallsBeforeCheck)).not.toContainEqual([genericFeed(LATEST_FEED)])
  })

  it('keeps Atom feed outages on the existing moving-feed fallback', async () => {
    onVersion('1.4.141', { tags: [], state: 'unavailable', unavailableReason: 'feed' })
    const { send, checkForUpdatesFromMenu } = await startUpdater(checkedRecently)
    checkForUpdatesFromMenu()

    await waitForChecks(1)
    expectFeed(LATEST_FEED)
    expect(send).not.toHaveBeenCalledWith('updater:status', anyError)
  })

  it('uses last-good concrete feed when a user-initiated check lands during publishing', async () => {
    onVersion('1.4.26', LAST_GOOD)
    scriptChecks({ emit: { event: 'update-not-available' } })
    const { send, checkForUpdatesFromMenu } = await startUpdater(checkedRecently)
    const feedCallsBeforeCheck = autoUpdaterMock.setFeedURL.mock.calls.length
    checkForUpdatesFromMenu()

    await vi.waitFor(() => {
      expect(sentStatuses(send)).toContainEqual({ state: 'checking', userInitiated: true })
      expect(sentStatuses(send)).toContainEqual({ state: 'not-available', userInitiated: true })
    })
    expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(1)
    expectFeed(tagFeed('v1.4.26'))
    expect(autoUpdaterMock.setFeedURL).not.toHaveBeenCalledWith(genericFeed(tagFeed('v1.4.27')))
    expect(feedsSetSince(feedCallsBeforeCheck)).not.toContainEqual([genericFeed(LATEST_FEED)])
    expect(send).not.toHaveBeenCalledWith('updater:status', anyError)
  })

  it('can offer an older fully published update while the newest release is publishing', async () => {
    onVersion('1.4.25', LAST_GOOD)
    scriptChecks(offering('1.4.26'))
    const { send, checkForUpdatesFromMenu } = await startUpdater(checkedRecently)

    checkForUpdatesFromMenu()

    await vi.waitFor(() => {
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledWith('updater:status', {
        state: 'available',
        version: '1.4.26',
        changelog: null
      })
    })
    expectFeed(tagFeed('v1.4.26'))
  })

  it.each<{ name: string; step: CheckStep; settle: () => Promise<void>; status: object }>([
    {
      name: 'background',
      step: { returns: 'hang' },
      settle: async () => {
        autoUpdaterMock.emit('update-not-available')
      },
      status: { state: 'not-available' }
    },
    {
      name: 'silent',
      step: {},
      settle: async () => {
        await vi.advanceTimersByTimeAsync(1000)
      },
      status: expect.objectContaining({ state: 'not-available' })
    }
  ])('keeps $name publishing-window fallback on the short retry cadence', async (row) => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-24T21:40:00Z'))
    appMock.getVersion.mockReturnValue('1.4.26')
    fetchNewerReleaseTagsMock.mockResolvedValueOnce(LAST_GOOD).mockResolvedValueOnce(['v1.4.27'])
    scriptChecks(row.step)
    const setLastUpdateCheckAt = vi.fn()
    const { send } = await startUpdater({
      getLastUpdateCheckAt: () => null,
      setLastUpdateCheckAt
    })

    await waitForChecks(1)
    expectFeed(tagFeed('v1.4.26'))
    expect(setLastUpdateCheckAt).not.toHaveBeenCalled()

    await row.settle()
    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith('updater:status', row.status)
    })
    expect(setLastUpdateCheckAt).not.toHaveBeenCalled()

    await expectRetryAfterOneHour(1)
    expectFeed(tagFeed('v1.4.27'))
  })

  it('keeps background checks retryable while newer release assets are still publishing', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-24T21:40:00Z'))
    appMock.getVersion.mockReturnValue('1.4.26')
    fetchNewerReleaseTagsMock.mockResolvedValueOnce(NOT_READY).mockResolvedValueOnce(['v1.4.27'])
    autoUpdaterMock.checkForUpdates.mockResolvedValue(undefined)
    const setLastUpdateCheckAt = vi.fn()
    await startUpdater({ getLastUpdateCheckAt: () => null, setLastUpdateCheckAt })

    await vi.waitFor(() => {
      expect(fetchNewerReleaseTagsMock).toHaveBeenCalledTimes(1)
    })
    expect(fetchNewerReleaseTagsMock).toHaveBeenCalledWith('1.4.26', 1, {
      includePrerelease: false
    })
    expect(autoUpdaterMock.checkForUpdates).not.toHaveBeenCalled()
    expect(setLastUpdateCheckAt).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)

    await waitForChecks(1)
    expectFeed(tagFeed('v1.4.27'))
  })
})
