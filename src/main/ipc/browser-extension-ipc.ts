import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { ipcMain, type WebContents } from 'electron'
import { z } from 'zod'
import {
  BROWSER_EXTENSIONS_CHANNEL,
  CHROME_EXTENSION_ID_PATTERN,
  parseChromeWebStoreExtensionId,
  type BrowserExtensionApproval,
  type BrowserExtensionReply
} from '../../shared/browser-extensions'
import type { BrowserExtensionProfile } from '../browser/extensions/browser-extension-profile'
import { getBrowserExtensionPageTarget } from '../browser/extensions/browser-extension-page-target'
import {
  browserExtensionProfileForId,
  prepareBrowserExtensionPartition
} from '../browser/extensions/browser-extension-sessions'
import { prepareWebStoreExtension } from '../browser/extensions/package/web-store-package'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'

const profileId = z.string().min(1).max(100)
const id = z.string().regex(CHROME_EXTENSION_ID_PATTERN)
const token = z.uuid()
const requestSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('prepareProfile'), partition: z.string().min(1).max(256) }),
  z.object({ kind: z.literal('list'), profileId }),
  z.object({ kind: z.literal('prepareInstall'), profileId, id }),
  z.object({ kind: z.literal('preparePageInstall'), browserPageId: z.string().min(1).max(256) }),
  z.object({ kind: z.literal('approveInstall'), token }),
  z.object({ kind: z.literal('cancelInstall'), token }),
  z.object({ kind: z.literal('setEnabled'), profileId, id, enabled: z.boolean() }),
  z.object({ kind: z.literal('remove'), profileId, id })
])
type PendingInstall = {
  approval: BrowserExtensionApproval
  directory: string
  profile: BrowserExtensionProfile
  stillValid?: () => boolean
  settle: () => void
}

type InstallationAttempt = { abort: () => void; install?: PendingInstall }
const pendingBySender = new WeakMap<WebContents, InstallationAttempt>()
const INSTALL_TIMEOUT_MS = 5 * 60_000

async function prepareInstall(
  sender: WebContents,
  profile: BrowserExtensionProfile,
  extensionId: string,
  fromPage?: { profileLabel: string; stillValid: () => boolean }
): Promise<BrowserExtensionApproval> {
  pendingBySender.get(sender)?.abort()
  const controller = new AbortController()
  let directory: string | undefined
  const pending: InstallationAttempt = {
    abort: () => {
      settle()
      controller.abort()
      if (pending.install) {
        void removeStagedPackage(pending.install.directory)
      }
    }
  }
  const abortOnNavigation = (
    event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>
  ): void => {
    if (event.isMainFrame && !event.isSameDocument) {
      pending.abort()
    }
  }
  const deadline = setTimeout(pending.abort, INSTALL_TIMEOUT_MS)
  deadline.unref()
  function settle(): void {
    clearTimeout(deadline)
    sender.off('did-start-navigation', abortOnNavigation)
    sender.off('destroyed', pending.abort)
    if (pendingBySender.get(sender) === pending) {
      pendingBySender.delete(sender)
    }
  }
  pendingBySender.set(sender, pending)
  sender.on('did-start-navigation', abortOnNavigation)
  sender.once('destroyed', pending.abort)
  try {
    if ((await profile.list()).some((extension) => extension.id === extensionId)) {
      throw new Error('Browser extension is already installed')
    }
    const staging = join(dirname(profile.root), 'staging')
    await mkdir(staging, { recursive: true, mode: 0o700 })
    directory = await mkdtemp(join(staging, 'incoming-'))
    controller.signal.throwIfAborted()
    const metadata = await prepareWebStoreExtension(extensionId, directory, controller.signal)
    controller.signal.throwIfAborted()
    const approval: BrowserExtensionApproval = {
      ...metadata,
      id: extensionId,
      token: randomUUID(),
      ...(fromPage ? { profileLabel: fromPage.profileLabel } : {})
    }
    pending.install = { approval, directory, profile, stillValid: fromPage?.stillValid, settle }
    return approval
  } catch (error) {
    settle()
    if (directory) {
      await removeStagedPackage(directory)
    }
    throw error
  }
}

async function removeStagedPackage(directory: string): Promise<void> {
  await rm(directory, { recursive: true, force: true }).catch(() => {})
}

async function handleRequest(sender: WebContents, raw: unknown): Promise<BrowserExtensionReply> {
  const parsed = requestSchema.safeParse(raw)
  if (!parsed.success) {
    return { ok: false }
  }
  const request = parsed.data
  if (request.kind === 'prepareProfile') {
    await prepareBrowserExtensionPartition(request.partition)
    return { ok: true }
  }
  if (request.kind === 'preparePageInstall') {
    const target = getBrowserExtensionPageTarget(sender, request.browserPageId)
    const url = target?.guest.getURL()
    const extensionId = url ? parseChromeWebStoreExtensionId(url) : null
    if (!target || !extensionId) {
      return { ok: false }
    }
    const { guest, profile, profileLabel } = target
    const approval = await prepareInstall(sender, profile, extensionId, {
      profileLabel,
      stillValid: () => !guest.isDestroyed() && guest.getURL() === url
    })
    return { ok: true, approval }
  }
  if (request.kind === 'approveInstall' || request.kind === 'cancelInstall') {
    const pending = pendingBySender.get(sender)
    const install = pending?.install
    if (!install || install.approval.token !== request.token) {
      return { ok: false }
    }
    install.settle()
    try {
      if (request.kind === 'approveInstall') {
        if (install.stillValid && !install.stillValid()) {
          return { ok: false }
        }
        const {
          token: _token,
          id: extensionId,
          profileLabel: _profileLabel,
          ...metadata
        } = install.approval
        await install.profile.install(extensionId, install.directory, metadata)
        return { ok: true, entries: await install.profile.list() }
      }
      return { ok: true }
    } finally {
      await removeStagedPackage(install.directory)
    }
  }
  const profile = browserExtensionProfileForId(request.profileId)
  if (!profile) {
    return { ok: false }
  }
  if (request.kind === 'prepareInstall') {
    return { ok: true, approval: await prepareInstall(sender, profile, request.id) }
  }
  if (request.kind === 'setEnabled') {
    await profile.setEnabled(request.id, request.enabled)
  } else if (request.kind === 'remove') {
    await profile.remove(request.id)
  }
  return { ok: true, entries: await profile.list() }
}

export function registerBrowserExtensionHandlers(): void {
  ipcMain.removeHandler(BROWSER_EXTENSIONS_CHANNEL)
  ipcMain.handle(
    BROWSER_EXTENSIONS_CHANNEL,
    (event, raw: unknown): Promise<BrowserExtensionReply> => {
      const { sender, senderFrame } = event
      if (!isTrustedBrowserRenderer(sender) || !senderFrame || senderFrame !== sender.mainFrame) {
        return Promise.resolve({ ok: false })
      }
      return handleRequest(sender, raw).catch(() => ({ ok: false }))
    }
  )
}
