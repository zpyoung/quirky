import { describe, expect, it, vi } from 'vitest'
import {
  checkedRecently,
  expectFeed,
  LATEST_FEED,
  pending,
  scriptChecks,
  sentStatuses,
  squirrelStaged,
  startUpdater,
  tagFeed,
  updaterMocks,
  useUpdaterDefaults,
  waitForChecks
} from './updater-suite-fixture'

const { appMock, autoUpdaterMock, fetchNewerReleaseTagsMock } = updaterMocks

const CHECKING = { state: 'checking', userInitiated: true }
const NOT_AVAILABLE = { state: 'not-available', userInitiated: true }
const NO_NEWER = { tags: [], state: 'no-newer' }

/** A first manual check that settles silently, then a second one still in flight. */
async function recheckAfterSilentSettle() {
  const updater = await startUpdater(checkedRecently)
  updater.checkForUpdatesFromMenu()
  await waitForChecks(1)
  await vi.advanceTimersByTimeAsync(1000)
  updater.send.mockClear()
  updater.checkForUpdatesFromMenu()
  return updater
}

describe('updater events around feed preflight', () => {
  useUpdaterDefaults()

  it('keeps the staged target when installation cancels a queued background feed check', async () => {
    vi.useFakeTimers()
    const queuedTags = pending<{ tags: string[]; state: 'ready' }>()
    fetchNewerReleaseTagsMock
      .mockResolvedValueOnce({ tags: ['v1.0.61'], state: 'ready' })
      .mockImplementationOnce(() => queuedTags.promise)
    autoUpdaterMock.checkForUpdates.mockResolvedValue(undefined)
    autoUpdaterMock.downloadUpdate.mockResolvedValue([])
    const cleanup = pending()
    const onBeforeQuit = vi.fn(() => cleanup.promise)
    const updater = await startUpdater({
      ...checkedRecently,
      onBeforeQuit,
      onBeforeQuitFailure: 'abort'
    })
    const staged = expect.objectContaining({ state: 'downloaded', version: '1.0.61' })
    updater.checkForUpdatesFromMenu()
    await waitForChecks(1)
    autoUpdaterMock.emit('checking-for-update')
    autoUpdaterMock.emit('update-available', { version: '1.0.61' })
    await vi.advanceTimersByTimeAsync(0)
    updater.downloadUpdate()
    autoUpdaterMock.emit('update-downloaded', { version: '1.0.61' })
    squirrelStaged()
    expect(updater.getUpdateStatus()).toEqual(staged)
    const stagedFeed = autoUpdaterMock.setFeedURL.mock.calls.at(-1)

    updater.checkForUpdates()
    await vi.waitFor(() => expect(fetchNewerReleaseTagsMock).toHaveBeenCalledTimes(2))
    updater.quitAndInstall()
    await vi.advanceTimersByTimeAsync(100)
    expect(onBeforeQuit).toHaveBeenCalledOnce()
    queuedTags.resolve({ tags: ['v1.0.71'], state: 'ready' })
    await vi.advanceTimersByTimeAsync(1000)

    expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledOnce()
    expect(autoUpdaterMock.setFeedURL.mock.calls.at(-1)).toEqual(stagedFeed)
    expect(updater.getUpdateStatus()).toEqual(staged)
    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()

    cleanup.reject(new Error('required checkpoint failed'))
    await vi.advanceTimersByTimeAsync(0)
    expect(updater.getUpdateStatus().state).toBe('error')
    autoUpdaterMock.downloadUpdate.mockClear()
    updater.downloadUpdate()
    expect(autoUpdaterMock.downloadUpdate).toHaveBeenCalledOnce()
    expect(updater.send).toHaveBeenCalledWith('updater:status', {
      state: 'downloading',
      percent: 0,
      version: '1.0.61'
    })
  })

  it.each([
    {
      name: 'updater events while a new check is still in feed preflight',
      emitStale: () => {
        autoUpdaterMock.emit('checking-for-update')
        autoUpdaterMock.emit('update-not-available')
      },
      forbidden: NOT_AVAILABLE
    },
    {
      name: 'error event after a new check starts preflight',
      emitStale: () => autoUpdaterMock.emit('error', new Error('stale boom')),
      forbidden: expect.objectContaining({ state: 'error', message: 'stale boom' })
    }
  ])('ignores stale $name', async ({ emitStale, forbidden }) => {
    vi.useFakeTimers()
    const secondTags = pending<typeof NO_NEWER>()
    fetchNewerReleaseTagsMock
      .mockResolvedValueOnce(NO_NEWER)
      .mockImplementationOnce(() => secondTags.promise)
    autoUpdaterMock.checkForUpdates.mockResolvedValue(undefined)
    const { send } = await recheckAfterSilentSettle()
    await vi.waitFor(() => {
      expect(fetchNewerReleaseTagsMock).toHaveBeenCalledTimes(2)
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(1)
    })

    emitStale()
    expect(send).not.toHaveBeenCalledWith('updater:status', forbidden)

    secondTags.resolve(NO_NEWER)
    await waitForChecks(2)
    autoUpdaterMock.emit('checking-for-update')
    autoUpdaterMock.emit('update-not-available')
    expect(send).toHaveBeenCalledWith('updater:status', NOT_AVAILABLE)
  })

  it.each([
    {
      event: 'update-available',
      args: [{ version: '1.0.61' }],
      forbidden: expect.objectContaining({ state: 'available', version: '1.0.61' })
    },
    { event: 'update-not-available', args: [], forbidden: NOT_AVAILABLE }
  ])('ignores a stale $event event before the new check reports', async (row) => {
    vi.useFakeTimers()
    fetchNewerReleaseTagsMock.mockResolvedValue(NO_NEWER)
    scriptChecks({ checking: false }, { checking: false, returns: 'hang' })
    const { send } = await recheckAfterSilentSettle()
    await vi.waitFor(() => {
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(2)
      expect(send).toHaveBeenCalledWith('updater:status', CHECKING)
    })

    autoUpdaterMock.emit(row.event, ...row.args)
    await vi.advanceTimersByTimeAsync(0)

    expect(send).not.toHaveBeenCalledWith('updater:status', row.forbidden)
  })

  it('does not let a stale silent settle finish a later manual check', async () => {
    vi.useFakeTimers()
    fetchNewerReleaseTagsMock.mockResolvedValue(NO_NEWER)
    scriptChecks({ emit: { event: 'update-not-available' } }, { returns: 'hang' })
    const { send, checkForUpdatesFromMenu } = await startUpdater(checkedRecently)
    checkForUpdatesFromMenu()
    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith('updater:status', NOT_AVAILABLE)
    })

    send.mockClear()
    checkForUpdatesFromMenu()
    await vi.waitFor(() => {
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(2)
      expect(send).toHaveBeenCalledWith('updater:status', CHECKING)
    })
    await vi.advanceTimersByTimeAsync(1000)

    expect(send).not.toHaveBeenCalledWith('updater:status', NOT_AVAILABLE)
  })

  it('times out a manual preflight that never reaches electron-updater events', async () => {
    vi.useFakeTimers()
    fetchNewerReleaseTagsMock.mockImplementation(() => new Promise(() => {}))
    const { send, checkForUpdatesFromMenu } = await startUpdater(checkedRecently)
    checkForUpdatesFromMenu()

    expect(send).toHaveBeenCalledWith('updater:status', CHECKING)
    await vi.advanceTimersByTimeAsync(45 * 1000)

    expect(autoUpdaterMock.checkForUpdates).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledWith('updater:status', {
      state: 'error',
      message: 'Update check timed out. Try again in a few minutes.',
      userInitiated: true
    })
  })

  it('runs a fresh prerelease check when Shift-click promotes an in-flight stable check', async () => {
    vi.useFakeTimers()
    const stableTags = pending<typeof NO_NEWER>()
    const stableCheck = pending()
    fetchNewerReleaseTagsMock
      .mockImplementationOnce(() => stableTags.promise)
      .mockResolvedValueOnce({ tags: ['v1.4.36-rc.5'], state: 'ready' })
    autoUpdaterMock.checkForUpdates
      .mockImplementationOnce(() => stableCheck.promise)
      .mockResolvedValueOnce(undefined)
    appMock.getVersion.mockReturnValue('1.4.35')
    const { send, checkForUpdatesFromMenu } = await startUpdater({
      getLastUpdateCheckAt: () => null
    })
    checkForUpdatesFromMenu({ includePrerelease: true })

    expect(send).toHaveBeenCalledWith('updater:status', CHECKING)
    expect(autoUpdaterMock.checkForUpdates).not.toHaveBeenCalled()

    stableTags.resolve(NO_NEWER)
    await waitForChecks(1)
    autoUpdaterMock.emit('checking-for-update')
    autoUpdaterMock.emit('update-not-available')
    await vi.advanceTimersByTimeAsync(0)
    stableCheck.resolve()

    await vi.waitFor(() => {
      expect(fetchNewerReleaseTagsMock).toHaveBeenCalledWith('1.4.35', 2, {
        includePrerelease: true
      })
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(2)
    })
    expectFeed(tagFeed('v1.4.36-rc.5'))
    expect(sentStatuses(send)).not.toContainEqual(NOT_AVAILABLE)
  })
})

type FeedResult =
  | { tags: string[]; state: 'ready' | 'no-newer' }
  | { tags: string[]; state: 'not-ready'; lastGoodTag: string }

const expiredResults: FeedResult[] = [
  { tags: ['v2.0.0'], state: 'ready' },
  { tags: [], state: 'no-newer' },
  { tags: [], state: 'not-ready', lastGoodTag: 'v1.9.0' }
]

function holdFirstPreflight(): (value: FeedResult) => void {
  const tags = pending<FeedResult>()
  fetchNewerReleaseTagsMock.mockImplementationOnce(() => tags.promise)
  return tags.resolve
}

describe('updater feed preflight ownership', () => {
  useUpdaterDefaults()

  async function setup() {
    vi.useFakeTimers()
    autoUpdaterMock.checkForUpdates.mockImplementation(() => new Promise(() => {}))
    return startUpdater(checkedRecently)
  }

  it.each(expiredResults)('does not repin after a timed-out $state result', async (result) => {
    const finish = holdFirstPreflight()
    const updater = await setup()
    updater.checkForUpdatesFromMenu()
    await vi.advanceTimersByTimeAsync(45_000)
    const settledStatus = updater.getUpdateStatus()
    expect(settledStatus.state).toBe('error')
    autoUpdaterMock.setFeedURL.mockClear()

    finish(result)
    await vi.advanceTimersByTimeAsync(0)

    expect(autoUpdaterMock.setFeedURL).not.toHaveBeenCalled()
    expect(autoUpdaterMock.checkForUpdates).not.toHaveBeenCalled()
    expect(updater.getUpdateStatus()).toBe(settledStatus)
  })

  it.each(['manual', 'background'] as const)(
    'preserves a newer feed after an older %s preflight resolves',
    async (kind) => {
      const finishOld = holdFirstPreflight()
      fetchNewerReleaseTagsMock.mockResolvedValueOnce({ tags: ['v3.0.0'], state: 'ready' })
      const updater = await setup()
      if (kind === 'manual') {
        updater.checkForUpdatesFromMenu()
      } else {
        updater.checkForUpdates()
      }
      await vi.advanceTimersByTimeAsync(45_000)
      updater.checkForUpdatesFromMenu()
      await vi.advanceTimersByTimeAsync(0)
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(1)
      expectFeed(tagFeed('v3.0.0'))
      autoUpdaterMock.setFeedURL.mockClear()

      finishOld({ tags: ['v2.0.0'], state: 'ready' })
      await vi.advanceTimersByTimeAsync(0)

      expect(autoUpdaterMock.setFeedURL).not.toHaveBeenCalled()
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(1)
    }
  )

  it.each([
    { result: { tags: ['v3.0.0'], state: 'ready' }, url: tagFeed('v3.0.0') },
    { result: { tags: [], state: 'no-newer' }, url: LATEST_FEED }
  ])('keeps the active $result.state feed choice', async ({ result, url }) => {
    fetchNewerReleaseTagsMock.mockResolvedValueOnce(result)
    const updater = await setup()
    autoUpdaterMock.setFeedURL.mockClear()
    updater.checkForUpdatesFromMenu()
    await vi.advanceTimersByTimeAsync(0)
    expect(autoUpdaterMock.setFeedURL).toHaveBeenCalledTimes(1)
    expectFeed(url)
    expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(1)
  })
})
