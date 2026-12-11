import { z } from 'zod'
import { extensionDocumentOrigin } from '../../../../shared/browser-extension-surfaces'
import { dispatchExtensionAction, forgetExtensionAction, readExtensionAction } from './action-api'
import { matchesExtensionCommand } from './commands'
import {
  ContextMenuError,
  type ContextMenuTarget,
  type VisibleExtensionMenu
} from './context-menus'
import { CookieChangeMonitor, type CookieChangeSource } from './cookie-change-monitor'
import { dispatchCookieCall, projectCookieForWorker } from './cookies-api'
import type { ManagementOwner } from './management-api'
import { ExtensionNotifications } from './notifications-api'
import { dispatchSidePanelCall, readSidePanelDocument } from './side-panel-api'
import { captureVisibleExtensionTab } from './tab-capture'
import { TabOperationError, type BrowserTabLifecycle } from './tab-operations'
import type { NavigationEvent } from './web-navigation'
import type { WorkerCookieStore } from './worker-cookie-store'
import { getExtensionTab, type ExtensionTabSnapshot } from './tabs-api'
import { dispatchCoreExtensionCall } from './worker-api-methods'
import { extensionWorkerRequestOrigin, readExtensionWorkerCall } from './worker-api-request'
import type { WorkerGrant } from './worker-load'
import { EXTENSION_WORKER_CALL, EXTENSION_WORKER_SCHEME } from './worker-protocol'
import {
  ExtensionWorkerEvents,
  workerEventSubscription,
  type ExtensionActionGesture,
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
  private readonly notifications = new Map<string, ExtensionNotifications>()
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
        tab ??= this.tabs().tabs.find((entry) => entry.guest?.id === details.webContentsId)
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
    const target = snapshot.tabs.find(({ contents }) => contents === gesture.contents)
    if (!target?.active || target.windowId !== gesture.windowId) {
      return false
    }
    const { enabled, popup } = readExtensionAction(this.session, extension, target.contents)
    const tab = enabled && !popup && getExtensionTab({ id, grant }, snapshot, target.id)
    return Boolean(
      tab &&
      this.events
        .get(id)
        ?.emit(
          'action.onClicked',
          [tab],
          grant.sidePanel || (grant.permissions.has('activeTab') && gesture.captureCurrent)
            ? { ...gesture, id: target.id }
            : undefined
        )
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
    if (grant.permissions.has('notifications')) {
      this.notifications.set(
        extensionId,
        new ExtensionNotifications(
          { id: extensionId, path: grant.path },
          () => this.isLoaded(extensionId, grant),
          (event, args) => {
            this.events.get(extensionId)?.emit(event, args)
          }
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
    this.notifications.get(extensionId)?.close()
    this.notifications.delete(extensionId)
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
    const tab = this.tabs().tabs.find((candidate) => candidate.guest === guest)
    if (!tab) {
      return
    }
    const name = `webNavigation.${event.name}` as const
    for (const [id, events] of this.events) {
      const grant = this.grants.get(id)
      if (!grant?.permissions.has('webNavigation') || !this.isLoaded(id, grant)) {
        continue
      }
      const details = event.detailsFor(id, tab.id)
      if (details) {
        events.emit(name, [details])
      }
    }
  }

  private async handle(request: Request): Promise<Response> {
    if (request.url !== EXTENSION_WORKER_CALL || request.method !== 'POST') {
      return new Response(null, { status: 404 })
    }
    const origin = extensionWorkerRequestOrigin(request)
    if (!origin || !this.admitted()) {
      return new Response(null, { status: 403 })
    }
    const id = origin.slice('chrome-extension://'.length)
    const grant = this.grants.get(id)
    if (!grant || !this.isLoaded(id, grant)) {
      return new Response(null, { status: 403 })
    }
    const parsed = await readExtensionWorkerCall(request)
    if (!parsed) {
      return new Response(null, { status: 400 })
    }
    const { token, method, args, gesture } = parsed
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
          this.notifications
            .get(id)
            ?.watchPermission(
              subscription.data[0].events.includes('notifications.onPermissionLevelChanged')
            )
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
      } else if (method.startsWith('notifications.')) {
        const reply = await (this.notifications.get(id)?.invoke(call, extension.name) ?? {
          ok: false,
          error: 'The notifications permission is required'
        })
        response = Response.json(reply, { headers })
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
      } else if (method.startsWith('sidePanel.')) {
        response = Response.json(
          await dispatchSidePanelCall(
            { session: this.session, extension },
            grant.permissions.has('sidePanel') ? grant.sidePanel : undefined,
            call,
            this.tabs,
            () => this.events.get(id)?.takeGesture(gesture)
          ),
          { headers }
        )
      } else if (method === 'tabs.captureVisibleTab') {
        response = Response.json(
          grant.permissions.has('activeTab')
            ? await captureVisibleExtensionTab(args, this.session, this.tabs, current, () =>
                this.events.get(id)?.takeGesture(gesture)
              )
            : { ok: false, error: 'The activeTab permission is required' },
          { headers }
        )
      } else {
        response = await dispatchCoreExtensionCall({
          id,
          grant,
          raw: call,
          headers,
          authorized: current,
          session: this.session,
          tabs: this.tabs,
          management: this.management,
          lifecycle: this.lifecycle
        })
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
