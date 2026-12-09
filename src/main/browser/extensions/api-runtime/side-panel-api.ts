import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { resolveExtensionDocument } from '../../../../shared/browser-extension-surfaces'
import { AtomicSnapshotWriter } from '../../../persistence/atomic-snapshot-writer'
import { notifyExtensionActionsChanged, type ExtensionActionReply } from './action-api'
import { extensionTabId, type ExtensionTab, type ExtensionTabSnapshot } from './tabs-api'
import type { ExtensionProtocolSession } from './worker-api-host'
import type { ExtensionActionGesture } from './worker-events'

const manifest = z.object({ side_panel: z.object({ default_path: z.string() }) })
const details = z.strictObject({ tabId: extensionTabId.optional() })
const target = details.extend({ windowId: z.number().int().min(-2).optional() })
const calls = z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal('sidePanel.getOptions'), args: z.tuple([details]) }),
  z.strictObject({
    method: z.literal('sidePanel.setOptions'),
    args: z.tuple([
      details.extend({ path: z.string().optional(), enabled: z.boolean().optional() })
    ])
  }),
  z.strictObject({ method: z.literal('sidePanel.getPanelBehavior'), args: z.tuple([]) }),
  z.strictObject({
    method: z.literal('sidePanel.setPanelBehavior'),
    args: z.tuple([z.strictObject({ openPanelOnActionClick: z.boolean().optional() })])
  }),
  z.strictObject({ method: z.literal('sidePanel.open'), args: z.tuple([target]) }),
  z.strictObject({ method: z.literal('sidePanel.close'), args: z.tuple([target]) })
])

type Options = { path?: string; enabled: boolean }
type TabContents = ExtensionTab['contents']
export type SidePanelDocument = { url: string; scope: 'tab' | 'window' }
type Caller = { session: ExtensionProtocolSession; extension: Electron.Extension }
type PanelUI = {
  open: (caller: Caller, tab: ExtensionTab, document: SidePanelDocument) => Promise<boolean>
  close: (caller: Caller, windowId: number, tab?: ExtensionTab) => boolean
  optionsChanged: (caller: Caller) => void
}
let ui: PanelUI | undefined

export function registerExtensionSidePanelUI(next: PanelUI): void {
  ui = next
}

function panelPath(extension: Electron.Extension, path: unknown): string | undefined {
  const url = resolveExtensionDocument(extension.id, path)
  return url?.slice(`chrome-extension://${extension.id}/`.length)
}

function manifestOptions(extension: Electron.Extension): Options {
  const path = panelPath(
    extension,
    manifest.safeParse(extension.manifest).data?.side_panel.default_path
  )
  return path ? { enabled: true, path } : { enabled: false }
}

export function readSidePanelDocument(
  extension: Electron.Extension,
  state: ExtensionSidePanelState | undefined,
  contents: TabContents
): SidePanelDocument | undefined {
  const own = state?.tabs.get(contents)
  const options = own ?? state?.global ?? manifestOptions(extension)
  return options.enabled && options.path
    ? { url: `chrome-extension://${extension.id}/${options.path}`, scope: own ? 'tab' : 'window' }
    : undefined
}

export class ExtensionSidePanelState {
  readonly tabs = new WeakMap<TabContents, Options>()
  global?: Options
  private writer?: AtomicSnapshotWriter
  private constructor(
    public openPanelOnActionClick: boolean,
    private readonly file?: string
  ) {}

  static async load(file?: string): Promise<ExtensionSidePanelState> {
    const data = file ? await readFile(file, 'utf8').catch(() => '') : ''
    return new ExtensionSidePanelState(data === 'true', file)
  }

  async setBehavior(value: boolean): Promise<void> {
    this.openPanelOnActionClick = value
    const file = this.file
    if (file) {
      this.writer ??= new AtomicSnapshotWriter(() => file, {
        fileMode: 0o600,
        directoryMode: 0o700
      })
      await this.writer.write(() => String(this.openPanelOnActionClick))
    }
  }

  flush(): Promise<void> | undefined {
    return this.writer?.waitForPendingWrite()
  }
}

function failure(error: string): ExtensionActionReply {
  return { ok: false, error }
}

export async function dispatchSidePanelCall(
  caller: Caller,
  state: ExtensionSidePanelState | undefined,
  raw: unknown,
  readTabs: () => ExtensionTabSnapshot,
  takeGesture: () => ExtensionActionGesture | undefined
): Promise<ExtensionActionReply> {
  if (!state) {
    return failure('The sidePanel permission is required')
  }
  const parsed = calls.safeParse(raw)
  if (!parsed.success) {
    return failure('Unsupported side panel method or invalid arguments')
  }
  const { session, extension } = caller
  const call = parsed.data
  switch (call.method) {
    case 'sidePanel.getPanelBehavior':
      return { ok: true, value: { openPanelOnActionClick: state.openPanelOnActionClick } }
    case 'sidePanel.setPanelBehavior': {
      const next = call.args[0].openPanelOnActionClick
      if (next !== undefined) {
        const saved = state.setBehavior(next)
        notifyExtensionActionsChanged(session)
        await saved
      }
      return { ok: true }
    }
  }
  const gesture = call.method === 'sidePanel.open' ? takeGesture() : undefined
  if (call.method === 'sidePanel.open' && !gesture) {
    return failure('sidePanel.open() requires a user gesture from this extension action')
  }
  const { tabId } = call.args[0]
  const snapshot =
    tabId !== undefined || call.method === 'sidePanel.open' || call.method === 'sidePanel.close'
      ? readTabs()
      : undefined
  const tab = tabId === undefined ? undefined : snapshot?.tabs.find(({ id }) => id === tabId)
  if (tabId !== undefined && !tab) {
    return failure(`No tab with id: ${tabId}.`)
  }
  const global = state.global ?? manifestOptions(extension)
  switch (call.method) {
    case 'sidePanel.getOptions': {
      const own = tab && state.tabs.get(tab.contents)
      return { ok: true, value: own ? { ...own, tabId } : global }
    }
    case 'sidePanel.setOptions': {
      const change = call.args[0]
      const path = change.path === undefined ? undefined : panelPath(extension, change.path)
      if (change.path !== undefined && !path) {
        return failure('The side panel must be a page of this extension')
      }
      const previous = tab
        ? state.tabs.get(tab.contents)
        : (state.global ?? (global.path ? global : undefined))
      const next = {
        path: path ?? previous?.path,
        enabled: change.enabled ?? previous?.enabled ?? true
      }
      if (tab) {
        state.tabs.set(tab.contents, next)
      } else {
        state.global = next
      }
      ui?.optionsChanged(caller)
      notifyExtensionActionsChanged(session)
      return { ok: true }
    }
    case 'sidePanel.open':
    case 'sidePanel.close': {
      const { windowId: requestedWindow } = call.args[0]
      if (tabId === undefined && requestedWindow === undefined) {
        return failure('At least one of tabId and windowId is required')
      }
      const windowId =
        requestedWindow === -2
          ? (gesture?.windowId ?? snapshot?.currentWindowId)
          : (requestedWindow ?? tab?.windowId)
      if (
        windowId == null ||
        !snapshot?.tabs.some((entry) => entry.windowId === windowId) ||
        (tab && tab.windowId !== windowId)
      ) {
        return failure('No matching side panel window')
      }
      if (call.method === 'sidePanel.close') {
        return ui?.close(caller, windowId, tab)
          ? { ok: true }
          : failure('No active side panel for this target')
      }
      const active =
        tab ?? snapshot.tabs.find((entry) => entry.windowId === windowId && entry.active)
      if (
        !gesture ||
        !active?.active ||
        active.contents !== gesture.contents ||
        active.id !== gesture.id ||
        windowId !== gesture.windowId
      ) {
        return failure('The user gesture does not belong to this tab and window')
      }
      const document = readSidePanelDocument(extension, state, active.contents)
      if (!document || (!tab && (!global.enabled || !global.path))) {
        return failure('No active side panel for this target')
      }
      return (await ui?.open(caller, active, document))
        ? { ok: true }
        : failure('The extension side panel could not be opened on a visible browser tab')
    }
  }
}
