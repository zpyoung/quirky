import { z } from 'zod'
import { QUIRKY_BROWSER_BLANK_URL } from '../../../../shared/constants'
import { redactKagiSessionToken } from '../../../../shared/browser-url'
import {
  extensionTabId,
  getExtensionTab,
  type ExtensionCaller,
  type ExtensionTab,
  type ExtensionTabSnapshot
} from './tabs-api'

const maybeTabId = extensionTabId.nullable().optional()
const url = z.string().max(8192)
const optionalFlag = z.boolean().optional()
const update = z.strictObject({
  url: url.optional(),
  muted: optionalFlag,
  active: optionalFlag,
  selected: optionalFlag,
  highlighted: optionalFlag
})
const reload = z.strictObject({ bypassCache: optionalFlag }).optional()
const create = z
  .strictObject({
    url: url.optional(),
    active: optionalFlag,
    selected: optionalFlag,
    windowId: z.number().int().min(-2).optional(),
    openerTabId: extensionTabId.optional()
  })
  .optional()
const tabIds = z.union([extensionTabId, z.array(extensionTabId).min(1).max(64)])
const move = z.strictObject({
  windowId: z.number().int().min(-2).optional(),
  index: z.number().int().min(-1)
})
export const tabOperationCalls = [
  z.strictObject({
    method: z.literal('tabs.update'),
    args: z.union([z.tuple([update]), z.tuple([maybeTabId, update])])
  }),
  z.strictObject({
    method: z.literal('tabs.reload'),
    args: z.union([z.tuple([reload]), z.tuple([maybeTabId, reload])])
  }),
  z.strictObject({ method: z.literal('tabs.goBack'), args: z.tuple([maybeTabId]) }),
  z.strictObject({ method: z.literal('tabs.goForward'), args: z.tuple([maybeTabId]) }),
  z.strictObject({ method: z.literal('tabs.detectLanguage'), args: z.tuple([maybeTabId]) }),
  z.strictObject({ method: z.literal('tabs.create'), args: z.tuple([create]) }),
  z.strictObject({ method: z.literal('tabs.duplicate'), args: z.tuple([extensionTabId]) }),
  z.strictObject({ method: z.literal('tabs.move'), args: z.tuple([tabIds, move]) }),
  z.strictObject({
    method: z.literal('tabs.discard'),
    args: z.union([z.tuple([]), z.tuple([maybeTabId])])
  }),
  z.strictObject({
    method: z.literal('tabs.remove'),
    args: z.tuple([z.union([extensionTabId, z.array(extensionTabId).max(64)])])
  })
] as const

type TabOperation = z.infer<(typeof tabOperationCalls)[number]>
export type BrowserTabLifecycle = {
  create: (source: Electron.WebContents, url: string, authorized: () => boolean) => Promise<number>
  remove: (guest: Electron.WebContents, authorized: () => boolean) => Promise<void>
  move?: (
    guests: readonly Electron.WebContents[],
    destination: { nearPageId: string; before: boolean },
    authorized: () => boolean
  ) => Promise<void>
  discard?: (tab: ExtensionTab, authorized: () => boolean) => Promise<boolean>
}

export class TabOperationError extends Error {}

function requireTab(
  snapshot: ExtensionTabSnapshot,
  session: object,
  id?: number | null,
  windowId = snapshot.currentWindowId
): ExtensionTab & { guest: Electron.WebContents } {
  const tab =
    id == null
      ? snapshot.tabs.find((entry) => entry.active && entry.windowId === windowId)
      : snapshot.tabs.find((entry) => entry.id === id)
  const guest = tab?.guest
  if (!tab || !guest || guest.isDestroyed() || guest.session !== session) {
    throw new TabOperationError(id == null ? 'No active tab' : `No tab with id: ${id}.`)
  }
  return { ...tab, guest }
}

function openableUrl(raw: string): string | null {
  if (raw === 'about:blank' || raw === QUIRKY_BROWSER_BLANK_URL) {
    return QUIRKY_BROWSER_BLANK_URL
  }
  try {
    const url = new URL(raw)
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password
      ? url.href
      : null
  } catch {
    return null
  }
}

function requireOpenableUrl(raw: string): string {
  const url = openableUrl(raw)
  if (!url) {
    throw new TabOperationError('Cannot open this URL in a browser tab')
  }
  return url
}

function requireLifecycle(lifecycle: BrowserTabLifecycle | undefined): BrowserTabLifecycle {
  if (!lifecycle) {
    throw new TabOperationError('Browser tab layout is unavailable')
  }
  return lifecycle
}

export async function dispatchTabOperation(
  call: TabOperation,
  caller: ExtensionCaller,
  session: object,
  readTabs: () => ExtensionTabSnapshot,
  authorized: () => boolean,
  lifecycle: BrowserTabLifecycle | undefined
): Promise<unknown> {
  const snapshot = readTabs()
  const { method, args } = call
  switch (method) {
    case 'tabs.update': {
      const [id, properties] = args.length === 1 ? [null, args[0]] : args
      const { id: tabId, guest, active } = requireTab(snapshot, session, id)
      if (((properties.active ?? properties.selected) || properties.highlighted) && !active) {
        throw new TabOperationError('A background extension cannot select a browser tab')
      }
      const url = properties.url === undefined ? undefined : requireOpenableUrl(properties.url)
      if (url !== undefined) {
        void guest.loadURL(url).catch(() => {})
      }
      if (properties.muted !== undefined) {
        guest.setAudioMuted(properties.muted)
      }
      return getExtensionTab(caller, readTabs(), tabId)
    }
    case 'tabs.goBack':
    case 'tabs.goForward': {
      const { guest } = requireTab(snapshot, session, args[0])
      const history = guest.navigationHistory
      const index = history.getActiveIndex() + (method === 'tabs.goBack' ? -1 : 1)
      const entry = history.getEntryAtIndex(index)
      if (!entry || !openableUrl(entry.url)) {
        throw new TabOperationError('Cannot find an accessible next page in history.')
      }
      history.goToIndex(index)
      return
    }
    case 'tabs.reload': {
      const first = args[0]
      const implicit = typeof first === 'object' && first !== null
      const id = implicit ? null : first
      const properties = implicit ? first : args[1]
      const { guest } = requireTab(snapshot, session, id)
      requireOpenableUrl(guest.getURL())
      if (properties?.bypassCache) {
        guest.reloadIgnoringCache()
      } else {
        guest.reload()
      }
      return
    }
    case 'tabs.detectLanguage': {
      const { guest } = requireTab(snapshot, session, args[0])
      requireOpenableUrl(guest.getURL())
      const frame = guest.mainFrame
      const originalUrl = frame.url
      // Fixed isolated-world read; no extension input becomes page code.
      const lang: unknown = await guest.executeJavaScriptInIsolatedWorld(1998, [
        { code: "document.documentElement?.lang ?? ''" }
      ])
      const primary =
        typeof lang === 'string' &&
        !frame.isDestroyed() &&
        frame === guest.mainFrame &&
        originalUrl === frame.url
          ? lang.trim().split(/[-_]/, 1)[0].toLowerCase()
          : ''
      return /^[a-z]{2,3}$/.test(primary) ? primary : 'und'
    }
    case 'tabs.create':
    case 'tabs.duplicate': {
      const properties = method === 'tabs.create' ? args[0] : undefined
      if (properties?.active ?? properties?.selected) {
        throw new TabOperationError('A background extension cannot select a browser tab')
      }
      const windowId = properties?.windowId ?? -2
      const sourceWindow = windowId === -2 ? snapshot.currentWindowId : windowId
      const sourceId =
        method === 'tabs.duplicate'
          ? args[0]
          : (properties?.openerTabId ??
            snapshot.tabs.find((tab) => tab.windowId === sourceWindow && tab.active)?.id ??
            snapshot.tabs.find((tab) => tab.windowId === sourceWindow)?.id)
      const source = requireTab(snapshot, session, sourceId, sourceWindow)
      if (windowId !== -2 && source.windowId !== windowId) {
        throw new TabOperationError('No browser tab in the requested window')
      }
      const url = requireOpenableUrl(
        method === 'tabs.duplicate'
          ? redactKagiSessionToken(source.guest.getURL())
          : (properties?.url ?? 'about:blank')
      )
      const id = await requireLifecycle(lifecycle).create(source.guest, url, authorized)
      const updated = readTabs()
      requireTab(updated, session, id)
      return getExtensionTab(caller, updated, id)
    }
    case 'tabs.move': {
      const moveTab = requireLifecycle(lifecycle).move
      if (!moveTab) {
        throw new TabOperationError('Browser tab layout is unavailable')
      }
      const [selection, options] = args
      const ids = new Set(Array.isArray(selection) ? selection : [selection])
      const selected = Array.from(ids, (id) => requireTab(snapshot, session, id))
      const windowId =
        options.windowId === -2
          ? snapshot.currentWindowId
          : (options.windowId ?? selected[0].windowId)
      if (selected.some((tab) => tab.windowId !== windowId || !tab.pageId)) {
        throw new TabOperationError('Browser tabs cannot move outside their current window')
      }
      const remaining = snapshot.tabs.filter((tab) => tab.windowId === windowId && !ids.has(tab.id))
      const before = options.index === -1 ? undefined : remaining[options.index]
      const anchor = before ?? remaining.at(-1) ?? selected[0]
      if (!anchor?.pageId) {
        throw new TabOperationError('Browser tab layout is unavailable')
      }
      await moveTab(
        selected.map(({ guest }) => guest),
        { nearPageId: anchor.pageId, before: before !== undefined },
        authorized
      )
      const updated = readTabs()
      const results = selected.map(({ id }) => {
        const tab = getExtensionTab(caller, updated, id)
        if (!tab) {
          throw new TabOperationError('Browser tab is no longer available')
        }
        return tab
      })
      return Array.isArray(selection) ? results : results[0]
    }
    case 'tabs.discard': {
      const discard = requireLifecycle(lifecycle).discard
      if (!discard) {
        throw new TabOperationError('Browser tab discard is unavailable')
      }
      const [id] = args
      const candidates =
        id != null
          ? snapshot.tabs.filter((tab) => tab.id === id)
          : snapshot.tabs.filter(
              (tab) => tab.windowId === snapshot.currentWindowId && !tab.active && !tab.discarded
            )
      for (const candidate of candidates) {
        if (candidate.discarded || (await discard(candidate, authorized))) {
          const discarded = getExtensionTab(caller, readTabs(), candidate.id)
          if (discarded?.discarded) {
            return discarded
          }
        }
      }
      if (id != null) {
        throw new TabOperationError('Browser tab is visible, protected, or no longer available')
      }
      return undefined
    }
    case 'tabs.remove': {
      const ids = Array.isArray(args[0]) ? Array.from(new Set(args[0])) : [args[0]]
      const targets = ids.map((id) => requireTab(snapshot, session, id))
      for (const { id, guest } of targets) {
        if (!authorized() || requireTab(readTabs(), session, id).guest !== guest) {
          throw new TabOperationError('Browser tab is no longer available')
        }
        await requireLifecycle(lifecycle).remove(guest, authorized)
      }
      return undefined
    }
  }
}
