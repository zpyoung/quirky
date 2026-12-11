import { z } from 'zod'
import { extensionDocumentOrigin } from '../../../../shared/browser-extension-surfaces'
import { redactKagiSessionToken } from '../../../../shared/browser-url'
import {
  compileExtensionUrlPattern,
  isBrowserNetworkUrl,
  matchesChromiumPattern,
  type ExtensionUrlMatch
} from './chromium-pattern'
import type { WorkerGrant } from './worker-load'

export const extensionTabId = z.number().int().nonnegative()
const flag = z.boolean().optional()
const status = z.enum(['unloaded', 'loading', 'complete'])
const text = z.string().max(2048)
export const extensionTabQuery = z.strictObject({
  active: flag,
  highlighted: flag,
  currentWindow: flag,
  lastFocusedWindow: flag,
  pinned: flag,
  audible: flag,
  muted: flag,
  discarded: flag,
  autoDiscardable: flag,
  frozen: flag,
  windowId: z.number().int().min(-2).optional(),
  windowType: z.enum(['normal', 'popup', 'panel', 'app', 'devtools']).optional(),
  groupId: z.number().int().min(-1).optional(),
  index: extensionTabId.optional(),
  status: status.optional(),
  title: text.optional(),
  url: z.union([text, z.array(text).max(64)]).optional()
})

export type ExtensionTab = {
  id: number
  pageId?: string
  discarded?: boolean
  windowId: number
  index: number
  active: boolean
  status: 'unloaded' | 'loading' | 'complete'
  audible: boolean
  muted: boolean
  // Read only after the caller passes non-sensitive filters.
  contents: Pick<Electron.WebContents, 'getURL' | 'getTitle'>
  guest?: Electron.WebContents
}
export type ExtensionTabSnapshot = {
  tabs: readonly ExtensionTab[]
  currentWindowId: number | null
}
type Query = z.infer<typeof extensionTabQuery>
export type ExtensionCaller = { id: string; grant: WorkerGrant }

type VisibleFields = { url: string; title: string }
type ChromeTab = Omit<ExtensionTab, 'contents' | 'guest' | 'muted' | 'pageId'> &
  Partial<VisibleFields> & {
    highlighted: boolean
    selected: boolean
    mutedInfo: { muted: boolean }
    incognito: boolean
    discarded: boolean
    autoDiscardable: boolean
    frozen: boolean
    pinned: boolean
    groupId: number
  }

function visibleFields(caller: ExtensionCaller, tab: ExtensionTab): VisibleFields | undefined {
  const raw = tab.contents.getURL()
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return undefined
  }
  const ownPage = extensionDocumentOrigin(raw) === `chrome-extension://${caller.id}`
  if (
    !ownPage &&
    (!isBrowserNetworkUrl(url) ||
      (!caller.grant.permissions.has('tabs') &&
        !caller.grant.hosts.some((matches) => matches(url))))
  ) {
    return undefined
  }
  // Never expose credentials, local file metadata or other extensions' metadata, even with tabs.
  url.username = ''
  url.password = ''
  return { url: redactKagiSessionToken(url.href), title: tab.contents.getTitle() }
}

function describeTab(tab: ExtensionTab, visible: VisibleFields | undefined): ChromeTab {
  return {
    id: tab.id,
    windowId: tab.windowId,
    index: tab.index,
    active: tab.active,
    highlighted: tab.active,
    selected: tab.active,
    status: tab.status,
    audible: tab.audible,
    mutedInfo: { muted: tab.muted },
    // App-internal and private profiles are not tabs in this adapter.
    incognito: false,
    discarded: tab.discarded === true,
    autoDiscardable: true,
    frozen: false,
    pinned: false,
    groupId: -1,
    ...visible
  }
}

export function getExtensionTab(
  caller: ExtensionCaller,
  snapshot: ExtensionTabSnapshot,
  id: number
) {
  const tab = snapshot.tabs.find((candidate) => candidate.id === id)
  return tab ? describeTab(tab, visibleFields(caller, tab)) : undefined
}

export function queryExtensionTabs(
  caller: ExtensionCaller,
  { tabs, currentWindowId }: ExtensionTabSnapshot,
  query: Query
) {
  const urls = typeof query.url === 'string' ? [query.url] : (query.url ?? [])
  const patterns: ExtensionUrlMatch[] = []
  for (const url of urls) {
    const pattern = compileExtensionUrlPattern(url, 'query')
    if (!pattern) {
      throw new InvalidExtensionTabPattern()
    }
    patterns.push(pattern)
  }
  if (
    query.frozen === true ||
    query.pinned === true ||
    query.autoDiscardable === false ||
    (query.groupId !== undefined && query.groupId !== -1) ||
    (query.windowType !== undefined && query.windowType !== 'normal')
  ) {
    return []
  }
  const windowId = query.windowId === -2 ? currentWindowId : query.windowId
  const result: ChromeTab[] = []
  for (const tab of tabs) {
    const current = tab.windowId === currentWindowId
    if (
      (windowId !== undefined && windowId !== -1 && tab.windowId !== windowId) ||
      (query.currentWindow !== undefined && query.currentWindow !== current) ||
      (query.lastFocusedWindow !== undefined && query.lastFocusedWindow !== current) ||
      (query.active !== undefined && query.active !== tab.active) ||
      (query.highlighted !== undefined && query.highlighted !== tab.active) ||
      (query.audible !== undefined && query.audible !== tab.audible) ||
      (query.muted !== undefined && query.muted !== tab.muted) ||
      (query.discarded !== undefined && query.discarded !== (tab.discarded === true)) ||
      (query.index !== undefined && query.index !== tab.index) ||
      (query.status !== undefined && query.status !== tab.status)
    ) {
      continue
    }
    const visible = visibleFields(caller, tab)
    // Match only fields we can actually return; otherwise query is a metadata oracle.
    if (query.title && (!visible || !matchesChromiumPattern(visible.title, query.title))) {
      continue
    }
    if (patterns.length) {
      if (!visible) {
        continue
      }
      const url = new URL(visible.url)
      if (!patterns.some((matches) => matches(url))) {
        continue
      }
    }
    result.push(describeTab(tab, visible))
  }
  return result
}

export class InvalidExtensionTabPattern extends Error {}
