import { describe, expect, it, vi } from 'vitest'
import {
  checkedRecently,
  pending,
  scriptChecks,
  sentStatuses,
  startUpdater,
  UNREACHABLE_MESSAGE,
  updaterMocks,
  useUpdaterDefaults,
  waitForChecks
} from './updater-suite-fixture'

const { autoUpdaterMock, fetchNewerReleaseTagsMock, closeLocalBuildFeedMock } = updaterMocks

const CHECKING = { state: 'checking', userInitiated: true }
const NOT_AVAILABLE = { state: 'not-available', userInitiated: true }
type NoNewer = { tags: string[]; state: 'no-newer' }

function holdTags() {
  const tags = pending<NoNewer>()
  fetchNewerReleaseTagsMock.mockImplementation(() => tags.promise)
  return () => tags.resolve({ tags: [], state: 'no-newer' })
}

function checkFailsWith(message: string): void {
  // Distinct instances with one message: deduplication must not depend on error identity.
  scriptChecks({
    emit: { event: 'error', payload: new Error(message) },
    returns: new Error(message)
  })
}

function checkResolvesSilently(): void {
  fetchNewerReleaseTagsMock.mockResolvedValue({ tags: [], state: 'no-newer' })
  autoUpdaterMock.checkForUpdates.mockResolvedValue(undefined)
}

describe('updater check status', () => {
  useUpdaterDefaults()

  it('leaves a dismissed release update on the release source', async () => {
    scriptChecks({
      emit: { event: 'update-available', payload: { version: '2.0.0' }, after: 'now' }
    })
    const { send, checkForUpdatesFromMenu, dismissAvailableUpdate } =
      await startUpdater(checkedRecently)

    checkForUpdatesFromMenu()
    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith(
        'updater:status',
        expect.objectContaining({ state: 'available', version: '2.0.0' })
      )
    })

    dismissAvailableUpdate()

    // Why: a release dismissal is renderer-only state; main must not clear the offer it can still install.
    expect(closeLocalBuildFeedMock).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalledWith('updater:status', { state: 'idle' })
  })

  it('deduplicates identical check errors from the event and rejected promise', async () => {
    checkFailsWith('boom')
    const { send, checkForUpdatesFromMenu } = await startUpdater(checkedRecently)
    const error = { state: 'error', message: 'boom', userInitiated: true }

    checkForUpdatesFromMenu()
    await vi.waitFor(() => {
      expect(sentStatuses(send)).toContainEqual(error)
    })

    expect(sentStatuses(send).filter((status) => status.state === 'error')).toEqual([error])
  })

  it('surfaces net::ERR_FAILED to user-initiated checks with a friendly message', async () => {
    checkFailsWith('net::ERR_FAILED')
    const { send, checkForUpdatesFromMenu } = await startUpdater(checkedRecently)

    checkForUpdatesFromMenu()
    await vi.waitFor(() => {
      expect(sentStatuses(send)).toContainEqual(
        expect.objectContaining({
          state: 'error',
          userInitiated: true,
          message: expect.stringContaining("Couldn't reach the update server")
        })
      )
    })

    expect(sentStatuses(send)).toContainEqual(CHECKING)
    // Why: the raw electron-updater message is replaced so we never surface "net::ERR_FAILED" to the UI.
    expect(sentStatuses(send)).not.toContainEqual(
      expect.objectContaining({ state: 'error', message: 'net::ERR_FAILED' })
    )
  })

  it('shows checking immediately for a user-initiated check while feed pinning is pending', async () => {
    const releaseTags = holdTags()
    scriptChecks({ returns: 'hang' })
    const { send, checkForUpdatesFromMenu } = await startUpdater(checkedRecently)

    checkForUpdatesFromMenu()

    expect(send).toHaveBeenCalledWith('updater:status', CHECKING)
    expect(autoUpdaterMock.checkForUpdates).not.toHaveBeenCalled()
    releaseTags()
    await waitForChecks(1)

    expect(sentStatuses(send).filter((status) => status.state === 'checking')).toEqual([CHECKING])
  })

  it('keeps background checks event-driven before checking-for-update fires', async () => {
    const releaseTags = holdTags()
    autoUpdaterMock.checkForUpdates.mockImplementation(() => new Promise(() => {}))
    const { send } = await startUpdater({ getLastUpdateCheckAt: () => null })

    expect(sentStatuses(send).some((status) => status.state === 'checking')).toBe(false)

    releaseTags()
    await waitForChecks(1)
    autoUpdaterMock.emit('checking-for-update')
    expect(send).toHaveBeenCalledWith(
      'updater:status',
      expect.objectContaining({ state: 'checking' })
    )
  })

  it('promotes a pending background check to user-initiated without launching a duplicate check', async () => {
    const releaseTags = holdTags()
    autoUpdaterMock.checkForUpdates.mockResolvedValue(undefined)
    const { send, checkForUpdatesFromMenu } = await startUpdater({
      getLastUpdateCheckAt: () => null
    })
    checkForUpdatesFromMenu()

    expect(send).toHaveBeenCalledWith('updater:status', CHECKING)
    expect(autoUpdaterMock.checkForUpdates).not.toHaveBeenCalled()

    releaseTags()
    await waitForChecks(1)
    autoUpdaterMock.emit('checking-for-update')
    autoUpdaterMock.emit('update-not-available')
    expect(send).toHaveBeenCalledWith('updater:status', NOT_AVAILABLE)
  })

  it('keeps a silent background settle user-initiated after menu promotion', async () => {
    vi.useFakeTimers()
    checkResolvesSilently()
    const { send, checkForUpdatesFromMenu } = await startUpdater({
      getLastUpdateCheckAt: () => null
    })
    await waitForChecks(1)
    await vi.advanceTimersByTimeAsync(0)

    send.mockClear()
    checkForUpdatesFromMenu()
    expect(send).toHaveBeenCalledWith('updater:status', CHECKING)

    await vi.advanceTimersByTimeAsync(1000)
    expect(send).toHaveBeenCalledWith('updater:status', NOT_AVAILABLE)
  })

  it('settles a manual check when electron-updater resolves without a terminal event', async () => {
    vi.useFakeTimers()
    checkResolvesSilently()
    const setLastUpdateCheckAt = vi.fn()
    const { send, checkForUpdatesFromMenu } = await startUpdater({
      ...checkedRecently,
      setLastUpdateCheckAt
    })
    checkForUpdatesFromMenu()
    await waitForChecks(1)
    await vi.advanceTimersByTimeAsync(1000)

    expect(send).toHaveBeenCalledWith('updater:status', NOT_AVAILABLE)
    expect(setLastUpdateCheckAt).toHaveBeenCalledTimes(1)
  })

  it('ignores a stale update-available event after a silent background settle', async () => {
    vi.useFakeTimers()
    checkResolvesSilently()
    const { send } = await startUpdater({
      getLastUpdateCheckAt: () => null,
      setLastUpdateCheckAt: vi.fn()
    })
    await waitForChecks(1)
    await vi.advanceTimersByTimeAsync(1000)

    autoUpdaterMock.emit('update-available', { version: '1.0.61' })
    await vi.advanceTimersByTimeAsync(0)

    expect(send).not.toHaveBeenCalledWith(
      'updater:status',
      expect.objectContaining({ state: 'available', version: '1.0.61' })
    )
  })

  it('ignores a stale checking-for-update event after a silent manual settle', async () => {
    vi.useFakeTimers()
    checkResolvesSilently()
    const { send, checkForUpdatesFromMenu } = await startUpdater(checkedRecently)
    checkForUpdatesFromMenu()
    await waitForChecks(1)
    await vi.advanceTimersByTimeAsync(1000)

    send.mockClear()
    autoUpdaterMock.emit('checking-for-update')

    expect(send).not.toHaveBeenCalled()
  })

  it('deduplicates repeated manual checks while the immediate checking status is active', async () => {
    const releaseTags = holdTags()
    autoUpdaterMock.checkForUpdates.mockImplementation(() => new Promise(() => {}))
    const { checkForUpdatesFromMenu } = await startUpdater(checkedRecently)
    checkForUpdatesFromMenu()
    checkForUpdatesFromMenu()

    releaseTags()
    await waitForChecks(1)
    expect(fetchNewerReleaseTagsMock).toHaveBeenCalledTimes(1)
  })

  it('keeps promoted background promise failures user-initiated after a paired error event', async () => {
    const releaseTags = holdTags()
    checkFailsWith('net::ERR_FAILED')
    const { send, checkForUpdatesFromMenu } = await startUpdater({
      getLastUpdateCheckAt: () => null
    })
    checkForUpdatesFromMenu()
    releaseTags()
    const unreachable = expect.objectContaining({
      state: 'error',
      userInitiated: true,
      message: expect.stringContaining(UNREACHABLE_MESSAGE)
    })

    await vi.waitFor(() => {
      expect(sentStatuses(send)).toContainEqual(unreachable)
    })

    expect(
      sentStatuses(send).filter((status) => status.state === 'idle' || status.state === 'error')
    ).toEqual([unreachable])
  })
})
