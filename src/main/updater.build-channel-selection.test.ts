import { describe, expect, it, vi } from 'vitest'
import { PROTOCOL_VERSION } from './daemon/daemon-protocol-version'
import {
  checkedRecently,
  expectFeed,
  LATEST_FEED,
  scriptChecks,
  startUpdater,
  tagFeed,
  updaterMocks,
  useUpdaterDefaults,
  waitForChecks,
  type CheckStep
} from './updater-suite-fixture'

const {
  appMock,
  autoUpdaterMock,
  fetchNewerReleaseTagsMock,
  chooseLocalBuildMock,
  closeLocalBuildFeedMock
} = updaterMocks

/** Mirrors AUTO_UPDATE_CHECK_INTERVAL_MS in updater.ts. */
const AUTO_UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000

const LOCAL_VERSION = '0.9.0-local.1'
const LOCAL_FEED = 'http://127.0.0.1:1234/token/'
const NOT_NEWER_MESSAGE = "A newer release isn't available for this device yet. Check again later."
const anyLocalOffer = expect.objectContaining({ state: 'available', source: 'local' })

const offeringNow = (version: string): CheckStep => ({
  emit: { event: 'update-available', payload: { version }, after: 'now' }
})
const notAvailableNow: CheckStep = { emit: { event: 'update-not-available', after: 'now' } }

function chooseValidLocalBuild(): void {
  chooseLocalBuildMock.mockResolvedValue({
    version: LOCAL_VERSION,
    manifestContent: `version: ${LOCAL_VERSION}`,
    artifacts: new Map()
  })
}

function expectLocalOverrides(active: boolean): void {
  expect(autoUpdaterMock.allowDowngrade).toBe(active)
  expect(autoUpdaterMock.disableDifferentialDownload).toBe(active)
}

/** Sets up, starts a local build check and waits for the offer to reach the window. */
async function offerLocalBuild() {
  chooseValidLocalBuild()
  scriptChecks(offeringNow(LOCAL_VERSION))
  const updater = await startUpdater(checkedRecently)
  updater.checkForUpdatesFromMenu({ localBuild: true })
  await vi.waitFor(() => {
    expect(updater.send).toHaveBeenCalledWith('updater:status', anyLocalOffer)
  })
  return updater
}

describe.runIf(process.platform === 'darwin')('updater local build session', () => {
  useUpdaterDefaults()

  it('allows a validated local build to downgrade through the normal updater lifecycle', async () => {
    const { send, setupAutoUpdater, checkForUpdatesFromMenu } = await offerLocalBuild()
    expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(1)
    expectLocalOverrides(true)
    expectFeed(LOCAL_FEED)
    expect(send).toHaveBeenCalledWith(
      'updater:status',
      expect.objectContaining({ state: 'available', version: LOCAL_VERSION, source: 'local' })
    )

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the updater only reaches the window through webContents.send.
    setupAutoUpdater({ webContents: { send } } as never, checkedRecently)
    expectFeed(LOCAL_FEED)
    expect(autoUpdaterMock.allowDowngrade).toBe(true)

    autoUpdaterMock.checkForUpdates.mockResolvedValue(undefined)
    checkForUpdatesFromMenu()
    await waitForChecks(2)
    expect(closeLocalBuildFeedMock).toHaveBeenCalledTimes(1)
    expectLocalOverrides(false)
  })

  it.each<{ name: string; arrange: () => void; status: object; started: boolean }>([
    {
      name: 'local build selection fails',
      arrange: () => chooseLocalBuildMock.mockRejectedValue(new Error('invalid local build')),
      status: { state: 'error', message: 'invalid local build' },
      started: false
    },
    {
      name: 'a local build is unavailable',
      arrange: () => {
        chooseValidLocalBuild()
        scriptChecks(notAvailableNow, {})
      },
      status: { state: 'not-available' },
      started: true
    },
    {
      name: 'a local updater failure',
      arrange: () => {
        chooseValidLocalBuild()
        autoUpdaterMock.checkForUpdates.mockRejectedValueOnce(new Error('local feed failed'))
      },
      status: { state: 'error', message: 'local feed failed' },
      started: true
    }
  ])('restores ordinary release checks after $name', async ({ arrange, status, started }) => {
    arrange()
    const { send, checkForUpdates, checkForUpdatesFromMenu } = await startUpdater(checkedRecently)

    checkForUpdatesFromMenu({ localBuild: true })
    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith('updater:status', {
        ...status,
        userInitiated: true,
        source: 'local'
      })
    })
    if (started) {
      await vi.waitFor(() => expect(closeLocalBuildFeedMock).toHaveBeenCalledTimes(1))
    }
    expectLocalOverrides(false)

    checkForUpdates()
    await waitForChecks(started ? 2 : 1)
    expectLocalOverrides(false)
    expectFeed(LATEST_FEED)
  })

  it('keeps the automatic check chain alive across a local build session', async () => {
    vi.useFakeTimers()
    chooseValidLocalBuild()
    scriptChecks(offeringNow(LOCAL_VERSION))
    autoUpdaterMock.downloadUpdate.mockRejectedValue(new Error('local download failed'))
    const { send, checkForUpdatesFromMenu, downloadUpdate } = await startUpdater(checkedRecently)

    checkForUpdatesFromMenu({ localBuild: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(send).toHaveBeenCalledWith('updater:status', anyLocalOffer)

    // Why: assert through this window rather than the shared updater mock — a status only lands here
    // when this module instance owns the check attempt, so sibling tests' timers can't fake a pass.
    autoUpdaterMock.checkForUpdates.mockReset()
    scriptChecks(notAvailableNow)

    // The scheduled release check fires while the local session still owns the feed, so it defers.
    send.mockClear()
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_CHECK_INTERVAL_MS)
    expect(send).not.toHaveBeenCalledWith('updater:status', { state: 'not-available' })

    // A failed local download ends the session and restores the release source.
    downloadUpdate()
    await vi.advanceTimersByTimeAsync(0)
    expect(autoUpdaterMock.allowDowngrade).toBe(false)

    send.mockClear()
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_CHECK_INTERVAL_MS)
    expect(send).toHaveBeenCalledWith('updater:status', { state: 'not-available' })
    expectFeed(LATEST_FEED)
  })

  it('restores release checks when an offered local build is dismissed', async () => {
    const { send, checkForUpdates, dismissAvailableUpdate } = await offerLocalBuild()

    dismissAvailableUpdate()
    expect(closeLocalBuildFeedMock).toHaveBeenCalledTimes(1)
    expectLocalOverrides(false)
    expect(send).toHaveBeenCalledWith('updater:status', { state: 'idle' })

    autoUpdaterMock.checkForUpdates.mockReset().mockResolvedValue(undefined)
    checkForUpdates()
    await waitForChecks(1)
    expectFeed(LATEST_FEED)
  })

  it('keeps the local feed in force when a dismiss lands during a local build download', async () => {
    autoUpdaterMock.downloadUpdate.mockResolvedValue(undefined)
    const { dismissAvailableUpdate, downloadUpdate } = await offerLocalBuild()

    downloadUpdate()
    dismissAvailableUpdate()

    expect(closeLocalBuildFeedMock).not.toHaveBeenCalled()
    expectLocalOverrides(true)
    expectFeed(LOCAL_FEED)
  })
})

describe('updater build channel selection', () => {
  useUpdaterDefaults()

  it.each([
    { version: '1.3.18', protocol: PROTOCOL_VERSION - 1, rejected: true },
    { version: '1.3.16', protocol: undefined, rejected: true },
    { version: '1.3.16', protocol: PROTOCOL_VERSION, rejected: false }
  ])(
    'checks terminal compatibility before offering a pinned build $version ($protocol)',
    async ({ version, protocol, rejected }) => {
      appMock.getVersion.mockReturnValue('1.3.17')
      const vendor = protocol === undefined ? {} : { vendor: { daemonProtocolVersion: protocol } }
      scriptChecks({
        emit: { event: 'update-available', payload: { version, ...vendor }, after: 'now' }
      })
      const { send, checkForUpdatesFromMenu, downloadUpdate } = await startUpdater(checkedRecently)

      checkForUpdatesFromMenu({ channel: 'stable', targetTag: `v${version}` })

      await vi.waitFor(() => {
        expect(send).toHaveBeenCalledWith(
          'updater:status',
          expect.objectContaining(rejected ? { state: 'error' } : { state: 'available', version })
        )
      })
      if (rejected) {
        downloadUpdate()
        expect(autoUpdaterMock.downloadUpdate).not.toHaveBeenCalled()
        expect(autoUpdaterMock.allowDowngrade).toBe(false)
      }
    }
  )

  it.each([
    {
      name: 'opts into the RC channel when checkForUpdatesFromMenu is called with includePrerelease',
      current: '1.3.17',
      tag: 'v1.3.18-rc.1',
      options: { includePrerelease: true },
      feedQuery: { includePrerelease: true }
    },
    {
      name: 'pins the generic feed to a perf-tagged prerelease when requested',
      current: '1.4.120',
      tag: 'v1.4.121-rc.6.perf',
      options: { includePerfPrerelease: true },
      feedQuery: { includePrerelease: true, releaseFilter: 'perf' }
    }
  ])('$name', async ({ current, tag, options, feedQuery }) => {
    appMock.getVersion.mockReturnValue(current)
    fetchNewerReleaseTagsMock.mockResolvedValue([tag])
    autoUpdaterMock.checkForUpdates.mockResolvedValue(undefined)
    // Why: recent timestamp defers the startup check so we observe updater state before any RC-mode call, without racing.
    const { checkForUpdatesFromMenu } = await startUpdater(checkedRecently)
    const setupFeedUrlCalls = autoUpdaterMock.setFeedURL.mock.calls.length
    expect(autoUpdaterMock.allowPrerelease).not.toBe(true)

    checkForUpdatesFromMenu(options)

    await vi.waitFor(() => {
      expect(fetchNewerReleaseTagsMock).toHaveBeenCalledWith(current, 2, feedQuery)
      expectFeed(tagFeed(tag))
      expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(1)
    })
    expect(autoUpdaterMock.allowPrerelease).toBe(true)
    expect(autoUpdaterMock.setFeedURL.mock.calls.length).toBe(setupFeedUrlCalls + 1)
  })

  it('surfaces no-update feedback when no newer perf-tagged prerelease exists', async () => {
    appMock.getVersion.mockReturnValue('1.4.120')
    fetchNewerReleaseTagsMock.mockResolvedValue({ tags: [], state: 'no-newer' })
    autoUpdaterMock.checkForUpdates.mockResolvedValue(undefined)
    const { send, checkForUpdatesFromMenu } = await startUpdater(checkedRecently)
    const setupFeedUrlCalls = autoUpdaterMock.setFeedURL.mock.calls.length

    checkForUpdatesFromMenu({ includePerfPrerelease: true })

    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith('updater:status', {
        state: 'not-available',
        userInitiated: true
      })
    })
    expect(fetchNewerReleaseTagsMock).toHaveBeenCalledWith('1.4.120', 2, {
      includePrerelease: true,
      releaseFilter: 'perf'
    })
    expect(autoUpdaterMock.checkForUpdates).not.toHaveBeenCalled()
    expect(autoUpdaterMock.setFeedURL.mock.calls.length).toBe(setupFeedUrlCalls)
  })

  it('keeps background retries on the stable channel after a perf publishing-window miss', async () => {
    vi.useFakeTimers()
    appMock.getVersion.mockReturnValue('1.4.120')
    fetchNewerReleaseTagsMock
      .mockResolvedValueOnce({ tags: [], state: 'not-ready' })
      .mockResolvedValueOnce(['v1.4.121'])
    autoUpdaterMock.checkForUpdates.mockResolvedValue(undefined)
    const { send, checkForUpdatesFromMenu } = await startUpdater(checkedRecently)

    checkForUpdatesFromMenu({ includePerfPrerelease: true })

    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith('updater:status', {
        state: 'error',
        message: NOT_NEWER_MESSAGE,
        userInitiated: true
      })
    })
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)

    await vi.waitFor(() => {
      expect(fetchNewerReleaseTagsMock).toHaveBeenNthCalledWith(2, '1.4.120', 1, {
        includePrerelease: false
      })
      expectFeed(tagFeed('v1.4.121'))
    })
  })

  it('keeps prerelease publishing-window misses on the generic retry path', async () => {
    appMock.getVersion.mockReturnValue('1.4.120-rc.5')
    fetchNewerReleaseTagsMock.mockResolvedValue({ tags: [], state: 'not-ready' })
    autoUpdaterMock.checkForUpdates.mockResolvedValue(undefined)
    const { send, checkForUpdatesFromMenu } = await startUpdater(checkedRecently)
    checkForUpdatesFromMenu({ includePrerelease: true })

    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledWith('updater:status', {
        state: 'error',
        message: NOT_NEWER_MESSAGE,
        userInitiated: true
      })
    })
    expect(fetchNewerReleaseTagsMock).toHaveBeenCalledWith('1.4.120-rc.5', 2, {
      includePrerelease: true
    })
    expect(autoUpdaterMock.checkForUpdates).not.toHaveBeenCalled()
  })

  it('leaves the feed URL alone for a normal user-initiated check', async () => {
    autoUpdaterMock.checkForUpdates.mockResolvedValue(undefined)
    const { checkForUpdatesFromMenu } = await startUpdater(checkedRecently)
    const initialFeedUrlCalls = autoUpdaterMock.setFeedURL.mock.calls.length

    checkForUpdatesFromMenu()
    checkForUpdatesFromMenu({ includePrerelease: false })

    expect(autoUpdaterMock.setFeedURL.mock.calls.length).toBe(initialFeedUrlCalls)
    expect(autoUpdaterMock.allowPrerelease).not.toBe(true)
  })
})
