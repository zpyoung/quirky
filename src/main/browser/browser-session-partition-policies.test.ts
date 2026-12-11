import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserSessionProfile } from '../../shared/browser-workspace-types'

const mocks = vi.hoisted(() => ({
  awaitsHostRelayedDownload: vi.fn((_guestWebContentsId: number) => false),
  handleGuestWillDownload: vi.fn(),
  noticeDocPreviewDownloadBlocked: vi.fn(),
  clearBrowserWebAuthnAccessHandlers: vi.fn(),
  installBrowserWebAuthnAccessHandlers: vi.fn(),
  isRemoteCliDrivenGuest: vi.fn((_webContentsId?: number) => false),
  requestExternalAppLaunch: vi.fn(),
  notifyPermissionDenied: vi.fn(),
  resolvePagePromptTarget: vi.fn(),
  getRendererContextForGuest: vi.fn(),
  getGuestWebContentsId: vi.fn(),
  hasSystemMediaAccess: vi.fn(() => false),
  requestSystemMediaAccess: vi.fn(async () => false)
}))

type WillDownloadListener = (
  event: { preventDefault: () => void },
  item: { id: string },
  webContents: { id: number }
) => void

type FakeSession = {
  listeners: WillDownloadListener[]
  on: ReturnType<typeof vi.fn>
  removeListener: ReturnType<typeof vi.fn>
  getUserAgent: () => string
  setUserAgent: ReturnType<typeof vi.fn>
  setPermissionRequestHandler: ReturnType<typeof vi.fn>
  setPermissionCheckHandler: ReturnType<typeof vi.fn>
  setDisplayMediaRequestHandler: ReturnType<typeof vi.fn>
}

const sessionsByPartition = new Map<string, FakeSession>()

function fakeSession(): FakeSession {
  const listeners: WillDownloadListener[] = []
  return {
    listeners,
    on: vi.fn((event: string, listener: WillDownloadListener) => {
      if (event === 'will-download') {
        listeners.push(listener)
      }
    }),
    removeListener: vi.fn((event: string, listener: WillDownloadListener) => {
      if (event !== 'will-download') {
        return
      }
      const index = listeners.indexOf(listener)
      if (index !== -1) {
        listeners.splice(index, 1)
      }
    }),
    getUserAgent: () => 'Mozilla/5.0 Quirky',
    setUserAgent: vi.fn(),
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    setDisplayMediaRequestHandler: vi.fn()
  }
}

vi.mock('electron', () => ({
  session: {
    fromPartition: (partition: string) => {
      const existing = sessionsByPartition.get(partition)
      if (existing) {
        return existing
      }
      const created = fakeSession()
      sessionsByPartition.set(partition, created)
      return created
    }
  }
}))
vi.mock('./desktop-browser-bridge/remote-cli-driven-workspaces', () => ({
  isRemoteCliDrivenGuest: mocks.isRemoteCliDrivenGuest
}))
vi.mock('./browser-manager', () => ({
  browserManager: {
    awaitsHostRelayedDownload: mocks.awaitsHostRelayedDownload,
    handleGuestWillDownload: mocks.handleGuestWillDownload,
    installCertificateRequestGuard: vi.fn(),
    removeCertificateRequestGuard: vi.fn(),
    notifyPermissionDenied: mocks.notifyPermissionDenied,
    requestExternalAppLaunch: mocks.requestExternalAppLaunch,
    resolvePagePromptTarget: mocks.resolvePagePromptTarget,
    getRendererContextForGuest: mocks.getRendererContextForGuest,
    getGuestWebContentsId: mocks.getGuestWebContentsId
  }
}))
vi.mock('./doc-preview-download-block-notice', () => ({
  noticeDocPreviewDownloadBlocked: mocks.noticeDocPreviewDownloadBlocked
}))
vi.mock('./browser-media-access', () => ({
  hasSystemMediaAccess: mocks.hasSystemMediaAccess,
  requestSystemMediaAccess: mocks.requestSystemMediaAccess
}))
vi.mock('./browser-session-ua', () => ({
  installBrowserSessionUserAgentPolicy: vi.fn(() => vi.fn())
}))
vi.mock('./browser-process-user-agent', () => ({
  getBrowserProcessUserAgentIdentity: () => ({ mode: 'clean', userAgent: 'Mozilla/5.0 Quirky' })
}))
vi.mock('./browser-webauthn-access', () => ({
  allowsBrowserWebAuthnPermission: () => false,
  clearBrowserWebAuthnAccessHandlers: mocks.clearBrowserWebAuthnAccessHandlers,
  installBrowserWebAuthnAccessHandlers: mocks.installBrowserWebAuthnAccessHandlers
}))

/** The parts of a tab the permission handlers read. */
type FakeTab = {
  id: number
  getURL: () => string
  mainFrame: { framesInSubtree: { url: string; origin: string }[] }
}

type PartitionPolicyInstaller = (
  profile: BrowserSessionProfile,
  options?: {
    downloads?: 'route' | 'deny'
    permissions?: 'browser' | 'deny'
    sitePermissions?: 'saved' | 'session'
    clipboardRead?: boolean
  }
) => void

// Why imported per test rather than at the top: the installer remembers which partitions it has
// already configured in module state, so a shared import would make the second test's install a
// no-op and leave it reading the first test's listener.
async function loadInstaller(): Promise<PartitionPolicyInstaller> {
  const module = await import('./browser-session-partition-policies')
  return module.installBrowserSessionPartitionPolicies
}

function profileFor(partition: string): BrowserSessionProfile {
  return {
    id: partition,
    scope: 'isolated',
    partition,
    label: partition,
    source: null
  }
}

/** Fires the partition's real `will-download` listener and reports what it decided. */
function fireWillDownload(partition: string): { cancelled: boolean } {
  const sess = sessionsByPartition.get(partition)
  if (!sess || sess.listeners.length !== 1) {
    throw new Error(`expected exactly one will-download listener on ${partition}`)
  }
  let cancelled = false
  sess.listeners[0]({ preventDefault: () => (cancelled = true) }, { id: 'item-1' }, { id: 42 })
  return { cancelled }
}

beforeEach(() => {
  vi.clearAllMocks()
  sessionsByPartition.clear()
  vi.resetModules()
})

describe('partition download policy', () => {
  // The presence half: without it, a deny assertion passes for a partition that installed no
  // listener at all, and would keep passing if the whole download path were removed.
  it('routes a download on a partition that did not ask for the deny', async () => {
    const install = await loadInstaller()
    install(profileFor('persist:browsing-1'))

    expect(fireWillDownload('persist:browsing-1').cancelled).toBe(false)
    expect(mocks.handleGuestWillDownload).toHaveBeenCalledWith(
      expect.objectContaining({ guestWebContentsId: 42 })
    )
  })

  it('cancels a download on a partition that asked for the deny, routing nothing', async () => {
    const install = await loadInstaller()
    install(profileFor('quirky-doc-preview'), { downloads: 'deny' })

    expect(fireWillDownload('quirky-doc-preview').cancelled).toBe(true)
    expect(mocks.handleGuestWillDownload).not.toHaveBeenCalled()
  })

  // Why in the same run as the routing test above: a refusal the reader cannot see is a pressed
  // button that does nothing, and a notice on the routing partition would announce a download that
  // is about to arrive normally.
  it('tells the reader about the refusal, and only on the partition that refused', async () => {
    const install = await loadInstaller()
    install(profileFor('quirky-doc-preview'), { downloads: 'deny' })
    install(profileFor('persist:browsing-1'))

    fireWillDownload('persist:browsing-1')
    expect(mocks.noticeDocPreviewDownloadBlocked).not.toHaveBeenCalled()

    fireWillDownload('quirky-doc-preview')
    expect(mocks.noticeDocPreviewDownloadBlocked).toHaveBeenCalledWith(
      expect.objectContaining({ id: 42 })
    )
  })

  // Why both partitions in one run: the listener is module state shared across sessions, so a deny
  // installed for one partition must not follow the next partition that installs after it.
  it('keeps each partition on its own decision', async () => {
    const install = await loadInstaller()
    install(profileFor('quirky-doc-preview'), { downloads: 'deny' })
    install(profileFor('persist:browsing-1'))

    expect(fireWillDownload('quirky-doc-preview').cancelled).toBe(true)
    expect(fireWillDownload('persist:browsing-1').cancelled).toBe(false)
    expect(mocks.handleGuestWillDownload).toHaveBeenCalledTimes(1)
  })
})

describe('partition permission policy', () => {
  it('keeps file permission answers in the exact admitted document, never the profile', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'quirky-file-document-permissions-'))
    try {
      const path = join(directory, 'empty.html')
      const siblingPath = join(directory, 'other.html')
      writeFileSync(path, '')
      writeFileSync(siblingPath, '')
      const url = pathToFileURL(path).href
      const siblingUrl = pathToFileURL(siblingPath).href
      // Use the same singleton instances as the installer after this suite's vi.resetModules().
      const store = await import('./browser-site-permission-store')
      const { respondToBrowserPagePrompt } = await import('./browser-page-prompts')
      const { sessionBrowserSitePermissions } = await import('./browser-site-permission-prompt')
      const profile = profileFor('persist:file-desktop')
      const paired = { ...profile, partition: 'persist:file-paired' }
      const bytes = JSON.stringify({
        version: 1,
        profiles: { [profile.id]: { 'file://': { camera: 'allow' }, [url]: { camera: 'allow' } } }
      })
      const storePath = join(directory, store.BROWSER_SITE_PERMISSIONS_FILE_NAME)
      writeFileSync(storePath, bytes)
      store.configureBrowserSitePermissionStore(directory)
      sessionBrowserSitePermissions(paired.partition).set('file://', ['camera'], 'allow')
      const install = await loadInstaller()
      install(profile)
      install(paired, { sitePermissions: 'session' })
      const desktopSession = sessionsByPartition.get(profile.partition)
      const pairedSession = sessionsByPartition.get(paired.partition)
      if (!desktopSession || !pairedSession) {
        throw new Error('Expected both permission handler sessions')
      }
      const frame = (frameUrl: string, frameToken: string, origin = 'file://') => ({
        url: frameUrl,
        frameToken,
        origin,
        detached: false,
        isDestroyed: () => false
      })
      const makeRenderer = (id: number) =>
        Object.assign(new EventEmitter(), {
          id,
          isDestroyed: () => false,
          mainFrame: frame('about:blank', `renderer-${id}`, 'null'),
          send: vi.fn()
        })
      const renderer = makeRenderer(10)
      const otherRenderer = makeRenderer(11)
      const tab = (id: number, frameUrl: string, session = desktopSession) =>
        Object.assign(new EventEmitter(), {
          id,
          isDestroyed: () => false,
          mainFrame: frame(frameUrl, `guest-${id}`),
          hostWebContents: renderer,
          session,
          getURL(): string {
            return this.mainFrame.url
          }
        })
      const guest = tab(31, url)
      const sibling = tab(32, siblingUrl)
      const replacement = tab(33, url)
      const pairedGuest = tab(34, url, pairedSession)
      const pages = new Map(
        [guest, sibling, pairedGuest].map((contents) => [contents.id, contents.id])
      )
      mocks.getRendererContextForGuest.mockImplementation((id: number) => {
        const page = id === replacement.id ? guest.id : id
        return pages.has(page)
          ? {
              browserPageId: `page-${page}`,
              renderer: id === guest.id ? guest.hostWebContents : renderer
            }
          : null
      })
      mocks.getGuestWebContentsId.mockImplementation((pageId: string) =>
        pages.get(Number(pageId.slice(5)))
      )
      mocks.hasSystemMediaAccess.mockReturnValue(true)
      mocks.requestSystemMediaAccess.mockResolvedValue(true)
      const prompts = () =>
        renderer.send.mock.calls.filter(([channel]) => channel === 'browser:page-prompt-requested')
      const answer = (reply: 'allow' | 'block') =>
        respondToBrowserPagePrompt(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the prompt only uses the fixture's id, lifecycle, and send.
          renderer as unknown as Electron.WebContents,
          { requestId: prompts().at(-1)?.[1].requestId, answer: reply }
        )
      const check = (
        contents: typeof guest | null,
        extra: Partial<Electron.PermissionCheckHandlerHandlerDetails> = {},
        session = desktopSession
      ): boolean =>
        session.setPermissionCheckHandler.mock.calls[0][0](contents, 'media', 'file:///', {
          requestingUrl: contents?.getURL() ?? url,
          embeddingOrigin: 'file:///',
          isMainFrame: true,
          mediaType: 'video',
          ...extra
        })
      const request = (
        contents: typeof guest,
        extra: Record<string, unknown> = {},
        session = desktopSession
      ): Promise<boolean> => {
        const { promise, resolve } = Promise.withResolvers<boolean>()
        session.setPermissionRequestHandler.mock.calls[0][0](contents, 'media', resolve, {
          requestingUrl: contents.getURL(),
          isMainFrame: true,
          securityOrigin: 'file:///',
          mediaTypes: ['video'],
          ...extra
        })
        return promise
      }

      expect(check(guest)).toBe(false)
      expect(check(pairedGuest, {}, pairedSession)).toBe(false)
      const first = request(guest)
      expect(prompts()).toMatchObject([
        [
          'browser:page-prompt-requested',
          {
            browserPageId: 'page-31',
            details: { origin: 'file://', permissions: ['camera'] }
          }
        ]
      ])
      expect(check(guest)).toBe(false)
      await answer('allow')
      await expect(first).resolves.toBe(true)
      expect(check(guest)).toBe(true)
      await expect(request(guest)).resolves.toBe(true)
      expect(prompts()).toHaveLength(1)

      expect(check(null)).toBe(false)
      expect(check(guest, { isMainFrame: false })).toBe(false)
      expect(check(guest, { isMainFrame: undefined })).toBe(false)
      expect(check(guest, { requestingUrl: undefined })).toBe(false)
      expect(check(guest, { mediaType: 'unknown' })).toBe(false)
      expect(check(guest, { mediaType: undefined })).toBe(false)
      expect(check(guest, { mediaType: 'audio' })).toBe(false)
      expect(check(guest, { requestingUrl: siblingUrl })).toBe(false)
      expect(check(guest, { embeddingOrigin: 'https://unrelated.test/' })).toBe(false)
      await expect(request(guest, { mediaTypes: undefined })).resolves.toBe(false)
      await expect(request(guest, { mediaTypes: ['video', 'unknown'] })).resolves.toBe(false)
      await expect(request(guest, { isMainFrame: false })).resolves.toBe(false)
      await expect(request(guest, { requestingUrl: siblingUrl })).resolves.toBe(false)
      await expect(request(replacement)).resolves.toBe(false)
      expect(prompts()).toHaveLength(1)

      guest.mainFrame.url = `${url}#heading`
      guest.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
      expect(check(guest)).toBe(true)

      expect(check(sibling)).toBe(false)
      const newFile = request(sibling)
      expect(prompts().at(-1)?.[1].browserPageId).toBe('page-32')
      await answer('block')
      await expect(newFile).resolves.toBe(false)
      await expect(request(sibling)).resolves.toBe(false)

      expect(check(pairedGuest, {}, pairedSession)).toBe(false)
      expect(check(guest, {}, pairedSession)).toBe(false)
      const newProfile = request(pairedGuest, {}, pairedSession)
      expect(prompts().at(-1)?.[1].browserPageId).toBe('page-34')
      await answer('allow')
      await expect(newProfile).resolves.toBe(true)
      expect(check(pairedGuest, {}, pairedSession)).toBe(true)

      guest.hostWebContents = otherRenderer
      expect(check(guest)).toBe(false)
      guest.hostWebContents = renderer
      expect(check(guest)).toBe(false)
      pages.set(guest.id, replacement.id)
      expect(check(guest)).toBe(false)
      expect(check(replacement)).toBe(false)

      const system = Promise.withResolvers<boolean>()
      mocks.requestSystemMediaAccess.mockReturnValueOnce(system.promise)
      mocks.requestSystemMediaAccess.mockClear()
      const inFlight = request(pairedGuest, {}, pairedSession)
      await Promise.resolve()
      expect(mocks.requestSystemMediaAccess).toHaveBeenCalledOnce()
      pairedGuest.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
      system.resolve(true)
      await expect(inFlight).resolves.toBe(false)
      pairedGuest.mainFrame.frameToken = 'reloaded'
      pairedGuest.emit('did-navigate')
      expect(check(pairedGuest, {}, pairedSession)).toBe(false)
      const reloaded = request(pairedGuest, {}, pairedSession)
      expect(prompts()).toHaveLength(4)
      await answer('allow')
      await expect(reloaded).resolves.toBe(true)

      expect(readFileSync(storePath, 'utf8')).toBe(bytes)
      for (const contents of [guest, sibling, replacement, pairedGuest]) {
        contents.emit('destroyed')
      }
    } finally {
      mocks.hasSystemMediaAccess.mockReset()
      mocks.requestSystemMediaAccess.mockReset()
      mocks.getRendererContextForGuest.mockReset()
      mocks.getGuestWebContentsId.mockReset()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('denies clipboard reads only to pages an SSH host has driven (#29145)', async () => {
    mocks.isRemoteCliDrivenGuest.mockImplementation((id?: number) => id === 7)
    const install = await loadInstaller()
    const store = await import('./browser-site-permission-store')
    store.configureBrowserSitePermissionStore(
      mkdtempSync(join(tmpdir(), 'quirky-site-permissions-'))
    )
    // The user allowed the site, so only the SSH rule can refuse.
    store.setBrowserSitePermissionDecisions(
      'persist:browsing-2',
      'https://a.test',
      ['clipboard'],
      'allow'
    )
    install(profileFor('persist:browsing-2'))
    const sess = sessionsByPartition.get('persist:browsing-2')
    if (!sess) {
      throw new Error('Expected the browsing session')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the installer registered exactly this handler on the fake session.
    const requestHandler = sess.setPermissionRequestHandler.mock.calls[0]?.[0] as (
      webContents: { id: number; getURL: () => string },
      permission: string,
      callback: (allowed: boolean) => void,
      details: Partial<Electron.PermissionRequest>
    ) => void
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the installer registered exactly this handler on the fake session.
    const checkHandler = sess.setPermissionCheckHandler.mock.calls[0]?.[0] as (
      webContents: { id: number; getURL: () => string },
      permission: string,
      requestingOrigin: string
    ) => boolean
    const guest = (id: number) => ({ id, getURL: () => 'https://a.test/' })

    const decisions = new Map<string, boolean>()
    const record = (key: string) => (allowed: boolean) => decisions.set(key, allowed)
    requestHandler(guest(7), 'clipboard-read', record('driven read'), {})
    requestHandler(guest(8), 'clipboard-read', record('read'), {})
    requestHandler(guest(7), 'clipboard-sanitized-write', record('driven write'), {})

    await vi.waitFor(() => expect(decisions.size).toBe(3))
    expect(Object.fromEntries(decisions)).toEqual({
      'driven read': false,
      read: true,
      'driven write': true
    })
    expect(checkHandler(guest(7), 'clipboard-read', 'https://a.test')).toBe(false)
    expect(checkHandler(guest(8), 'clipboard-read', 'https://a.test')).toBe(true)
  })

  it("answers a notification from a frame with an inherited origin as the frame's real site", async () => {
    const install = await loadInstaller()
    const store = await import('./browser-site-permission-store')
    store.configureBrowserSitePermissionStore(
      mkdtempSync(join(tmpdir(), 'quirky-site-permissions-'))
    )
    store.setBrowserSitePermissionDecisions(
      'persist:browsing-frames',
      'https://a.test',
      ['notifications'],
      'allow'
    )
    install(profileFor('persist:browsing-frames'))
    const sess = sessionsByPartition.get('persist:browsing-frames')
    if (!sess) {
      throw new Error('Expected the browsing session')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the installer registered exactly this handler on the fake session.
    const requestHandler = sess.setPermissionRequestHandler.mock.calls[0]?.[0] as (
      webContents: FakeTab,
      permission: string,
      callback: (allowed: boolean) => void,
      details: Partial<Electron.PermissionRequest>
    ) => void
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the installer registered exactly this handler on the fake session.
    const checkHandler = sess.setPermissionCheckHandler.mock.calls[0]?.[0] as (
      webContents: FakeTab,
      permission: string,
      requestingOrigin: string,
      details: Partial<Electron.PermissionCheckHandlerHandlerDetails>
    ) => boolean
    // Tab a.test holds a srcdoc frame of its own, a cross-origin b.test frame, and a blank frame
    // that b.test created, which inherits b.test's origin.
    const tab = {
      id: 12,
      getURL: () => 'https://a.test/',
      mainFrame: {
        framesInSubtree: [
          { url: 'https://a.test/', origin: 'https://a.test' },
          { url: 'about:srcdoc', origin: 'https://a.test' },
          { url: 'https://b.test/widget', origin: 'https://b.test' },
          { url: 'about:blank', origin: 'https://b.test' }
        ]
      }
    }
    const request = (requestingUrl: string): Promise<boolean> =>
      new Promise((resolve) =>
        requestHandler(tab, 'notifications', resolve, { requestingUrl, isMainFrame: false })
      )

    // Electron checks with the real origin, then asks again before it shows the notification.
    expect(
      checkHandler(tab, 'notifications', 'https://a.test', {
        requestingUrl: 'about:srcdoc',
        isMainFrame: false
      })
    ).toBe(true)
    await expect(request('about:srcdoc')).resolves.toBe(true)
    // The tab's Allow is not b.test's, including in the blank frame b.test made.
    await expect(request('about:blank')).resolves.toBe(false)
    tab.mainFrame.framesInSubtree.push({ url: 'about:blank', origin: 'https://a.test' })
    // Two blank frames from different sites: Quirky cannot tell which asked, so it refuses.
    await expect(request('about:blank')).resolves.toBe(false)
  })

  it('asks when a page checks local network access, since Electron never requests it', async () => {
    const install = await loadInstaller()
    const store = await import('./browser-site-permission-store')
    store.configureBrowserSitePermissionStore(
      mkdtempSync(join(tmpdir(), 'quirky-site-permissions-'))
    )
    const { respondToBrowserPagePrompt } = await import('./browser-page-prompts')
    const send = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prompts only read id, isDestroyed, send and subscribe to the window's lifecycle events.
    const renderer = {
      id: 10,
      isDestroyed: () => false,
      send,
      on: vi.fn(),
      off: vi.fn()
    } as unknown as Electron.WebContents
    mocks.resolvePagePromptTarget.mockReturnValue({ browserPageId: 'page-1', renderer })
    install(profileFor('persist:browsing-lna'))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the installer registered exactly this handler on the fake session.
    const checkHandler = sessionsByPartition.get('persist:browsing-lna')?.setPermissionCheckHandler
      .mock.calls[0]?.[0] as (
      webContents: EventEmitter,
      permission: string,
      origin: string
    ) => boolean
    const tab = (url: string): EventEmitter =>
      Object.assign(new EventEmitter(), { id: 20, isDestroyed: () => false, getURL: () => url })
    const prompts = () =>
      send.mock.calls.filter(([channel]) => channel === 'browser:page-prompt-requested')
    const signIn = tab('https://login.example.com/signin')

    // Chromium 150 asks loopback-network for 127.0.0.1; older pages query the legacy name.
    expect(checkHandler(signIn, 'loopback-network', 'https://login.example.com')).toBe(false)
    expect(checkHandler(signIn, 'local-network-access', 'https://login.example.com')).toBe(false)
    expect(prompts()).toMatchObject([
      [
        'browser:page-prompt-requested',
        { details: { origin: 'https://login.example.com', permissions: ['local-network'] } }
      ]
    ])
    await respondToBrowserPagePrompt(renderer, {
      requestId: prompts()[0][1].requestId,
      answer: 'allow'
    })
    expect(checkHandler(signIn, 'loopback-network', 'https://login.example.com')).toBe(true)

    // Chrome never gates loopback pages, so localhost dev servers neither ask nor read denied.
    expect(
      checkHandler(tab('http://localhost:5173/'), 'loopback-network', 'http://localhost:5173')
    ).toBe(true)
    expect(prompts()).toHaveLength(1)
  })

  it("keeps a paired server's pages off this computer's saved answers for the same profile id", async () => {
    const install = await loadInstaller()
    const store = await import('./browser-site-permission-store')
    store.configureBrowserSitePermissionStore(
      mkdtempSync(join(tmpdir(), 'quirky-site-permissions-'))
    )
    store.setBrowserSitePermissionDecisions('default', 'https://a.test', ['clipboard'], 'allow')
    const desktop = { ...profileFor('persist:desktop-default'), id: 'default' }
    const paired = { ...profileFor('persist:paired-default'), id: 'default' }
    install(desktop)
    install(paired, { sitePermissions: 'session' })
    const check = (partition: string): boolean => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the installer registered exactly this handler on the fake session.
      const handler = sessionsByPartition.get(partition)?.setPermissionCheckHandler.mock
        .calls[0]?.[0] as (
        webContents: { id: number; getURL: () => string },
        permission: string,
        requestingOrigin: string
      ) => boolean
      return handler({ id: 1, getURL: () => 'https://a.test/' }, 'clipboard-read', 'https://a.test')
    }

    expect(check('persist:desktop-default')).toBe(true)
    expect(check('persist:paired-default')).toBe(false)
  })

  it('rejects programmatic clipboard reads even when the paired session had allowed them', async () => {
    const install = await loadInstaller()
    const { sessionBrowserSitePermissions } = await import('./browser-site-permission-prompt')
    const partition = 'persist:paired-no-clipboard'
    sessionBrowserSitePermissions(partition).set('https://a.test', ['clipboard'], 'allow')
    install(profileFor(partition), { sitePermissions: 'session', clipboardRead: false })
    const session = sessionsByPartition.get(partition)
    if (!session) {
      throw new Error('Expected the paired session')
    }
    const guest = { id: 1, getURL: () => 'https://a.test/' }
    const result = vi.fn()
    const request = session.setPermissionRequestHandler.mock.calls[0]?.[0]
    const check = session.setPermissionCheckHandler.mock.calls[0]?.[0]
    request(guest, 'clipboard-read', result, { requestingUrl: 'https://a.test/' })
    expect(result).toHaveBeenCalledWith(false)
    expect(check(guest, 'clipboard-read', 'https://a.test')).toBe(false)
  })

  it("keeps a paired partition's answers after its last page closes and it reopens", async () => {
    const install = await loadInstaller()
    const policies = await import('./browser-session-partition-policies')
    const prompts = await import('./browser-site-permission-prompt')
    const paired = profileFor('persist:paired-work')
    install(paired, { sitePermissions: 'session' })
    prompts
      .sessionBrowserSitePermissions('persist:paired-work')
      .set('https://a.test', ['clipboard'], 'allow')
    const sess = sessionsByPartition.get('persist:paired-work')
    if (!sess) {
      throw new Error('Expected the paired session')
    }
    const check = (): boolean => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the installer registered this handler on the fake session.
      const handler = sess.setPermissionCheckHandler.mock.calls.at(-1)?.[0] as (
        webContents: { id: number; getURL: () => string },
        permission: string,
        requestingOrigin: string
      ) => boolean
      return handler({ id: 1, getURL: () => 'https://a.test/' }, 'clipboard-read', 'https://a.test')
    }
    expect(check()).toBe(true)

    // Closing the last page clears the partition's policies; the next page installs them again.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the clear path only touches the fake session's handler setters and listeners.
    const electronSession = sess as unknown as Electron.Session
    policies.clearBrowserSessionPartitionPolicies('persist:paired-work', electronSession)
    install(paired, { sitePermissions: 'session' })
    expect(check()).toBe(true)
  })

  it('gives browsing pages File System Access but keeps it from pages another machine can script', async () => {
    const install = await loadInstaller()
    const { installBrowserRoutePartitionPolicies } =
      await import('./browser-session-route-policies')
    const routed = `persist:quirky-browser-v1-${'a'.repeat(64)}`
    install(profileFor('persist:browsing-5'))
    void installBrowserRoutePartitionPolicies(profileFor('persist:browsing-5'), routed)
    const decide = (partition: string) => {
      const sess = sessionsByPartition.get(partition)
      if (!sess) {
        throw new Error(`Expected the session for ${partition}`)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the installer registered exactly this handler on the fake session.
      const requestHandler = sess.setPermissionRequestHandler.mock.calls[0]?.[0] as (
        webContents: { id: number; getURL: () => string },
        permission: string,
        callback: (allowed: boolean) => void,
        details: Partial<Electron.FilesystemPermissionRequest>
      ) => void
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the installer registered exactly this handler on the fake session.
      const checkHandler = sess.setPermissionCheckHandler.mock.calls[0]?.[0] as (
        webContents: null,
        permission: string,
        requestingOrigin: string,
        details: Partial<Electron.PermissionCheckHandlerHandlerDetails>
      ) => boolean
      let requested: boolean | null = null
      requestHandler(
        { id: 11, getURL: () => 'https://app.test/' },
        'fileSystem',
        (allowed) => (requested = allowed),
        { filePath: '/Users/me/project', isDirectory: true, fileAccessType: 'writable' }
      )
      const checked = checkHandler(null, 'fileSystem', 'https://app.test', {
        filePath: '/Users/me/notes.txt',
        isDirectory: false,
        fileAccessType: 'writable'
      })
      return { requested, checked }
    }

    expect(decide('persist:browsing-5')).toEqual({ requested: true, checked: true })
    expect(mocks.notifyPermissionDenied).not.toHaveBeenCalled()
    expect(decide(routed)).toEqual({ requested: false, checked: false })
    expect(mocks.notifyPermissionDenied).toHaveBeenCalledWith(
      expect.objectContaining({ guestWebContentsId: 11, permission: 'fileSystem' })
    )
  })

  it('refuses a blocklisted system folder at once instead of leaving the page waiting', async () => {
    const install = await loadInstaller()
    install(profileFor('persist:browsing-6'))
    install(profileFor('quirky-doc-preview'), { permissions: 'deny' })
    const answer = (partition: string) => {
      const sess = sessionsByPartition.get(partition)
      const listener = sess?.on.mock.calls.find(
        ([event]) => event === 'file-system-access-restricted'
      )?.[1]
      const actions: string[] = []
      listener?.(
        {},
        {
          origin: 'https://app.test',
          isDirectory: true,
          path: '/Users/me',
          webContents: { id: 12 }
        },
        (action: string) => actions.push(action)
      )
      return actions
    }

    expect(answer('quirky-doc-preview')).toEqual(['deny'])
    expect(mocks.notifyPermissionDenied).not.toHaveBeenCalled()
    expect(answer('persist:browsing-6')).toEqual(['deny'])
    expect(mocks.notifyPermissionDenied).toHaveBeenCalledWith({
      guestWebContentsId: 12,
      permission: 'fileSystem',
      rawUrl: 'https://app.test'
    })
  })

  it('hands a link to another app to the open-app prompt instead of denying it', async () => {
    const install = await loadInstaller()
    install(profileFor('persist:browsing-4'))
    const sess = sessionsByPartition.get('persist:browsing-4')
    if (!sess) {
      throw new Error('Expected the browsing session')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the installer registered exactly this handler on the fake session.
    const requestHandler = sess.setPermissionRequestHandler.mock.calls[0]?.[0] as (
      webContents: typeof guest,
      permission: string,
      callback: (allowed: boolean) => void,
      details: { externalURL?: string; requestingUrl?: string; isMainFrame: boolean }
    ) => void
    const guest = {
      id: 9,
      getURL: () => 'https://acme.okta.com/signin',
      mainFrame: {
        framesInSubtree: [
          { url: 'https://login.acme.okta.com/frame', origin: 'https://login.acme.okta.com' }
        ]
      }
    }
    const details = {
      externalURL: 'com-okta-authenticator:/deviceChallenge',
      requestingUrl: 'https://login.acme.okta.com/frame',
      isMainFrame: false
    }
    const decisions: boolean[] = []

    mocks.requestExternalAppLaunch.mockReturnValueOnce(true)
    requestHandler(guest, 'openExternal', (allowed) => decisions.push(allowed), details)
    const [launchGuest, launchUrl, requestingUrl] = mocks.requestExternalAppLaunch.mock.calls[0]
    expect([launchGuest, launchUrl]).toEqual([guest, 'com-okta-authenticator:/deviceChallenge'])
    expect(requestingUrl()).toBe('https://login.acme.okta.com')
    expect(mocks.notifyPermissionDenied).not.toHaveBeenCalled()

    // A link Quirky refuses to ask about keeps the denial notice.
    mocks.requestExternalAppLaunch.mockReturnValueOnce(false)
    requestHandler(guest, 'openExternal', (allowed) => decisions.push(allowed), details)
    expect(mocks.notifyPermissionDenied).toHaveBeenCalledWith(
      expect.objectContaining({ guestWebContentsId: 9, permission: 'openExternal' })
    )
    // Chromium's own launch stays denied either way; Quirky opens the app after the user says yes.
    expect(decisions).toEqual([false, false])
  })

  it('cancels a download from a page an SSH host drives (#29145)', async () => {
    mocks.isRemoteCliDrivenGuest.mockImplementation((id?: number) => id === 42)
    const install = await loadInstaller()
    install(profileFor('persist:browsing-3'))

    expect(fireWillDownload('persist:browsing-3')).toEqual({ cancelled: true })
    expect(mocks.handleGuestWillDownload).not.toHaveBeenCalled()
  })

  it('lets a claimed SSH-host download reach staging instead of desktop Downloads', async () => {
    mocks.isRemoteCliDrivenGuest.mockReturnValueOnce(true)
    mocks.awaitsHostRelayedDownload.mockReturnValueOnce(true)
    const install = await loadInstaller()
    install(profileFor('persist:host-relayed'))

    expect(fireWillDownload('persist:host-relayed')).toEqual({ cancelled: false })
    expect(mocks.handleGuestWillDownload).toHaveBeenCalledWith(
      expect.objectContaining({ guestWebContentsId: 42 })
    )
  })

  it('denies every request and check on a strict partition without WebAuthn handlers', async () => {
    const install = await loadInstaller()
    install(profileFor('quirky-doc-preview'), { permissions: 'deny' })
    const sess = sessionsByPartition.get('quirky-doc-preview')
    if (!sess) {
      throw new Error('Expected the preview session')
    }
    const requestHandler = sess.setPermissionRequestHandler.mock.calls[0]?.[0] as (
      webContents: Electron.WebContents,
      permission: string,
      callback: (allowed: boolean) => void
    ) => void
    const checkHandler = sess.setPermissionCheckHandler.mock.calls[0]?.[0] as (
      webContents: Electron.WebContents,
      permission: string
    ) => boolean
    const displayMediaHandler = sess.setDisplayMediaRequestHandler.mock.calls[0]?.[0] as (
      request: Electron.DisplayMediaRequestHandlerHandlerRequest,
      callback: (streams: { video?: Electron.WebFrameMain; audio?: 'loopback' }) => void
    ) => void

    for (const permission of ['media', 'clipboard-read', 'notifications', 'fullscreen']) {
      let decision: boolean | null = null
      requestHandler({} as Electron.WebContents, permission, (allowed) => (decision = allowed))
      expect(decision).toBe(false)
      expect(checkHandler({} as Electron.WebContents, permission)).toBe(false)
    }
    expect(mocks.installBrowserWebAuthnAccessHandlers).not.toHaveBeenCalled()
    expect(mocks.clearBrowserWebAuthnAccessHandlers).toHaveBeenCalledWith(sess)
    let displayMediaDecision: { video?: Electron.WebFrameMain; audio?: 'loopback' } | null = null
    displayMediaHandler({} as Electron.DisplayMediaRequestHandlerHandlerRequest, (decision) => {
      displayMediaDecision = decision
    })
    expect(displayMediaDecision).toEqual({ video: undefined, audio: undefined })
  })
})
