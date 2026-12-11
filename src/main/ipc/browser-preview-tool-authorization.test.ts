import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type * as DocPreviewGuestPolicyModule from '../browser/doc-preview-guest-policy'
import type * as TabRegistrationWaitModule from './browser-tab-registration-wait'

const {
  handleMock,
  removeHandlerMock,
  webContentsFromIdMock,
  getAuthorizedGuestMock,
  setGrabModeMock,
  awaitGrabSelectionMock,
  cancelGrabOpMock,
  captureSelectionScreenshotMock,
  extractHoverPayloadMock,
  captureCleanPageMock,
  pickedElementPresentMock,
  setGrabLabelAvoidAreaMock,
  setAnnotationViewportBridgeMock,
  openDevToolsMock,
  setViewportOverrideMock,
  previewAuthoritySpy,
  registrationWaitSpy
} = vi.hoisted(() => ({
  handleMock: vi.fn(),
  removeHandlerMock: vi.fn(),
  webContentsFromIdMock: vi.fn(),
  getAuthorizedGuestMock: vi.fn(),
  setGrabModeMock: vi.fn().mockResolvedValue(true),
  awaitGrabSelectionMock: vi.fn().mockResolvedValue({ opId: 'op', kind: 'cancelled' }),
  cancelGrabOpMock: vi.fn(),
  captureSelectionScreenshotMock: vi.fn().mockResolvedValue(null),
  extractHoverPayloadMock: vi.fn().mockResolvedValue(null),
  captureCleanPageMock: vi.fn().mockResolvedValue(null),
  pickedElementPresentMock: vi.fn().mockResolvedValue(null),
  setGrabLabelAvoidAreaMock: vi.fn().mockResolvedValue(true),
  setAnnotationViewportBridgeMock: vi.fn().mockResolvedValue(true),
  openDevToolsMock: vi.fn().mockResolvedValue(true),
  setViewportOverrideMock: vi.fn().mockResolvedValue(true),
  previewAuthoritySpy: vi.fn(),
  registrationWaitSpy: vi.fn()
}))

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: vi.fn() },
  ipcMain: {
    on: vi.fn(),
    removeAllListeners: vi.fn(),
    removeHandler: removeHandlerMock,
    handle: handleMock
  },
  webContents: { fromId: webContentsFromIdMock }
}))

vi.mock('./ssh/ssh', () => ({ getSshConnectionStore: () => null }))

vi.mock('../browser/browser-manager', () => ({
  browserCertificateTrustController: { proceed: vi.fn(() => ({ ok: true })) },
  browserManager: {
    registerGuest: vi.fn(() => true),
    attachGuestPolicies: vi.fn(),
    unregisterGuest: vi.fn(),
    getGuestWebContentsId: vi.fn(() => null),
    getWebContentsIdByTabId: vi.fn(() => new Map()),
    getWorktreeIdForTab: vi.fn(),
    getAuthorizedGuest: getAuthorizedGuestMock,
    setGrabMode: setGrabModeMock,
    awaitGrabSelection: awaitGrabSelectionMock,
    cancelGrabOp: cancelGrabOpMock,
    captureSelectionScreenshot: captureSelectionScreenshotMock,
    extractHoverPayload: extractHoverPayloadMock,
    captureCleanPage: captureCleanPageMock,
    isGrabPickedElementPresent: pickedElementPresentMock,
    setGrabLabelAvoidArea: setGrabLabelAvoidAreaMock,
    setAnnotationViewportBridge: setAnnotationViewportBridgeMock,
    openDevTools: openDevToolsMock,
    setViewportOverride: setViewportOverrideMock,
    cancelDownload: vi.fn()
  }
}))

// Why the real policy module behind a spy: the point of these tests is which half of the page
// registry a channel reads, so a stub of it would prove nothing about what was consulted.
vi.mock('../browser/doc-preview-guest-policy', async (importOriginal) => {
  const actual = await importOriginal<typeof DocPreviewGuestPolicyModule>()
  return {
    ...actual,
    getWorkspaceDocPageGuest: (browserPageId: string, senderWebContentsId: number) => {
      previewAuthoritySpy(browserPageId, senderWebContentsId)
      return actual.getWorkspaceDocPageGuest(browserPageId, senderWebContentsId)
    }
  }
})

// Why spy rather than stub: the wait is real machinery the browser-page path still depends on;
// only whether a preview target enters it is under test.
vi.mock('./browser-tab-registration-wait', async (importOriginal) => {
  const actual = await importOriginal<typeof TabRegistrationWaitModule>()
  return {
    ...actual,
    waitForNextTabRegistration: (...args: Parameters<typeof actual.waitForNextTabRegistration>) => {
      registrationWaitSpy(args[0])
      return actual.waitForNextTabRegistration(...args)
    }
  }
})

import { registerBrowserHandlers } from './browser'
import { browserManager } from '../browser/browser-manager'
import {
  getWorkspaceDocPageGuest,
  installDocPreviewGuestPolicy
} from '../browser/doc-preview-guest-policy'
import {
  getDocPreviewGrant,
  mintDocPreviewGrant,
  resolveDocPreviewTargetPath,
  revokeAllDocPreviewGrants,
  revokeDocPreviewGrant
} from '../browser/doc-preview-grant-registry'
import {
  BROWSER_SITE_PERMISSIONS_FILE_NAME,
  configureBrowserSitePermissionStore
} from '../browser/browser-site-permission-store'
import { BROWSER_EXTENSION_TAB_MUTATION_ADMIT_CHANNEL } from '../../shared/browser-extension-tab-layout'
import type { BrowserGuestIdleDiscardRequest } from '../../shared/browser-guest-discard-protection'
import {
  buildDocPreviewUrl,
  DOC_PREVIEW_AUTHORIZE_DIRECTORY_CHANNEL
} from '../../shared/doc-preview-scheme'
import { setTrustedBrowserRendererWebContentsId } from './browser-renderer-trust'
import { registerDocPreviewGrantHandlers } from './doc-preview-grant-ipc'

const HOST_RENDERER_ID = 91
const OTHER_RENDERER_ID = 92
/** Mirrors browser-grab-ipc's own wait, so elapsing it here settles the same parked request. */
const GRAB_REGISTRATION_WAIT_MS = 1_000

// Only these invokes can resolve the document guest; the remaining groups do not share that authority.
const TOOL_CHANNELS = [
  'browser:setGrabMode',
  'browser:awaitGrabSelection',
  'browser:cancelGrab',
  'browser:captureSelectionScreenshot',
  'browser:extractHoverPayload',
  'browser:navigateGrabSelection',
  'browser:captureCleanPage',
  'browser:grabPickedElementPresent',
  'browser:setGrabLabelAvoidArea',
  'browser:setAnnotationViewportBridge'
]

const BROWSER_PAGE_CHANNELS = [
  'browser:registerGuest',
  'browser:prepareSshWorkspacePartition',
  'browser:repairGuestRegistration',
  'browser:isGuestRegistered',
  'browser:unregisterGuest',
  'browser:respondWebAuthnAccount',
  'browser:respondPagePrompt',
  'browser:confirmStreamedExternalAppLink',
  'browser:cancelStreamedExternalAppConfirmation',
  'browser:openStreamedExternalAppLink',
  'browser:getPasskeyFallback',
  'browser:cancelPasskeyFallback',
  'browser:proceedCertificate',
  'browser:activeTabChanged',
  'browser:openDevTools',
  'browser:closeDevTools',
  'browser:setDevToolsDockBounds',
  'browser:addWordToDictionary',
  'browser:copyImageAt',
  'browser:setViewportOverride',
  'browser:setPageAudioMuted',
  'browser:getPageSiteDisplay',
  'browser:zoomPage',
  'browser:setPageSiteColorScheme',
  'browser:insertDictationText',
  'browser:publishClientPageMetadata',
  'browser:cancelDownload',
  'browser:extensions:request',
  'browser:extensions:surface',
  'browser:extensions:contextMenuClick',
  'browser:session:listProfiles',
  'browser:session:createProfile',
  'browser:session:deleteProfile',
  'browser:session:ensureManagedProfile',
  'browser:session:importCookies',
  'browser:session:importCookiesForClientHost',
  'browser:session:resolvePartition',
  'browser:session:clearCookies',
  'browser:session:clearCookiesForClientHost',
  'browser:session:clearCookiesForSshHost',
  'browser:session:clearGoogleCookies',
  'browser:session:googleCookieClearTarget',
  'browser:session:importFromBrowserForClientHost',
  'browser:session:clientRouteImportSources',
  'browser:session:detectBrowsers',
  'browser:session:detectBrowsersForClientHost',
  'browser:session:importFromBrowser',
  'browser:session:detectDataSources',
  'browser:session:importDataFromBrowser',
  // Process-wide identity: reads/writes the host's own user-agent choice, never a viewed guest.
  'browser:identity:get',
  'browser:identity:set',
  // Remembered site answers for a browser profile, never a viewed guest.
  'browser:sitePermissions:list',
  'browser:sitePermissions:set'
]

// Discard needs a registered guest and the scheduler's receipt; wake needs a parked paired page.
const PAIRED_GUEST_LIFECYCLE_CHANNELS = ['browser:discardClientGuest', 'browser:wakeClientGuest']

type RendererEvent = { sender: Electron.WebContents; senderFrame: Electron.WebFrameMain }
type Handler = (event: RendererEvent, ...args: unknown[]) => unknown

function registeredHandlers(): Map<string, Handler> {
  const handlers = new Map<string, Handler>()
  for (const [channel, handler] of handleMock.mock.calls as [string, Handler][]) {
    handlers.set(channel, handler)
  }
  return handlers
}

function requireHandler(handlers: Map<string, Handler>, channel: string): Handler {
  const handler = handlers.get(channel)
  if (!handler) {
    throw new Error(`Missing handler for ${channel}`)
  }
  return handler
}

function trustedSender(id: number): RendererEvent {
  // SAFETY: the handlers only use main-frame identity and the renderer properties supplied here.
  const sender = {
    id,
    isDestroyed: () => false,
    getType: () => 'window',
    getURL: () => 'file:///renderer/index.html',
    mainFrame: {}
  } as unknown as Electron.WebContents
  return { sender, senderFrame: sender.mainFrame }
}

let nextDocPageOrdinal = 0

function grantForNewDocPage(browserPageId = `doc-page-${++nextDocPageOrdinal}`) {
  return mintDocPreviewGrant({
    owner: { kind: 'ssh', connectionId: 'scratch-ssh' },
    root: '/scratch/docs',
    entryRelativePath: 'index.html',
    browserPageId
  })
}

/** The fake WebContents a preview's policy installs onto; tools are matched against its identity. */
type PreviewGuestContents = {
  id: number
  isDestroyed: () => boolean
  getURL: () => string
  setAudioMuted: Mock<(muted: boolean) => void>
}

let nextPreviewGuestId = 300

/** A preview guest already showing its document, which is the only state a tool can act in. */
function renderPreviewForGrant(
  grant: { id: string; browserPageId: string },
  hostId: number = HOST_RENDERER_ID
): {
  grantId: string
  browserPageId: string
  contents: PreviewGuestContents
  dispose: () => void
  markContentsDestroyed: () => void
} {
  const browserPageId = grant.browserPageId
  const handlers: Record<string, (...args: never[]) => void> = {}
  const register = (event: string, handler: (...args: never[]) => void): void => {
    handlers[event] = handler
  }
  // Why the guest already reports its URL: the embedder hands a preview over mid-load, so this is
  // the state the policy really installs into.
  const documentUrl = buildDocPreviewUrl(grant.id, 'index.html')
  let contentsDestroyed = false
  const guest = {
    id: ++nextPreviewGuestId,
    isFocused: () => true,
    isDestroyed: () => contentsDestroyed,
    getURL: () => documentUrl,
    setAudioMuted: vi.fn<(muted: boolean) => void>(),
    on: vi.fn(register),
    off: vi.fn(),
    once: vi.fn(register),
    setWindowOpenHandler: vi.fn(),
    setWebRTCIPHandlingPolicy: vi.fn()
  }
  const dispose = installDocPreviewGuestPolicy(guest as never, { id: hostId, send: vi.fn() })
  handlers['did-start-navigation']?.({ url: documentUrl, isMainFrame: true } as never)
  return {
    grantId: grant.id,
    browserPageId,
    contents: guest,
    dispose,
    // Why without the `destroyed` event: Chromium tears the contents down before main runs that
    // listener, so this is the window the authority has to answer for on its own.
    markContentsDestroyed: () => {
      contentsDestroyed = true
    }
  }
}

function liveRenderedPreview(
  hostId: number = HOST_RENDERER_ID
): ReturnType<typeof renderPreviewForGrant> {
  return renderPreviewForGrant(grantForNewDocPage(), hostId)
}

/** Minimal well-formed args per channel, so a refusal is authorization and not shape validation. */
function toolArgs(channel: string, browserPageId: string): Record<string, unknown> {
  switch (channel) {
    case 'browser:setGrabMode':
      return { browserPageId, enabled: true }
    case 'browser:awaitGrabSelection':
      return { browserPageId, opId: 'op-1' }
    case 'browser:captureSelectionScreenshot':
      return { browserPageId, rect: { x: 0, y: 0, width: 10, height: 10 } }
    case 'browser:navigateGrabSelection':
      return { browserPageId, direction: 'up' }
    case 'browser:captureCleanPage':
      return { browserPageId, requestId: 'capture-1' }
    case 'browser:grabPickedElementPresent':
      return { browserPageId, selectionId: 'selection-1' }
    case 'browser:setGrabLabelAvoidArea':
      return { browserPageId, area: null }
    case 'browser:setAnnotationViewportBridge':
      return {
        browserPageId,
        enabled: true,
        emitViewport: true,
        markers: [],
        token: 'annotation-bridge-token-1'
      }
    default:
      return { browserPageId }
  }
}

/** The viewport bridge is handed a resolver rather than the contents, so unwrap one call argument. */
function resolvesToGuest(argument: unknown, guest: PreviewGuestContents): boolean {
  return argument === guest || (typeof argument === 'function' && argument() === guest)
}

const GUEST_RECEIVING_MOCKS = [
  setGrabModeMock,
  awaitGrabSelectionMock,
  captureSelectionScreenshotMock,
  extractHoverPayloadMock,
  captureCleanPageMock,
  pickedElementPresentMock,
  setGrabLabelAvoidAreaMock,
  setAnnotationViewportBridgeMock
]

beforeEach(() => {
  vi.stubEnv('ELECTRON_RENDERER_URL', '')
  // Why before clearing: revoking the previous test's grants disposes their page state through the
  // mocked manager, and those calls belong to that test, not this one.
  revokeAllDocPreviewGrants()
  vi.clearAllMocks()
  vi.mocked(browserManager.getGuestWebContentsId).mockReturnValue(null)
  webContentsFromIdMock.mockReturnValue({ isDestroyed: () => false })
  // Why the mocked manager still answers for documents: this file's subject is which channels may
  // reach a document guest, not how the manager splits its registry — that lives in
  // browser-manager-guest-policy-profile.test.ts, against the real manager.
  getAuthorizedGuestMock.mockImplementation((browserPageId: string, senderWebContentsId: number) =>
    getWorkspaceDocPageGuest(browserPageId, senderWebContentsId)
  )
  setGrabModeMock.mockResolvedValue(true)
  awaitGrabSelectionMock.mockResolvedValue({ opId: 'op-1', kind: 'cancelled' })
  captureSelectionScreenshotMock.mockResolvedValue(null)
  extractHoverPayloadMock.mockResolvedValue(null)
  setAnnotationViewportBridgeMock.mockResolvedValue(true)
  registerBrowserHandlers()
  // Why fake timers for the whole file: a tool asking for a page whose guest has not attached parks
  // in the registration wait, and several cases here are exactly the ones that never attach. Real
  // time would spend that wait for each of them.
  vi.useFakeTimers()
})

afterEach(() => {
  setTrustedBrowserRendererWebContentsId(null)
  vi.useRealTimers()
})

/** Settles a tool request, elapsing the registration wait it may be parked in. */
async function settle<T>(pending: Promise<T> | T | undefined): Promise<T | undefined> {
  await vi.advanceTimersByTimeAsync(GRAB_REGISTRATION_WAIT_MS)
  return pending
}

describe('doc preview tool authorization', () => {
  it('classifies every registered browser invoke by its authority', () => {
    const registered = [...registeredHandlers().keys()].sort()
    const classified = [
      ...TOOL_CHANNELS,
      ...BROWSER_PAGE_CHANNELS,
      ...PAIRED_GUEST_LIFECYCLE_CHANNELS,
      // Only a pending extension mutation for the exact renderer document can be admitted.
      BROWSER_EXTENSION_TAB_MUTATION_ADMIT_CHANNEL
    ].sort()

    expect(registered).toEqual(classified)
  })

  it('keeps approved preview scope separate from guest lifecycle and profile state across replacement', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'quirky-preview-inventory-'))
    configureBrowserSitePermissionStore(scratch)
    try {
      setTrustedBrowserRendererWebContentsId(HOST_RENDERER_ID)
      registerDocPreviewGrantHandlers()
      const handlers = registeredHandlers()
      const host = trustedSender(HOST_RENDERER_ID)
      const other = trustedSender(OTHER_RENDERER_ID)
      const grant = grantForNewDocPage()
      const { browserPageId } = grant
      const target = { browserPageId }
      const asset = 'styles/scratch.css'
      const authorize = requireHandler(handlers, DOC_PREVIEW_AUTHORIZE_DIRECTORY_CHANNEL)
      const hover = requireHandler(handlers, 'browser:extractHoverPayload')
      const mute = requireHandler(handlers, 'browser:setPageAudioMuted')
      const discard = requireHandler(handlers, 'browser:discardClientGuest')
      const wake = requireHandler(handlers, 'browser:wakeClientGuest')
      const admit = requireHandler(handlers, BROWSER_EXTENSION_TAB_MUTATION_ADMIT_CHANNEL)
      const resolvePartition = requireHandler(handlers, 'browser:session:resolvePartition')
      const setPermission = requireHandler(handlers, 'browser:sitePermissions:set')
      const permission = {
        profileId: 'default',
        origin: 'https://scratch.invalid',
        permission: 'camera',
        decision: 'block'
      }
      const ordinaryGuest = { isDestroyed: () => false, setAudioMuted: vi.fn() }
      const previewGuests = new Map<number, PreviewGuestContents>()
      vi.mocked(browserManager.getGuestWebContentsId).mockImplementation((pageId) =>
        pageId === 'scratch-browser-page' ? 41 : null
      )
      webContentsFromIdMock.mockImplementation((id: number) =>
        id === 41 ? ordinaryGuest : previewGuests.get(id)
      )
      expect(mute(host, { browserPageId: 'scratch-browser-page', muted: true })).toBe(true)
      expect(ordinaryGuest.setAudioMuted).toHaveBeenCalledExactlyOnceWith(true)
      expect(resolvePartition(host, { profileId: 'default' })).toEqual(expect.any(String))
      expect(setPermission(host, permission)).toEqual([
        { origin: permission.origin, decisions: { camera: 'block' } }
      ])
      const storePath = join(scratch, BROWSER_SITE_PERMISSIONS_FILE_NAME)
      const savedPermissions = readFileSync(storePath)

      const expectOrdinaryActionsRefused = async (sender: RendererEvent, guestId: number) => {
        const environmentId = 'scratch-environment'
        const request: BrowserGuestIdleDiscardRequest = {
          browserPageId,
          webContentsId: guestId,
          generation: 1,
          visible: false,
          policyToken: { rendererId: sender.sender.id, generation: 1, attempt: 1 }
        }
        expect(mute(sender, { ...target, muted: true })).toBe(false)
        expect(discard(sender, environmentId, request)).toBe(false)
        await expect(
          wake(sender, { ...target, environmentId, pageHostGeneration: 1 })
        ).resolves.toBe(false)
        expect(admit(sender, grant.id)).toBe(false)
        expect(resolvePartition(sender, { profileId: grant.id })).toBeNull()
        expect(setPermission(sender, { ...permission, profileId: grant.id })).toEqual([])
      }

      const original = renderPreviewForGrant(grant)
      expect(resolveDocPreviewTargetPath(grant, asset)).toBeNull()
      expect(authorize(host, grant.id, asset)).toBe(true)
      expect(resolveDocPreviewTargetPath(grant, asset)).toBe('/scratch/docs/styles/scratch.css')

      const replacement = renderPreviewForGrant(grant)
      previewGuests.set(replacement.contents.id, replacement.contents)
      expect(replacement.contents.getURL()).toBe(original.contents.getURL())
      original.dispose()
      await expectOrdinaryActionsRefused(host, replacement.contents.id)
      expect(previewAuthoritySpy).not.toHaveBeenCalled()
      await expect(hover(host, target)).resolves.toEqual({
        ok: false,
        reason: 'No element hovered'
      })
      expect(extractHoverPayloadMock).toHaveBeenCalledExactlyOnceWith(
        browserPageId,
        replacement.contents
      )
      expect(resolveDocPreviewTargetPath(grant, asset)).toBe('/scratch/docs/styles/scratch.css')
      expect(replacement.contents.setAudioMuted).not.toHaveBeenCalled()

      await expect(hover(other, target)).resolves.toEqual({ ok: false, reason: 'Not authorized' })
      await expectOrdinaryActionsRefused(other, replacement.contents.id)
      expect(authorize(other, grant.id, 'other/scratch.css')).toBe(false)
      expect(resolveDocPreviewTargetPath(grant, 'other/scratch.css')).toBeNull()
      expect(setPermission(other, { ...permission, decision: 'allow' })).toEqual([])

      expect(revokeDocPreviewGrant(grant.id)).toBe(true)
      await expect(hover(host, target)).resolves.toEqual({ ok: false, reason: 'Guest not ready' })
      const fresh = grantForNewDocPage(browserPageId)
      const freshPreview = renderPreviewForGrant(fresh)
      previewGuests.set(freshPreview.contents.id, freshPreview.contents)
      replacement.dispose()
      expect(authorize(host, grant.id, asset)).toBe(false)
      expect(getDocPreviewGrant(grant.id)).toBeNull()
      expect(resolveDocPreviewTargetPath(fresh, 'index.html')).toBe('/scratch/docs/index.html')
      expect(resolveDocPreviewTargetPath(fresh, asset)).toBeNull()
      await expectOrdinaryActionsRefused(host, freshPreview.contents.id)
      await expect(hover(host, target)).resolves.toEqual({
        ok: false,
        reason: 'No element hovered'
      })
      expect(extractHoverPayloadMock.mock.calls).toEqual([
        [browserPageId, replacement.contents],
        [browserPageId, freshPreview.contents]
      ])
      expect(freshPreview.contents.setAudioMuted).not.toHaveBeenCalled()
      expect(ordinaryGuest.setAudioMuted).toHaveBeenCalledTimes(1)
      expect(readFileSync(storePath)).toEqual(savedPermissions)
      freshPreview.dispose()
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })

  it.each(TOOL_CHANNELS)('drives the preview guest from %s', async (channel) => {
    const preview = liveRenderedPreview()
    const handler = registeredHandlers().get(channel)

    await handler?.(trustedSender(HOST_RENDERER_ID), toolArgs(channel, preview.browserPageId))

    // Why assert on the guest and not on a return value: the whole point of the seam is which
    // WebContents the tool ends up acting on.
    const receivedGuest = GUEST_RECEIVING_MOCKS.some((mock) =>
      mock.mock.calls.some((args) => args.some((arg) => resolvesToGuest(arg, preview.contents)))
    )
    expect(receivedGuest || cancelGrabOpMock.mock.calls.length > 0).toBe(true)
  })

  // The load-bearing containment claim: page and session management never reads the document half
  // of the registry, so a document page can never be resolved as, or managed like, a browsing one.
  // Nothing here is a per-channel guard — a document guest is simply not in the map these read.
  it.each(BROWSER_PAGE_CHANNELS)('never reads the document registry from %s', async (channel) => {
    const preview = liveRenderedPreview()
    const handler = registeredHandlers().get(channel)

    try {
      await handler?.(trustedSender(HOST_RENDERER_ID), {
        browserPageId: preview.browserPageId,
        profileId: preview.browserPageId,
        environmentId: preview.browserPageId,
        sshTargetId: preview.browserPageId,
        text: 'dictated text'
      })
    } catch {
      // A malformed-for-this-channel payload may throw; the claim is about which registry was read.
    }

    expect(previewAuthoritySpy).not.toHaveBeenCalled()
  })

  it.each(TOOL_CHANNELS)(
    'refuses %s from a renderer that does not host the preview',
    async (channel) => {
      const preview = liveRenderedPreview()
      const handler = registeredHandlers().get(channel)

      await settle(
        handler?.(trustedSender(OTHER_RENDERER_ID), toolArgs(channel, preview.browserPageId))
      )

      for (const mock of [...GUEST_RECEIVING_MOCKS, cancelGrabOpMock]) {
        expect(mock).not.toHaveBeenCalled()
      }
    }
  )

  it.each(TOOL_CHANNELS)('refuses %s for a page no preview rendered', async (channel) => {
    const handler = registeredHandlers().get(channel)

    await settle(
      handler?.(trustedSender(HOST_RENDERER_ID), toolArgs(channel, 'doc-page-unrendered'))
    )

    for (const mock of [...GUEST_RECEIVING_MOCKS, cancelGrabOpMock]) {
      expect(mock).not.toHaveBeenCalled()
    }
  })

  // Why the contents check has to be its own condition: the grant is still live and the sender is
  // still the host, so nothing else in the authority notices that the guest is gone.
  it.each(TOOL_CHANNELS)('refuses %s once the preview contents are destroyed', async (channel) => {
    const preview = liveRenderedPreview()
    preview.markContentsDestroyed()
    const handler = registeredHandlers().get(channel)

    await settle(
      handler?.(trustedSender(HOST_RENDERER_ID), toolArgs(channel, preview.browserPageId))
    )

    for (const mock of [...GUEST_RECEIVING_MOCKS, cancelGrabOpMock]) {
      expect(mock).not.toHaveBeenCalled()
    }
  })

  // Why this inverts what the split registries used to assert: a document page now registers under
  // its own id, so the wait is reachable and useful — a tool opened while the guest is still
  // attaching parks here instead of answering not-ready at the reader.
  it('waits for a document page whose guest has not attached yet, and arms when it does', async () => {
    const grant = grantForNewDocPage()
    const handler = registeredHandlers().get('browser:setGrabMode')

    const pending = handler?.(trustedSender(HOST_RENDERER_ID), {
      browserPageId: grant.browserPageId,
      enabled: true
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(registrationWaitSpy).toHaveBeenCalledWith(grant.browserPageId)

    const preview = renderPreviewForGrant(grant)

    await expect(pending).resolves.toEqual({ ok: true })
    expect(setGrabModeMock.mock.calls[0]?.slice(0, 3)).toEqual([
      grant.browserPageId,
      true,
      preview.contents
    ])
  })

  it('cancels a request still waiting for its preview to register without arming late', async () => {
    const { id, browserPageId } = grantForNewDocPage()
    const handlers = registeredHandlers()
    const sender = trustedSender(HOST_RENDERER_ID)
    const requestId = 'arm-in-flight'
    const pending = handlers.get('browser:setGrabMode')?.(sender, {
      browserPageId,
      requestId,
      enabled: true
    })

    expect(handlers.get('browser:cancelGrab')?.(sender, { browserPageId, requestId })).toBe(true)
    renderPreviewForGrant({ id, browserPageId })

    await expect(pending).resolves.toEqual({ ok: false, reason: 'not-ready' })
    expect(setGrabModeMock).not.toHaveBeenCalled()
  })

  it('does not cancel the replacement picker from an older request', async () => {
    const { browserPageId } = liveRenderedPreview()
    const handlers = registeredHandlers()
    const sender = trustedSender(HOST_RENDERER_ID)
    const enable = handlers.get('browser:setGrabMode')
    const cancel = handlers.get('browser:cancelGrab')
    await enable?.(sender, { browserPageId, requestId: 'first', enabled: true })
    await enable?.(sender, { browserPageId, requestId: 'replacement', enabled: true })
    cancelGrabOpMock.mockClear()

    expect(cancel?.(sender, { browserPageId, requestId: 'first' })).toBe(false)
    expect(cancel?.(sender, { browserPageId })).toBe(false)
    expect(cancelGrabOpMock).not.toHaveBeenCalled()
  })

  // The absence half, with the same presence precondition: a page nothing ever renders still gives
  // the reader an answer rather than hanging on the full timeout.
  it('answers not-ready once the wait for an unrendered page elapses', async () => {
    const handler = registeredHandlers().get('browser:setGrabMode')

    await expect(
      settle(
        handler?.(trustedSender(HOST_RENDERER_ID), {
          browserPageId: 'doc-page-never-rendered',
          enabled: true
        })
      )
    ).resolves.toEqual({ ok: false, reason: 'not-ready' })
  })

  it('still waits for a browser page whose registration may be in flight', async () => {
    const handler = registeredHandlers().get('browser:setGrabMode')

    await settle(
      handler?.(trustedSender(HOST_RENDERER_ID), {
        browserPageId: 'browser-page-1',
        enabled: true
      })
    )

    expect(registrationWaitSpy).toHaveBeenCalledWith('browser-page-1')
  })

  // Why the grant and not the guest: a preview withdraws by revoking, which is also what a
  // re-mint does, and nothing else tells main that this tool target will never be used again.
  it('disposes the grab state a preview target accumulated when its grant is revoked', async () => {
    const preview = liveRenderedPreview()
    const handler = registeredHandlers().get('browser:setGrabMode')
    await handler?.(trustedSender(HOST_RENDERER_ID), {
      browserPageId: preview.browserPageId,
      enabled: true
    })
    cancelGrabOpMock.mockClear()

    revokeDocPreviewGrant(preview.grantId)

    expect(cancelGrabOpMock).toHaveBeenCalledWith(preview.browserPageId, 'evicted')
  })

  // Why both halves of this door: the manager refuses a preview id on its own, but the grab
  // disposal beside it takes a renderer-supplied id, and the intent it drops is compared by
  // identity — dropping it makes the grab settle ok without ever arming the guest.
  it('leaves an in-flight preview grab armed when unregisterGuest names its target', async () => {
    const preview = liveRenderedPreview()
    const handlers = registeredHandlers()
    const pending = handlers.get('browser:setGrabMode')?.(trustedSender(HOST_RENDERER_ID), {
      browserPageId: preview.browserPageId,
      enabled: true
    })

    // Why synchronously here: the intent is recorded before the queued operation runs, so this is
    // the exact window in which a disposal at this door would be invisible to the caller.
    const unregistered = handlers.get('browser:unregisterGuest')?.(
      trustedSender(HOST_RENDERER_ID),
      { browserPageId: preview.browserPageId }
    )

    // Why the guest and not the result: a dropped intent settles as ok either way, so only the
    // guest actually being driven separates an armed grab from a silent no-op.
    await expect(pending).resolves.toEqual({ ok: true })
    expect(setGrabModeMock.mock.calls[0]?.slice(0, 3)).toEqual([
      preview.browserPageId,
      true,
      preview.contents
    ])
    expect(unregistered).toBe(false)
    expect(vi.mocked(browserManager.unregisterGuest)).not.toHaveBeenCalled()
  })

  // The converse, so the guard above cannot be widened into a door that stops closing tabs.
  it('still disposes a browser page grab through the same door', async () => {
    getAuthorizedGuestMock.mockReturnValue({ isDestroyed: () => false, on: vi.fn(), off: vi.fn() })
    const handlers = registeredHandlers()
    const pending = handlers.get('browser:setGrabMode')?.(trustedSender(HOST_RENDERER_ID), {
      browserPageId: 'browser-page-1',
      enabled: true
    })

    const unregistered = handlers.get('browser:unregisterGuest')?.(
      trustedSender(HOST_RENDERER_ID),
      { browserPageId: 'browser-page-1' }
    )

    expect(unregistered).toBe(true)
    await expect(pending).resolves.toEqual({ ok: true })
    expect(setGrabModeMock).not.toHaveBeenCalled()
    expect(vi.mocked(browserManager.unregisterGuest)).toHaveBeenCalledWith('browser-page-1')
  })

  // Why with a live preview standing beside it: the halves are looked up in one door now, so the
  // thing to prove is that a browsing id is not answered by whatever document happens to be open.
  it('never hands a browsing page id the guest of a document that is open', async () => {
    const preview = liveRenderedPreview()
    const handler = registeredHandlers().get('browser:extractHoverPayload')

    await handler?.(trustedSender(HOST_RENDERER_ID), { browserPageId: 'browser-page-1' })

    expect(getAuthorizedGuestMock).toHaveBeenCalledWith('browser-page-1', HOST_RENDERER_ID)
    expect(previewAuthoritySpy).toHaveBeenCalledWith('browser-page-1', HOST_RENDERER_ID)
    expect(extractHoverPayloadMock).not.toHaveBeenCalled()
    // The presence half: the same channel does reach that guest under the page it really renders.
    await handler?.(trustedSender(HOST_RENDERER_ID), { browserPageId: preview.browserPageId })
    expect(extractHoverPayloadMock).toHaveBeenCalledWith(preview.browserPageId, preview.contents)
  })
})
