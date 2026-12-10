import { z } from 'zod'
import { resolveExtensionDocument } from '../../../../shared/browser-extension-surfaces'
import { extensionTabId, type ExtensionTab, type ExtensionTabSnapshot } from './tabs-api'
import type { ExtensionProtocolSession } from './worker-api-host'

const tabDetails = z.strictObject({ tabId: extensionTabId.nullish() })
const getArgs = z.tuple([tabDetails.optional()])
const enableArgs = z.union([z.tuple([]), z.tuple([extensionTabId])])
const actionCall = z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal('action.getTitle'), args: getArgs }),
  z.strictObject({ method: z.literal('action.getPopup'), args: getArgs }),
  z.strictObject({ method: z.literal('action.enable'), args: enableArgs }),
  z.strictObject({ method: z.literal('action.disable'), args: enableArgs }),
  z.strictObject({ method: z.literal('action.isEnabled'), args: enableArgs }),
  z.strictObject({
    method: z.literal('action.setTitle'),
    args: z.tuple([tabDetails.extend({ title: z.string() })])
  }),
  z.strictObject({
    method: z.literal('action.setPopup'),
    args: z.tuple([tabDetails.extend({ popup: z.string() })])
  }),
  z.strictObject({
    method: z.literal('action.openPopup'),
    args: z.tuple([z.strictObject({ windowId: z.number().int().optional() }).optional()])
  })
])

const manifestSchema = z.object({
  action: z.unknown().optional(),
  browser_action: z.unknown().optional(),
  page_action: z.unknown().optional()
})
const defaultsSchema = z.object({
  default_title: z.unknown().optional(),
  default_state: z.unknown().optional(),
  default_popup: z.unknown().optional()
})

type Details = { title: string; popup: string; enabled: boolean }
type ActionState = { path: string; defaults: Details; global: Partial<Details> }
type TabContents = ExtensionTab['contents']
const sessions = new WeakMap<ExtensionProtocolSession, Map<string, ActionState>>()
const tabs = new WeakMap<TabContents, WeakMap<ActionState, Partial<Details>>>()

export type ExtensionActionReply = { ok: true; value?: unknown } | { ok: false; error: string }

type PopupOpener = (request: {
  session: ExtensionProtocolSession
  extension: Electron.Extension
  tabId: number
  windowId: number
  url: string
}) => Promise<boolean>
let openPopup: PopupOpener | undefined
let actionsChanged: ((session: ExtensionProtocolSession) => void) | undefined

export function notifyExtensionActionsChanged(session: ExtensionProtocolSession): void {
  actionsChanged?.(session)
}

export function hasExtensionAction(extension: Electron.Extension): boolean {
  const manifest = manifestSchema.safeParse(extension.manifest).data
  return Boolean(manifest?.action ?? manifest?.browser_action ?? manifest?.page_action)
}

export function registerExtensionActionUI(open: PopupOpener, changed: typeof actionsChanged): void {
  openPopup = open
  actionsChanged = changed
}

export function forgetExtensionAction(session: ExtensionProtocolSession, id: string): void {
  sessions.get(session)?.delete(id)
}

export function forgetExtensionTabActions(tab: TabContents): void {
  tabs.delete(tab)
}

function stateFor(session: ExtensionProtocolSession, extension: Electron.Extension): ActionState {
  let states = sessions.get(session)
  if (!states) {
    states = new Map()
    sessions.set(session, states)
  }
  const state = states.get(extension.id)
  if (state?.path === extension.path) {
    return state
  }
  const manifest = manifestSchema.safeParse(extension.manifest).data
  const action = defaultsSchema.safeParse(
    manifest?.action ?? manifest?.browser_action ?? manifest?.page_action
  ).data
  const created = {
    path: extension.path,
    defaults: {
      title:
        typeof action?.default_title === 'string' && action.default_title
          ? action.default_title
          : extension.name,
      popup: resolveExtensionDocument(extension.id, action?.default_popup) ?? '',
      enabled: action?.default_state !== 'disabled'
    },
    global: {}
  }
  states.set(extension.id, created)
  return created
}

function value<K extends keyof Details>(state: ActionState, key: K, tab?: TabContents): Details[K] {
  return (tab && tabs.get(tab)?.get(state)?.[key]) ?? state.global[key] ?? state.defaults[key]
}

function set<K extends keyof Details>(
  state: ActionState,
  key: K,
  next: Details[K],
  tab?: TabContents
): void {
  if (!tab) {
    state.global[key] = next
    return
  }
  let overrides = tabs.get(tab)
  if (!overrides) {
    overrides = new WeakMap()
    tabs.set(tab, overrides)
  }
  let details = overrides.get(state)
  if (!details) {
    details = {}
    overrides.set(state, details)
  }
  details[key] = next
}

export function readExtensionAction(
  session: ExtensionProtocolSession,
  extension: Electron.Extension,
  tab: TabContents
): Details {
  const state = stateFor(session, extension)
  return {
    title: value(state, 'title', tab),
    popup: value(state, 'popup', tab),
    enabled: value(state, 'enabled', tab)
  }
}

export async function dispatchExtensionAction(
  session: ExtensionProtocolSession,
  extension: Electron.Extension,
  raw: unknown,
  readTabs: () => ExtensionTabSnapshot
): Promise<ExtensionActionReply> {
  const parsed = actionCall.safeParse(raw)
  if (!parsed.success) {
    return { ok: false, error: 'Unsupported extension API method or invalid arguments' }
  }
  const call = parsed.data
  const state = stateFor(session, extension)
  if (call.method === 'action.openPopup') {
    const options = call.args[0]
    const snapshot = readTabs()
    const requested = options?.windowId
    const windowId =
      requested === undefined || requested === -2 ? snapshot.currentWindowId : requested
    const active = snapshot.tabs.find((tab) => tab.windowId === windowId && tab.active)
    if (requested !== undefined && !snapshot.tabs.some((tab) => tab.windowId === windowId)) {
      return { ok: false, error: `No window with id: ${requested}.` }
    }
    if (!active) {
      return { ok: false, error: 'No active tab' }
    }
    if (!value(state, 'enabled', active.contents)) {
      return { ok: false, error: 'The extension action is disabled for the active tab' }
    }
    const popup = value(state, 'popup', active.contents)
    if (!popup) {
      return { ok: false, error: 'No popup is configured for the active tab' }
    }
    return (await openPopup?.({
      session,
      extension,
      tabId: active.id,
      windowId: active.windowId,
      url: popup
    }))
      ? { ok: true }
      : { ok: false, error: 'The extension popup could not be opened on a visible browser tab' }
  }
  if (
    call.method === 'action.enable' ||
    call.method === 'action.disable' ||
    call.method === 'action.isEnabled'
  ) {
    const id = call.args[0]
    const tab = id === undefined ? undefined : readTabs().tabs.find((item) => item.id === id)
    if (id !== undefined && !tab) {
      return { ok: false, error: `No tab with id: ${id}.` }
    }
    if (call.method === 'action.isEnabled') {
      return { ok: true, value: value(state, 'enabled', tab?.contents) }
    }
    set(state, 'enabled', call.method === 'action.enable', tab?.contents)
    notifyExtensionActionsChanged(session)
    return { ok: true }
  }
  const tabId = call.args[0]?.tabId
  const tab = tabId == null ? undefined : readTabs().tabs.find((item) => item.id === tabId)
  if (tabId != null && !tab) {
    return { ok: false, error: `No tab with id: ${tabId}.` }
  }
  switch (call.method) {
    case 'action.getTitle':
      return { ok: true, value: value(state, 'title', tab?.contents) }
    case 'action.getPopup':
      return { ok: true, value: value(state, 'popup', tab?.contents) }
    case 'action.setTitle':
      set(state, 'title', call.args[0].title, tab?.contents)
      break
    case 'action.setPopup': {
      const input = call.args[0].popup
      const popup = input === '' ? '' : resolveExtensionDocument(extension.id, input)
      if (popup === null) {
        return { ok: false, error: 'The popup must be a page of this extension' }
      }
      set(state, 'popup', popup, tab?.contents)
      break
    }
  }
  notifyExtensionActionsChanged(session)
  return { ok: true }
}
