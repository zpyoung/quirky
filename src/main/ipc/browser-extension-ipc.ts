import { randomUUID } from 'node:crypto'
import { ipcMain, type WebContents } from 'electron'
import { z } from 'zod'
import type { BrowserDataImportSource } from '../../shared/browser-data-import'
import {
  BROWSER_EXTENSIONS_CHANNEL,
  CHROME_EXTENSION_ID_PATTERN,
  compareBrowserExtensionVersions,
  parseChromeWebStoreExtensionId,
  type BrowserExtensionApproval,
  type BrowserExtensionImportBatchResult,
  type BrowserExtensionPermissions,
  type BrowserExtensionReply
} from '../../shared/browser-extensions'
import { selectedChromiumExtensionCandidates } from '../browser/browser-extension-import-sources'
import type { BrowserExtensionProfile } from '../browser/extensions/browser-extension-profile'
import { getBrowserExtensionPageTarget } from '../browser/extensions/browser-extension-page-target'
import {
  browserExtensionProfileForId,
  prepareBrowserExtensionPartition
} from '../browser/extensions/browser-extension-sessions'
import {
  createBrowserExtensionStage,
  removeStagedBrowserExtension
} from '../browser/extensions/browser-extension-staging'
import { prepareWebStoreExtension } from '../browser/extensions/package/web-store-package'
import { isTrustedBrowserMainFrame } from './browser-renderer-trust'

function addedExtensionAccess(
  next: BrowserExtensionPermissions,
  previous: BrowserExtensionPermissions
): BrowserExtensionPermissions {
  const added = (values: readonly string[] = [], prior: readonly string[] = []): string[] => {
    if (!values.length) {
      return []
    }
    const existing = new Set(prior)
    return values.filter((value) => !existing.has(value))
  }
  // With no externally_connectable declaration, Chromium accepts messages from any extension.
  const previousSenders = previous.externallyConnectable?.extensionIds ?? ['*']
  const nextSenders = next.externallyConnectable?.extensionIds ?? ['*']
  return {
    permissions: added(next.permissions, previous.permissions),
    hostPermissions: added(next.hostPermissions, previous.hostPermissions),
    optionalPermissions: added(next.optionalPermissions, previous.optionalPermissions),
    optionalHostPermissions: added(next.optionalHostPermissions, previous.optionalHostPermissions),
    externallyConnectable: {
      sites: added(next.externallyConnectable?.sites, previous.externallyConnectable?.sites),
      extensionIds: previousSenders.includes('*') ? [] : added(nextSenders, previousSenders)
    }
  }
}

const profileId = z.string().min(1).max(100)
const id = z.string().regex(CHROME_EXTENSION_ID_PATTERN)
const token = z.uuid()
const requestSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('prepareProfile'), partition: z.string().min(1).max(256) }),
  z.object({ kind: z.literal('list'), profileId }),
  z.object({ kind: z.literal('prepareInstall'), profileId, id }),
  z.object({ kind: z.literal('preparePageInstall'), browserPageId: z.string().min(1).max(256) }),
  z.object({ kind: z.literal('prepareUpdate'), profileId, id }),
  z.object({ kind: z.literal('prepareImport'), token, id }),
  z.object({ kind: z.literal('cancelImport'), token }),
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

type InstallationAttempt = {
  abort: () => void
  importSignal?: AbortSignal
  install?: PendingInstall
}

type ExtensionImportBatch = {
  token: string
  ids: Set<string>
  profile: BrowserExtensionProfile
  signal: AbortSignal
  stop: () => void
}
const pendingBySender = new WeakMap<WebContents, InstallationAttempt>()
const importsBySender = new WeakMap<WebContents, ExtensionImportBatch>()
const INSTALL_TIMEOUT_MS = 5 * 60_000

function watchRendererLifetime(sender: WebContents, stop: () => void): () => void {
  const abortOnNavigation = (
    event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>
  ): void => {
    if (event.isMainFrame && !event.isSameDocument) {
      stop()
    }
  }
  sender.on('did-start-navigation', abortOnNavigation)
  sender.once('destroyed', stop)
  sender.once('render-process-gone', stop)
  return () => {
    sender.off('did-start-navigation', abortOnNavigation)
    sender.off('destroyed', stop)
    sender.off('render-process-gone', stop)
  }
}

export async function startBrowserExtensionImport(
  sender: WebContents,
  profileId: string,
  source: BrowserDataImportSource,
  ids: string[]
): Promise<BrowserExtensionImportBatchResult> {
  const profile = browserExtensionProfileForId(profileId)
  if (!profile) {
    return { ok: false, reason: 'destination-unavailable' }
  }
  importsBySender.get(sender)?.stop()
  const controller = new AbortController()
  const batch: ExtensionImportBatch = {
    token: randomUUID(),
    ids: new Set(ids),
    profile,
    signal: controller.signal,
    stop: () => {
      unwatch()
      if (importsBySender.get(sender) === batch) {
        importsBySender.delete(sender)
      }
      controller.abort()
    }
  }
  const unwatch = watchRendererLifetime(sender, batch.stop)
  importsBySender.set(sender, batch)
  try {
    const candidates = await selectedChromiumExtensionCandidates(source, batch.signal)
    batch.signal.throwIfAborted()
    const eligible = new Set(candidates.map(({ id }) => id))
    if (ids.some((id) => !eligible.has(id))) {
      batch.stop()
      return { ok: false, reason: 'source-changed' }
    }
    return { ok: true, token: batch.token }
  } catch {
    batch.stop()
    return { ok: false, reason: 'unavailable' }
  }
}

async function prepareInstall(
  sender: WebContents,
  profile: BrowserExtensionProfile,
  extensionId: string,
  options: {
    importSignal?: AbortSignal
    updating?: boolean
    profileLabel?: string
    stillValid?: () => boolean
  } = {}
): Promise<BrowserExtensionApproval | null> {
  const { importSignal, updating } = options
  pendingBySender.get(sender)?.abort()
  const controller = new AbortController()
  let directory: string | undefined
  const pending: InstallationAttempt = {
    importSignal,
    abort: () => {
      settle()
      controller.abort()
      if (pending.install) {
        void removeStagedBrowserExtension(pending.install.directory)
      }
    }
  }
  const deadline = setTimeout(pending.abort, INSTALL_TIMEOUT_MS)
  deadline.unref()
  const unwatch = watchRendererLifetime(sender, pending.abort)
  function settle(): void {
    clearTimeout(deadline)
    unwatch()
    importSignal?.removeEventListener('abort', pending.abort)
    if (pendingBySender.get(sender) === pending) {
      pendingBySender.delete(sender)
    }
  }
  pendingBySender.set(sender, pending)
  importSignal?.addEventListener('abort', pending.abort, { once: true })
  try {
    importSignal?.throwIfAborted()
    const existing = (await profile.list()).find((extension) => extension.id === extensionId)
    if (existing && !updating) {
      settle()
      return null
    }
    if (!existing && updating) {
      throw new Error('The installed browser extension changed')
    }
    controller.signal.throwIfAborted()
    directory = await createBrowserExtensionStage()
    controller.signal.throwIfAborted()
    const metadata = await prepareWebStoreExtension(extensionId, directory, controller.signal)
    controller.signal.throwIfAborted()
    if (existing && !(compareBrowserExtensionVersions(metadata.version, existing.version) > 0)) {
      settle()
      await removeStagedBrowserExtension(directory)
      return null
    }
    const approval: BrowserExtensionApproval = {
      ...metadata,
      id: extensionId,
      token: randomUUID(),
      ...(existing
        ? {
            previousVersion: existing.version,
            addedAccess: addedExtensionAccess(metadata, existing)
          }
        : {}),
      ...(options.profileLabel ? { profileLabel: options.profileLabel } : {})
    }
    pending.install = { approval, directory, profile, stillValid: options.stillValid, settle }
    return approval
  } catch (error) {
    settle()
    if (directory) {
      await removeStagedBrowserExtension(directory)
    }
    throw error
  }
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
      stillValid: () => {
        const current = getBrowserExtensionPageTarget(sender, request.browserPageId)
        return current?.guest === guest && current.profile === profile && guest.getURL() === url
      }
    })
    return approval ? { ok: true, approval } : { ok: true, alreadyInstalled: true }
  }
  if (request.kind === 'prepareImport' || request.kind === 'cancelImport') {
    const batch = importsBySender.get(sender)
    if (!batch || batch.token !== request.token) {
      return { ok: false }
    }
    if (request.kind === 'cancelImport') {
      batch.stop()
      return { ok: true }
    }
    if (
      pendingBySender.get(sender)?.importSignal === batch.signal ||
      !batch.ids.delete(request.id)
    ) {
      return { ok: false }
    }
    const approval = await prepareInstall(sender, batch.profile, request.id, {
      importSignal: batch.signal
    })
    return approval ? { ok: true, approval } : { ok: true, alreadyInstalled: true }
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
          previousVersion,
          addedAccess: _addedAccess,
          ...metadata
        } = install.approval
        await install.profile.install(extensionId, install.directory, metadata, previousVersion)
        return { ok: true, entries: await install.profile.list() }
      }
      return { ok: true }
    } finally {
      await removeStagedBrowserExtension(install.directory)
    }
  }
  const profile = browserExtensionProfileForId(request.profileId)
  if (!profile) {
    return { ok: false }
  }
  if (request.kind === 'prepareInstall' || request.kind === 'prepareUpdate') {
    const updating = request.kind === 'prepareUpdate'
    const approval = await prepareInstall(sender, profile, request.id, { updating })
    return approval
      ? { ok: true, approval }
      : updating
        ? { ok: true, upToDate: true }
        : { ok: false }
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
      if (!isTrustedBrowserMainFrame(event)) {
        return Promise.resolve({ ok: false })
      }
      return handleRequest(event.sender, raw).catch(() => ({ ok: false }))
    }
  )
}
