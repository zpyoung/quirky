import { z } from 'zod'
import { extensionDocumentOrigin } from '../../../../shared/browser-extension-surfaces'
import { dispatchExtensionAction, forgetExtensionAction, readExtensionAction } from './action-api'
import { matchesExtensionCommand } from './commands'
import {
  ContextMenuError,
  contextMenuCalls,
  type ContextMenuTarget,
  type VisibleExtensionMenu
} from './context-menus'
import { dispatchCookieCall } from './cookies-api'
import type { WorkerCookieStore } from './worker-cookie-store'
import { dispatchSidePanelCall, readSidePanelDocument } from './side-panel-api'
import {
  extensionTabId,
  extensionTabQuery,
  getExtensionTab,
  InvalidExtensionTabPattern,
  queryExtensionTabs,
  type ExtensionTabSnapshot
} from './tabs-api'
import type { WorkerGrant } from './worker-load'
import { EXTENSION_WORKER_CALL, EXTENSION_WORKER_SCHEME } from './worker-protocol'
import {
  ExtensionWorkerEvents,
  workerEventSubscription,
  type ExtensionActionGesture,
  type ServiceWorkers
} from './worker-events'

export type ExtensionProtocolSession = {
  protocol: Pick<Electron.Protocol, 'handle' | 'unhandle'>
  extensions: Pick<Electron.Extensions, 'getExtension'> &
    Partial<Pick<Electron.Extensions, 'on' | 'off'>>
  serviceWorkers?: ServiceWorkers
}

const MAX_REQUEST_BYTES = 64 * 1024
const envelope = z.strictObject({
  token: z.string().regex(/^[\da-f]{64}$/),
  method: z.string(),
  args: z.array(z.unknown()).max(2),
  gesture: z
    .string()
    .regex(/^[\da-f]{64}$/)
    .optional()
})
const managedKeys = z.union([
  z.null(),
  z.string(),
  z.array(z.string()),
  z.record(z.string(), z.unknown())
])
const invocation = z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal('tabs.query'), args: z.tuple([extensionTabQuery]) }),
  z.strictObject({ method: z.literal('tabs.get'), args: z.tuple([extensionTabId]) }),
  z.strictObject({ method: z.literal('tabs.getCurrent'), args: z.tuple([]) }),
  z.strictObject({ method: z.literal('commands.getAll'), args: z.tuple([]) }),
  ...contextMenuCalls,
  z.strictObject({
    method: z.literal('storage.managed.get'),
    args: z.union([z.tuple([]), z.tuple([managedKeys])])
  })
])

type Reply = { ok: true; value: unknown } | { ok: false; error: string }

async function readRequest(request: Request): Promise<unknown> {
  const reader = request.body?.getReader()
  if (!reader) {
    return null
  }
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) {
        return JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size))
        )
      }
      size += chunk.value.byteLength
      if (size > MAX_REQUEST_BYTES) {
        void reader.cancel().catch(() => {})
        return null
      }
      chunks.push(chunk.value)
    }
  } catch {
    return null
  } finally {
    reader.releaseLock()
  }
}

async function dispatch(
  id: string,
  grant: WorkerGrant,
  raw: unknown,
  tabs: () => ExtensionTabSnapshot
): Promise<Reply> {
  const call = invocation.safeParse(raw)
  if (!call.success) {
    return { ok: false, error: 'Unsupported extension API method or invalid arguments' }
  }
  const { method, args } = call.data
  switch (method) {
    case 'tabs.query':
      try {
        return { ok: true, value: queryExtensionTabs({ id, grant }, tabs(), args[0]) }
      } catch (error) {
        if (!(error instanceof InvalidExtensionTabPattern)) {
          throw error
        }
        return { ok: false, error: 'Invalid tab URL pattern' }
      }
    case 'tabs.get': {
      const tab = getExtensionTab({ id, grant }, tabs(), args[0])
      return tab ? { ok: true, value: tab } : { ok: false, error: `No tab with id: ${args[0]}.` }
    }
    case 'tabs.getCurrent':
      // A background worker never belongs to a browser tab, even if a tab is active.
      return { ok: true, value: undefined }
    case 'commands.getAll':
      return {
        ok: true,
        value: (grant.commands ?? []).map(({ name, description, shortcut }) => ({
          name,
          description,
          shortcut
        }))
      }
    case 'contextMenus.create':
    case 'contextMenus.update':
    case 'contextMenus.remove':
    case 'contextMenus.removeAll':
      if (!grant.permissions.has('contextMenus') || !grant.menus) {
        return { ok: false, error: 'The contextMenus permission is required' }
      }
      return { ok: true, value: await grant.menus.invoke(call.data) }
    case 'storage.managed.get': {
      if (!grant.permissions.has('storage')) {
        return { ok: false, error: 'The storage permission is required' }
      }
      const keys = args[0]
      // Quirky has no enterprise policies. Return the caller's snapshotted defaults, if any.
      return {
        ok: true,
        value: keys && typeof keys === 'object' && !Array.isArray(keys) ? keys : {}
      }
    }
  }
}

type MenuGroup = {
  name: string
  rows: VisibleExtensionMenu[]
  click: (row: VisibleExtensionMenu) => void
}

export type ExtensionCommandResult =
  | { kind: 'event' }
  | { kind: 'popup'; extension: Electron.Extension; url: string }

/** One handler for one admitted Session, kept off the app/default profile. */
export class ExtensionWorkerApiHost {
  private readonly grants = new Map<string, WorkerGrant>()
  private readonly events = new Map<string, ExtensionWorkerEvents>()
  private attached = false

  constructor(
    private readonly session: ExtensionProtocolSession,
    private readonly admitted: () => boolean,
    private readonly tabs: () => ExtensionTabSnapshot,
    private readonly cookies?: WorkerCookieStore
  ) {}
  private readonly onProof = (_event: Electron.Event, details: Electron.MessageDetails): void => {
    const origin = extensionDocumentOrigin(details.sourceUrl)
    if (origin) {
      this.events.get(origin.slice('chrome-extension://'.length))?.proof(details)
    }
  }

  private readonly onStatus = ({
    versionId,
    runningStatus
  }: Electron.ServiceWorkersRunningStatusChangedEventParams): void => {
    if (runningStatus === 'stopping' || runningStatus === 'stopped') {
      for (const events of this.events.values()) {
        events.stopped(versionId)
      }
    }
  }

  private readonly onUnload = (_event: Electron.Event, extension: Electron.Extension): void => {
    if (this.grants.get(extension.id)?.path === extension.path) {
      this.revoke(extension.id)
    }
  }

  private isLoaded(id: string, grant: WorkerGrant): boolean {
    return (
      this.admitted() &&
      this.grants.get(id) === grant &&
      this.session.extensions.getExtension(id)?.path === grant.path
    )
  }

  sidePanel(extension: Electron.Extension, contents: ExtensionActionGesture['contents']) {
    const grant = this.grants.get(extension.id)
    const state = grant && this.isLoaded(extension.id, grant) ? grant.sidePanel : undefined
    const document = readSidePanelDocument(extension, state, contents)
    return { document, opensOnAction: Boolean(document && state?.openPanelOnActionClick) }
  }

  activateAction(extension: Electron.Extension, gesture: ExtensionActionGesture): boolean {
    const { id } = extension
    const grant = this.grants.get(id)
    if (!grant?.action || !this.isLoaded(id, grant) || !gesture.current()) {
      return false
    }
    const snapshot = this.tabs()
    const target = snapshot.tabs.find(({ id }) => id === gesture.id)
    if (
      !target?.active ||
      target.contents !== gesture.contents ||
      target.windowId !== gesture.windowId
    ) {
      return false
    }
    const { enabled, popup } = readExtensionAction(this.session, extension, target.contents)
    const tab = enabled && !popup && getExtensionTab({ id, grant }, snapshot, target.id)
    return Boolean(
      tab &&
      this.events.get(id)?.emit('action.onClicked', [tab], grant.sidePanel ? gesture : undefined)
    )
  }

  contextMenus(tabId: number, target: ContextMenuTarget): MenuGroup[] {
    const groups: MenuGroup[] = []
    for (const [id, grant] of this.grants) {
      const menus = grant.menus
      if (!menus || !this.isLoaded(id, grant)) {
        continue
      }
      const extension = this.session.extensions.getExtension(id)
      if (!extension) {
        continue
      }
      const rows = menus.visible(target)
      if (!rows.length) {
        continue
      }
      groups.push({
        name: extension.name,
        rows,
        click: (row) => {
          if (!this.isLoaded(id, grant)) {
            return
          }
          const tab = getExtensionTab({ id, grant }, this.tabs(), tabId)
          if (!tab) {
            return
          }
          const info = menus.click(row.item, target)
          if (info) {
            this.events.get(id)?.emit('contextMenus.onClicked', [info, tab])
          }
        }
      })
    }
    return groups
  }

  command(tabId: number, input: Electron.Input): ExtensionCommandResult | undefined {
    for (const [id, grant] of this.grants) {
      const command = grant.commands?.find(
        ({ binding }) => binding && matchesExtensionCommand(binding, input)
      )
      if (!command || !this.isLoaded(id, grant)) {
        continue
      }
      const snapshot = this.tabs()
      const tab = getExtensionTab({ id, grant }, snapshot, tabId)
      if (!tab) {
        return undefined
      }
      const events = this.events.get(id)
      if (command.name !== '_execute_action') {
        return events?.emit('commands.onCommand', [command.name, tab])
          ? { kind: 'event' }
          : undefined
      }
      const extension = this.session.extensions.getExtension(id)
      const contents = snapshot.tabs.find((entry) => entry.id === tabId)?.contents
      if (!extension || !contents) {
        return undefined
      }
      const { enabled, popup } = readExtensionAction(this.session, extension, contents)
      if (!enabled) {
        return undefined
      }
      if (popup) {
        return { kind: 'popup', extension, url: popup }
      }
      return events?.emit('action.onClicked', [tab]) ? { kind: 'event' } : undefined
    }
    return undefined
  }

  admit(extensionId: string, grant: WorkerGrant): void {
    if (!this.attached) {
      this.session.protocol.handle(EXTENSION_WORKER_SCHEME, (request) => this.handle(request))
      this.attached = true
      this.session.serviceWorkers?.on('console-message', this.onProof)
      this.session.serviceWorkers?.on('running-status-changed', this.onStatus)
      this.session.extensions.on?.('extension-unloaded', this.onUnload)
    }
    this.revoke(extensionId)
    this.grants.set(extensionId, grant)
    if (this.session.serviceWorkers) {
      this.events.set(
        extensionId,
        new ExtensionWorkerEvents(extensionId, grant, this.session.serviceWorkers, () =>
          this.isLoaded(extensionId, grant)
        )
      )
    }
  }

  revoke(extensionId: string): void {
    this.grants.delete(extensionId)
    forgetExtensionAction(this.session, extensionId)
    this.events.get(extensionId)?.close()
    this.events.delete(extensionId)
  }

  close(): void {
    for (const id of this.grants.keys()) {
      this.revoke(id)
    }
    if (this.attached) {
      this.attached = false
      this.session.serviceWorkers?.off('console-message', this.onProof)
      this.session.serviceWorkers?.off('running-status-changed', this.onStatus)
      this.session.extensions.off?.('extension-unloaded', this.onUnload)
      this.session.protocol.unhandle(EXTENSION_WORKER_SCHEME)
    }
  }

  private async handle(request: Request): Promise<Response> {
    if (request.url !== EXTENSION_WORKER_CALL || request.method !== 'POST') {
      return new Response(null, { status: 404 })
    }
    const origin = 'initiatorOrigin' in request ? request.initiatorOrigin : null
    if (
      typeof origin !== 'string' ||
      extensionDocumentOrigin(origin) !== origin ||
      !this.admitted()
    ) {
      return new Response(null, { status: 403 })
    }
    const id = origin.slice('chrome-extension://'.length)
    const grant = this.grants.get(id)
    if (!grant || !this.isLoaded(id, grant)) {
      return new Response(null, { status: 403 })
    }
    const parsed = envelope.safeParse(await readRequest(request))
    if (!parsed.success) {
      return new Response(null, { status: 400 })
    }
    const { token, method, args, gesture } = parsed.data
    const current = () => this.isLoaded(id, grant)
    const extension = this.session.extensions.getExtension(id)
    if (token !== grant.token || !extension || !current()) {
      return new Response(null, { status: 403 })
    }
    const headers = { 'access-control-allow-origin': origin, 'cache-control': 'no-store' }
    try {
      if (method === 'events.open') {
        const subscription = z.tuple([workerEventSubscription]).safeParse(args)
        return subscription.success
          ? (this.events.get(id)?.open(subscription.data[0], headers) ??
              new Response(null, { status: 403, headers }))
          : new Response(null, { status: 400, headers })
      }
      const call = { method, args }
      const reply = method.startsWith('cookies.')
        ? await dispatchCookieCall(grant, call, this.tabs, this.cookies, current)
        : method.startsWith('action.')
          ? await dispatchExtensionAction(this.session, extension, call, this.tabs)
          : method.startsWith('sidePanel.')
            ? await dispatchSidePanelCall(
                { session: this.session, extension },
                grant.permissions.has('sidePanel') ? grant.sidePanel : undefined,
                call,
                this.tabs,
                () => this.events.get(id)?.takeGesture(gesture)
              )
            : await dispatch(id, grant, call, this.tabs)
      return current() ? Response.json(reply, { headers }) : new Response(null, { status: 403 })
    } catch (error) {
      if (!current()) {
        return new Response(null, { status: 403 })
      }
      if (error instanceof ContextMenuError) {
        return Response.json({ ok: false, error: error.message }, { headers })
      }
      // Never pass a Node/Electron error (which can contain filesystem paths) to the extension.
      return Response.json({ ok: false, error: 'Extension API call failed' }, { headers })
    }
  }
}
