import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  handleMock,
  removeHandlerMock,
  createProfileMock,
  routeIdentityMock,
  detectBrowsersMock,
  setBrowserIdentityModeMock,
  getProfileMock,
  sshPartitionMock,
  importCookieFileMock,
  pickCookieFileMock
} = vi.hoisted(() => ({
  handleMock: vi.fn(),
  removeHandlerMock: vi.fn(),
  createProfileMock: vi.fn(),
  routeIdentityMock: vi.fn(),
  detectBrowsersMock: vi.fn(() => []),
  setBrowserIdentityModeMock: vi.fn(async () => ({ ok: true })),
  getProfileMock: vi.fn(),
  sshPartitionMock: vi.fn(),
  importCookieFileMock: vi.fn(),
  pickCookieFileMock: vi.fn()
}))

vi.mock('../browser/browser-identity-mode-store', () => ({
  setBrowserIdentityMode: setBrowserIdentityModeMock,
  getBrowserIdentityModeStatus: vi.fn(() => ({ identity: {}, migrationNotice: null }))
}))

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: vi.fn() },
  ipcMain: { handle: handleMock, removeHandler: removeHandlerMock },
  webContents: { fromId: vi.fn() }
}))

vi.mock('../browser/browser-manager', () => ({
  browserCertificateTrustController: { proceed: vi.fn() },
  browserManager: {
    getWebContentsIdByTabId: vi.fn(() => new Map())
  }
}))

vi.mock('../browser/browser-session-registry', () => ({
  browserSessionRegistry: {
    createProfile: createProfileMock,
    getProfile: getProfileMock,
    updateProfileSource: vi.fn()
  }
}))

vi.mock('../browser/local-ssh-browser-partitions', () => ({
  preparedLocalSshBrowserPartition: sshPartitionMock
}))

vi.mock('../browser/paired-runtime-browser-client-host-runtime', () => ({
  getPairedRuntimeBrowserClientRouteIdentity: routeIdentityMock
}))

vi.mock('../browser/browser-cookie-import', () => ({
  detectInstalledBrowsers: detectBrowsersMock,
  importCookiesFromBrowser: vi.fn(),
  importCookiesFromFile: importCookieFileMock,
  pickCookieFile: pickCookieFileMock,
  selectBrowserProfile: vi.fn()
}))

vi.mock('./ssh/ssh', () => ({ getSshConnectionStore: () => null }))
vi.mock(import('../browser/client-route-cookie-import-source-store'), async (importOriginal) => ({
  ...(await importOriginal()),
  recordClientRouteCookieImportSource: vi.fn()
}))

import { registerBrowserSessionProfileHandlers } from './browser-session-profile-ipc'
import { setTrustedBrowserRendererWebContentsId } from './browser-renderer-trust'

describe('browser session profile IPC', () => {
  beforeEach(() => {
    handleMock.mockReset()
    removeHandlerMock.mockReset()
    createProfileMock.mockReset()
    routeIdentityMock.mockReset()
    detectBrowsersMock.mockReset()
    detectBrowsersMock.mockReturnValue([])
    setBrowserIdentityModeMock.mockReset()
    setBrowserIdentityModeMock.mockResolvedValue({ ok: true })
    getProfileMock.mockReset()
    sshPartitionMock.mockReset()
    importCookieFileMock.mockReset()
    pickCookieFileMock.mockReset()
    setTrustedBrowserRendererWebContentsId(null)
  })

  function trustedSender(): Electron.WebContents {
    return {
      id: 91,
      isDestroyed: () => false,
      getType: () => 'window',
      getURL: () => 'file:///renderer/index.html'
    } as Electron.WebContents
  }

  function identitySetHandler(): (
    event: { sender: Electron.WebContents },
    mode: unknown
  ) => Promise<unknown> {
    registerBrowserSessionProfileHandlers()
    return handleMock.mock.calls.find(([channel]) => channel === 'browser:identity:set')?.[1]
  }

  // Why reject rather than coerce: the RPC door validates mode against z.enum(['clean','native'])
  // and rejects. Coercing an unrecognized value to 'clean' here made one concept answer an unknown
  // value two different ways, and reported success for a mode that was quietly replaced.
  it('refuses an unrecognized identity mode instead of silently selecting Cleaned', async () => {
    setTrustedBrowserRendererWebContentsId(91)
    const handler = identitySetHandler()

    await expect(handler({ sender: trustedSender() }, 'rotating')).rejects.toThrow(/rotating/)
    expect(setBrowserIdentityModeMock).not.toHaveBeenCalled()
  })

  it('commits a recognized identity mode unchanged', async () => {
    setTrustedBrowserRendererWebContentsId(91)
    const handler = identitySetHandler()

    await expect(handler({ sender: trustedSender() }, 'native')).resolves.toEqual({ ok: true })
    expect(setBrowserIdentityModeMock).toHaveBeenCalledWith('native')
  })

  function clientHostDetectHandler(): (
    event: { sender: Electron.WebContents },
    args: { environmentId: string }
  ) => unknown {
    registerBrowserSessionProfileHandlers()
    return handleMock.mock.calls.find(
      ([channel]) => channel === 'browser:session:detectBrowsersForClientHost'
    )?.[1]
  }

  // Why: the import runs wherever the pages are hosted, so the picker must be sourced from the same
  // machine — a remote-sourced list is either empty (headless) or names profiles this desktop lacks.
  it('detects this desktop’s browsers only while the environment is client-hosted', async () => {
    detectBrowsersMock.mockReturnValue([
      {
        family: 'chrome',
        label: 'Google Chrome',
        cookiesPath: '/Users/someone/Library/.../Cookies',
        keychainService: 'Chrome Safe Storage',
        keychainAccount: 'Chrome',
        profiles: [{ name: 'Person 1', directory: 'Default' }],
        selectedProfile: 'Default'
      }
    ] as never)
    routeIdentityMock.mockReturnValue({ quirkyProfileId: 'profile-a' })

    const handler = clientHostDetectHandler()

    expect(await handler({ sender: trustedSender() }, { environmentId: 'env-1' })).toEqual([
      {
        family: 'chrome',
        label: 'Google Chrome',
        profiles: [{ name: 'Person 1', directory: 'Default' }],
        selectedProfile: 'Default'
      }
    ])
    expect(routeIdentityMock).toHaveBeenCalledWith('env-1')
  })

  it('returns null so detection falls back to the server when nothing is client-hosted', async () => {
    routeIdentityMock.mockReturnValue(null)

    const handler = clientHostDetectHandler()

    expect(await handler({ sender: trustedSender() }, { environmentId: 'env-1' })).toBeNull()
    expect(detectBrowsersMock).not.toHaveBeenCalled()
  })

  it('creates a profile for a trusted renderer', async () => {
    const profile = {
      id: 'profile-google',
      scope: 'isolated',
      partition: 'persist:quirky-browser-session-profile-google',
      label: 'Google',
      source: null
    }
    createProfileMock.mockReturnValue(profile)
    setTrustedBrowserRendererWebContentsId(91)
    registerBrowserSessionProfileHandlers()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the registered test handler is selected by its exact channel and called with its declared boundary shape.
    const createHandler = handleMock.mock.calls.find(
      ([channel]) => channel === 'browser:session:createProfile'
    )?.[1] as (
      event: { sender: Electron.WebContents },
      args: { scope: 'isolated'; label: string }
    ) => unknown
    const sender = {
      id: 91,
      isDestroyed: () => false,
      getType: () => 'window',
      getURL: () => 'file:///renderer/index.html'
    } as Electron.WebContents

    await expect(
      createHandler({ sender }, { scope: 'isolated', label: 'Google' })
    ).resolves.toEqual(profile)
    expect(createProfileMock).toHaveBeenCalledWith('isolated', 'Google')
  })

  function importCookieFileHandler(): (
    event: { sender: Electron.WebContents },
    args: { profileId: string; sshTargetId?: string }
  ) => Promise<{ ok: boolean; reason?: string }> {
    registerBrowserSessionProfileHandlers()
    return handleMock.mock.calls.find(
      ([channel]) => channel === 'browser:session:importCookies'
    )?.[1]
  }

  // An SSH page browses on its host's jar; importing into the profile's own jar left it signed out.
  it('imports an SSH page’s cookies into that host’s jar, not the profile’s', async () => {
    setTrustedBrowserRendererWebContentsId(91)
    getProfileMock.mockReturnValue({
      id: 'default',
      label: 'Default',
      partition: 'persist:quirky-browser'
    })
    sshPartitionMock.mockReturnValue('persist:quirky-browser-v1-ssh-jar')
    pickCookieFileMock.mockResolvedValue('/tmp/cookies.json')
    importCookieFileMock.mockResolvedValue({ ok: true, profileId: 'default', summary: {} })

    const result = await importCookieFileHandler()(
      { sender: trustedSender() },
      { profileId: 'default', sshTargetId: 'ssh-1' }
    )

    expect(result.ok).toBe(true)
    expect(sshPartitionMock).toHaveBeenCalledWith('ssh-1', 'default')
    expect(importCookieFileMock).toHaveBeenCalledWith(
      '/tmp/cookies.json',
      'persist:quirky-browser-v1-ssh-jar'
    )
  })

  it('refuses when the SSH route goes away during the import', async () => {
    setTrustedBrowserRendererWebContentsId(91)
    getProfileMock.mockReturnValue({
      id: 'default',
      label: 'Default',
      partition: 'persist:quirky-browser'
    })
    sshPartitionMock.mockReturnValue('persist:quirky-browser-v1-ssh-jar')
    pickCookieFileMock.mockResolvedValue('/tmp/cookies.json')
    importCookieFileMock.mockImplementation(async () => {
      // The host disconnects while the cookies are being written.
      sshPartitionMock.mockReturnValue(null)
      return { ok: true, profileId: 'default', summary: {} }
    })

    const result = await importCookieFileHandler()(
      { sender: trustedSender() },
      { profileId: 'default', sshTargetId: 'ssh-1' }
    )

    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/SSH host/)
  })
})
