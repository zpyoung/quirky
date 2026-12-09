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
import { CookieChangeMonitor, type CookieChangeSource } from './cookie-change-monitor'
import { dispatchCookieCall, projectCookieForWorker } from './cookies-api'
import { dispatchManagement, managementCalls, type ManagementOwner } from './management-api'
import {
  dispatchTabOperation,
  tabOperationCalls,
  TabOperationError,
  type BrowserTabLifecycle
} from './tab-operations'
import {
  allFramesQuery,
  frameQuery,
  getExtensionFrame,
  getExtensionFrames,
  type NavigationEvent
} from './web-navigation'
import type { WorkerCookieStore } from './worker-cookie-store'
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
  type ServiceWorkers
} from './worker-events'
import type { ExtensionWebRequestEvent, WebRequestDetails } from './web-request-filter'
import {
  observeBrowserExtensionRequests,
  type ExtensionWebRequestNative
} from './web-request-observer'

export type ExtensionProtocolSession = {
  protocol: Pick<Electron.Protocol, 'handle' | 'unhandle'>
  extensions: Pick<Electron.Extensions, 'getExtension'> &
    Partial<Pick<Electron.Extensions, 'on' | 'off'>>
  serviceWorkers?: ServiceWorkers
  webRequest?: ExtensionWebRequestNative
  cookies?: CookieChangeSource
}

const MAX_REQUEST_BYTES = 64 * 1024
const envelope = z.strictObject({
  token: z.string().regex(/^[\da-f]{64}$/),
  method: z.string(),
  args: z.array(z.unknown()).max(2)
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
  z.strictObject({ method: z.literal('webNavigation.getFrame'), args: z.tuple([frameQuery]) }),
  z.strictObject({
    method: z.literal('webNavigation.getAllFrames'),
    args: z.tuple([allFramesQuery])
  }),
  z.strictObject({ method: z.literal('commands.getAll'), args: z.tuple([]) }),
  ...managementCalls,
  ...tabOperationCalls,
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

function dispatchRead(
  id: string,
  grant: WorkerGrant,
  call: Extract<
    z.infer<typeof invocation>,
    { method: 'tabs.query' | 'tabs.get' | 'tabs.getCurrent' | 'storage.managed.get' }
  >,
  tabs: () => ExtensionTabSnapshot
): Reply {
  switch (call.method) {
    case 'tabs.query':
      try {
        return { ok: true, value: queryExtensionTabs({ id, grant }, tabs(), call.args[0]) }
      } catch (error) {
        if (!(error instanceof InvalidExtensionTabPattern)) {
          throw error
        }
        return { ok: false, error: 'Invalid tab URL pattern' }
      }
    case 'tabs.get': {
      const tabId = call.args[0]
      const tab = getExtensionTab({ id, grant }, tabs(), tabId)
      return tab ? { ok: true, value: tab } : { ok: false, error: `No tab with id: ${tabId}.` }
    }
    case 'tabs.getCurrent':
      // A background worker never belongs to a browser tab, even if a tab is active.
      return { ok: true, value: undefined }
    case 'storage.managed.get': {
      if (!grant.permissions.has('storage')) {
        return { ok: false, error: 'The storage permission is required' }
      }
      const keys = call.args[0]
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
  private stopWebRequests?: () => void
  private cookieChanges?: CookieChangeMonitor

  constructor(
    private readonly session: ExtensionProtocolSession,
    private readonly admitted: () => boolean,
    private readonly tabs: () => ExtensionTabSnapshot,
    private readonly cookies?: WorkerCookieStore,
    private readonly management?: ManagementOwner,
    private readonly lifecycle?: BrowserTabLifecycle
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

  private readonly onWebRequest = (
    event: ExtensionWebRequestEvent,
    details: WebRequestDetails
  ): void => {
    if (!this.admitted() || details.webContentsId === undefined) {
      return
    }
    let tab: ExtensionTabSnapshot['tabs'][number] | undefined
    for (const worker of this.events.values()) {
      if (worker.observes(event)) {
        tab ??= this.tabs().tabs.find((entry) => entry.id === details.webContentsId)
        if (!tab) {
          return
        }
        worker.observe(event, details, tab)
      }
    }
  }

  private isLoaded(id: string, grant: WorkerGrant): boolean {
    return (
      this.admitted() &&
      this.grants.get(id) === grant &&
      this.session.extensions.getExtension(id)?.path === grant.path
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
      if (extension && contents) {
        const { popup } = readExtensionAction(this.session, extension, contents)
        if (popup) {
          return { kind: 'popup', extension, url: popup }
        }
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
    if (
      grant.permissions.has('webRequest') &&
      this.session.webRequest &&
      this.session.serviceWorkers
    ) {
      this.stopWebRequests ??= observeBrowserExtensionRequests(
        this.session,
        this.session.webRequest,
        this.onWebRequest
      )
    }
  }

  revoke(extensionId: string): void {
    this.grants.delete(extensionId)
    forgetExtensionAction(this.session, extensionId)
    this.events.get(extensionId)?.close()
    this.events.delete(extensionId)
    if (![...this.events.values()].some((worker) => worker.listens('cookies.onChanged'))) {
      this.cookieChanges?.stop()
    }
    if (
      this.stopWebRequests &&
      ![...this.grants.values()].some((grant) => grant.permissions.has('webRequest'))
    ) {
      this.stopWebRequests()
      this.stopWebRequests = undefined
    }
  }

  private refreshCookieChanges(): Promise<void> | undefined {
    if (!this.session.cookies || !this.cookies) {
      return
    }
    if (![...this.events.values()].some((worker) => worker.listens('cookies.onChanged'))) {
      this.cookieChanges?.stop()
      return
    }
    this.cookieChanges ??= new CookieChangeMonitor(
      this.session.cookies,
      this.cookies,
      this.admitted,
      (change) => {
        for (const [id, worker] of this.events) {
          const grant = this.grants.get(id)
          if (grant && worker.listens('cookies.onChanged')) {
            const cookie = projectCookieForWorker(grant, change.cookie)
            if (cookie) {
              worker.emit('cookies.onChanged', [{ ...change, cookie }])
            }
          }
        }
      }
    )
    return this.cookieChanges.start()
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

  deliverNavigation(guest: Electron.WebContents, event: NavigationEvent): void {
    if (guest.isDestroyed() || guest.session !== this.session) {
      return
    }
    const name = `webNavigation.${event.name}` as const
    for (const [id, events] of this.events) {
      const grant = this.grants.get(id)
      if (!grant?.permissions.has('webNavigation') || !this.isLoaded(id, grant)) {
        continue
      }
      const details = event.detailsFor(id)
      if (details) {
        events.emit(name, [details])
      }
    }
  }

  private async dispatch(
    id: string,
    grant: WorkerGrant,
    raw: unknown,
    headers: HeadersInit
  ): Promise<Response> {
    const json = (value: unknown) => Response.json(value, { headers })
    const ok = (value: unknown) => json({ ok: true, value })
    const error = (message: string) => json({ ok: false, error: message })
    const parsed = invocation.safeParse(raw)
    if (!parsed.success) {
      return error('Unsupported extension API method or invalid arguments')
    }
    const call = parsed.data
    const authorized = () => this.isLoaded(id, grant)
    switch (call.method) {
      case 'tabs.query':
      case 'tabs.get':
      case 'tabs.getCurrent':
      case 'storage.managed.get':
        return json(dispatchRead(id, grant, call, this.tabs))
      case 'commands.getAll':
        return ok(
          (grant.commands ?? []).map(({ name, description, shortcut }) => ({
            name,
            description,
            shortcut
          }))
        )
      case 'contextMenus.create':
      case 'contextMenus.update':
      case 'contextMenus.remove':
      case 'contextMenus.removeAll':
        if (!grant.permissions.has('contextMenus') || !grant.menus) {
          return error('The contextMenus permission is required')
        }
        return ok(await grant.menus.invoke(call))
      case 'webNavigation.getAllFrames':
      case 'webNavigation.getFrame':
        if (!grant.permissions.has('webNavigation')) {
          return error('The webNavigation permission is required')
        }
        return ok(
          call.method === 'webNavigation.getFrame'
            ? getExtensionFrame(this.tabs(), this.session, id, call.args[0])
            : getExtensionFrames(this.tabs(), this.session, id, call.args[0].tabId)
        )
      case 'management.getSelf':
      case 'management.getAll':
      case 'management.get':
      case 'management.setEnabled':
        if (call.method !== 'management.getSelf' && !grant.permissions.has('management')) {
          return error('The management permission is required')
        }
        return this.management
          ? json(
              await dispatchManagement(
                call,
                id,
                this.management,
                this.session.extensions,
                authorized
              )
            )
          : error('Extension management is unavailable')
      default: {
        const result = await dispatchTabOperation(
          call,
          { id, grant },
          this.session,
          this.tabs,
          authorized,
          this.lifecycle
        )
        return authorized() ? ok(result) : error('Extension API request was refused')
      }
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
    const { token, method, args } = parsed.data
    const current = () => this.isLoaded(id, grant)
    const extension = this.session.extensions.getExtension(id)
    if (token !== grant.token || !extension || !current()) {
      return new Response(null, { status: 403 })
    }
    const headers = { 'access-control-allow-origin': origin, 'cache-control': 'no-store' }
    try {
      if (method === 'events.open') {
        const subscription = z.tuple([workerEventSubscription]).safeParse(args)
        if (!subscription.success) {
          return new Response(null, { status: 400, headers })
        }
        const response = this.events.get(id)?.open(subscription.data[0], headers)
        if (response?.ok) {
          await this.refreshCookieChanges()
        }
        return response && current() ? response : new Response(null, { status: 403, headers })
      }
      const call = { method, args }
      let response: Response
      if (method.startsWith('declarativeNetRequest.')) {
        const { dispatchDnrCall } = await import('../declarative-net-request/rules-api')
        response = Response.json(
          await dispatchDnrCall(grant.permissions, grant.dnrRules, call, current),
          { headers }
        )
      } else if (method.startsWith('cookies.')) {
        response = Response.json(
          await dispatchCookieCall(grant, call, this.tabs, this.cookies, current),
          { headers }
        )
      } else if (method.startsWith('action.')) {
        response = Response.json(
          await dispatchExtensionAction(this.session, extension, call, this.tabs),
          { headers }
        )
      } else {
        response = await this.dispatch(id, grant, call, headers)
      }
      return current() ? response : new Response(null, { status: 403 })
    } catch (error) {
      if (!current()) {
        return new Response(null, { status: 403 })
      }
      if (error instanceof ContextMenuError || error instanceof TabOperationError) {
        return Response.json({ ok: false, error: error.message }, { headers })
      }
      // Never pass a Node/Electron error (which can contain filesystem paths) to the extension.
      return Response.json({ ok: false, error: 'Extension API call failed' }, { headers })
    }
  }
}
