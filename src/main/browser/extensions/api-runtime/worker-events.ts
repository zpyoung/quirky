import { createHash, randomBytes } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import { extensionDocumentOrigin } from '../../../../shared/browser-extension-surfaces'
import { extensionObservableNetworkUrl } from './extension-network-url'
import { navigationEvents } from './web-navigation'
import type { ExtensionTab } from './tabs-api'
import type { WorkerGrant } from './worker-load'
import { WORKER_EVENT_PROOF_PREFIX } from './worker-protocol'
import {
  WEB_REQUEST_EVENTS,
  compileWebRequestSubscription,
  extensionMayObserveRequest,
  webRequestDelivery,
  webRequestSubscription,
  type CompiledWebRequestSubscription,
  type ExtensionWebRequestEvent,
  type WebRequestDetails
} from './web-request-filter'

const event = z.enum([
  'contextMenus.onClicked',
  'commands.onCommand',
  'action.onClicked',
  'runtime.onInstalled',
  'cookies.onChanged',
  'notifications.onClicked',
  'notifications.onButtonClicked',
  'notifications.onClosed',
  'notifications.onPermissionLevelChanged',
  ...WEB_REQUEST_EVENTS,
  ...navigationEvents.map((name) => `webNavigation.${name}` as const)
])
export type WorkerEvent = z.infer<typeof event>
export const workerEventSubscription = z.strictObject({
  nonce: z.string().regex(/^[a-f\d]{64}$/),
  events: z.array(event).max(event.options.length),
  webRequests: z.array(webRequestSubscription).max(64).optional()
})
export type WorkerEventSubscription = z.infer<typeof workerEventSubscription>

type EventWorker = Pick<
  Electron.ServiceWorkerMain,
  'scope' | 'scriptURL' | 'isDestroyed' | 'startTask'
>
export type ServiceWorkers = Pick<Electron.ServiceWorkers, 'on' | 'off' | 'getAllRunning'> & {
  getWorkerFromVersionID(version: number): EventWorker | undefined
  startWorkerForScope(scope: string): Promise<EventWorker>
}
type Channel = {
  controller: ReadableStreamDefaultController<Uint8Array>
  worker: EventWorker
  version: number
}
export type ExtensionActionGesture = Pick<ExtensionTab, 'id' | 'windowId' | 'contents'> & {
  expires: number
  current: () => boolean
  captureCurrent?: () => boolean
}
type Pending = {
  event: WorkerEvent
  args: unknown[]
  expires: number
  gesture?: ExtensionActionGesture
  webRequestRegistration?: string
}
const encoder = new TextEncoder()
const PROOF_TTL = 3_000
const EVENT_TTL = 10_000
const MAX_PENDING = 16
const WEB_REQUEST_WAKE_INTERVAL_MS = 30_000

export class ExtensionWorkerEvents {
  private readonly scope: string
  private readonly proofs = new Map<string, { version: number; expires: number }>()
  private readonly gestures = new Map<string, ExtensionActionGesture>()
  private listeners = new Set<WorkerEvent>()
  private channel?: Channel
  private queue: Pending[] = []
  private starting = false
  private requests = new Map<ExtensionWebRequestEvent, CompiledWebRequestSubscription[]>()
  private nextWebRequestWake = 0

  constructor(
    id: string,
    private readonly grant: WorkerGrant,
    private readonly workers: Omit<ServiceWorkers, 'on' | 'off'>,
    private readonly current: () => boolean
  ) {
    this.scope = `chrome-extension://${id}/`
  }

  private matches(scope: string, scriptUrl: string): boolean {
    if (scope !== this.scope || extensionDocumentOrigin(scriptUrl) !== this.scope.slice(0, -1)) {
      return false
    }
    const url = new URL(scriptUrl)
    try {
      return (
        !url.search &&
        !url.hash &&
        decodeURIComponent(url.pathname.slice(1)) === this.grant.scriptPath
      )
    } catch {
      return false
    }
  }

  proof(details: Electron.MessageDetails): void {
    if (
      details.source !== 'console-api' ||
      details.sourceUrl !== `${this.scope}${this.grant.shimPath}` ||
      !this.current()
    ) {
      return
    }
    if (!details.message.startsWith(WORKER_EVENT_PROOF_PREFIX)) {
      return
    }
    const digest = details.message.slice(WORKER_EVENT_PROOF_PREFIX.length)
    if (!/^[a-f\d]{64}$/.test(digest)) {
      return
    }
    const native = this.workers.getAllRunning()[details.versionId]
    // A top-level listener may run before Chromium publishes the running worker.
    if (native && !this.matches(native.scope, native.scriptUrl)) {
      return
    }
    if (this.proofs.size >= MAX_PENDING) {
      const oldest = this.proofs.keys().next().value
      if (oldest) {
        this.proofs.delete(oldest)
      }
    }
    this.proofs.set(digest, { version: details.versionId, expires: Date.now() + PROOF_TTL })
  }

  stopped(version: number): void {
    if (this.channel?.version === version) {
      this.closeChannel()
    }
    for (const [digest, proof] of this.proofs) {
      if (proof.version === version) {
        this.proofs.delete(digest)
      }
    }
  }

  close(): void {
    this.closeChannel()
    this.proofs.clear()
    this.queue = []
    this.listeners.clear()
    this.requests.clear()
  }

  private closeChannel(drain = false): void {
    const channel = this.channel
    this.channel = undefined
    this.gestures.clear()
    if (drain) {
      channel?.controller.close()
    } else {
      channel?.controller.error(new Error('Worker event channel ended'))
    }
  }

  open({ nonce, events, webRequests }: WorkerEventSubscription, headers: HeadersInit): Response {
    if (
      !this.current() ||
      events.some(
        (name) =>
          (name === 'contextMenus.onClicked' && !this.grant.permissions.has('contextMenus')) ||
          (name === 'action.onClicked' && !this.grant.action) ||
          (name === 'cookies.onChanged' && !this.grant.permissions.has('cookies')) ||
          (name.startsWith('notifications.') && !this.grant.permissions.has('notifications')) ||
          (name.startsWith('webRequest.') && !this.grant.permissions.has('webRequest')) ||
          (name.startsWith('webNavigation.') && !this.grant.permissions.has('webNavigation'))
      )
    ) {
      return new Response(null, { status: 403, headers })
    }
    const filters = new Map<ExtensionWebRequestEvent, CompiledWebRequestSubscription[]>()
    const registrations = new Set<string>()
    const ids = new Set<number>()
    for (const request of webRequests ?? []) {
      if (
        !this.grant.permissions.has('webRequest') ||
        ids.has(request.id) ||
        !events.includes(request.event)
      ) {
        return new Response(null, { status: 400, headers })
      }
      const compiled = compileWebRequestSubscription(request)
      if (!compiled) {
        return new Response(null, { status: 400, headers })
      }
      ids.add(request.id)
      registrations.add(compiled.registrationKey)
      const group = filters.get(compiled.event)
      if (group) {
        group.push(compiled)
      } else {
        filters.set(compiled.event, [compiled])
      }
    }
    // The protocol identifies the loaded extension, not the JS context. Only Chromium's
    // worker observer can attest that the shim ran in this Session's exact worker version.
    const digest = createHash('sha256').update(nonce).digest('hex')
    const proof = this.proofs.get(digest)
    if (!proof || proof.expires < Date.now()) {
      this.proofs.delete(digest)
      return new Response(null, { status: 409, headers })
    }
    const native = this.workers.getAllRunning()[proof.version]
    const worker = native ? this.workers.getWorkerFromVersionID(proof.version) : undefined
    if (!native || !worker) {
      return new Response(null, { status: 409, headers })
    }
    this.proofs.delete(digest)
    if (
      worker.isDestroyed() ||
      !this.matches(native.scope, native.scriptUrl) ||
      !this.matches(worker.scope, worker.scriptURL)
    ) {
      return new Response(null, { status: 403, headers })
    }
    // A filter update by the same worker must not discard events already queued to its stream.
    this.closeChannel(this.channel?.version === proof.version)
    this.listeners = new Set(events)
    this.requests = filters
    this.queue = this.queue.filter(({ event: pending, webRequestRegistration }) =>
      webRequestRegistration === undefined
        ? !pending.startsWith('webRequest.')
        : registrations.has(webRequestRegistration)
    )
    if (!this.listeners.size) {
      this.queue = []
      return new Response(null, { status: 204, headers })
    }
    let opened: Channel | undefined
    const body = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          opened = { controller, worker, version: proof.version }
          this.channel = opened
          controller.enqueue(encoder.encode('\n'))
          this.flush()
        },
        pull: () => this.flush(),
        cancel: () => {
          if (this.channel === opened) {
            this.gestures.clear()
            this.channel = undefined
          }
        }
      },
      { highWaterMark: 2 }
    )
    const installation = this.grant.installation
    if (this.listeners.has('runtime.onInstalled') && installation && !installation.pending) {
      installation.pending = this.dispatchFirstInstall(
        installation.marker,
        installation.previousVersion
      )
    }
    return new Response(body, { headers: { ...headers, 'content-type': 'application/x-ndjson' } })
  }

  private async dispatchFirstInstall(marker: string, previousVersion?: string): Promise<void> {
    // Electron starts an unpacked worker but does not send Chrome's install event. The receipt
    // lives with this installed package and partition, not with a disposable Chromium worker.
    try {
      await mkdir(dirname(marker), { recursive: true, mode: 0o700 })
      if (!this.current()) {
        return
      }
      await writeFile(marker, '', { flag: 'wx', mode: 0o600 })
      this.emit('runtime.onInstalled', [
        previousVersion ? { reason: 'update', previousVersion } : { reason: 'install' }
      ])
    } catch (error) {
      if (!(error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')) {
        console.warn('[browser-extensions] Could not record worker installation')
      }
    }
  }

  listens(event: WorkerEvent): boolean {
    return this.current() && this.listeners.has(event)
  }

  observes(event: ExtensionWebRequestEvent): boolean {
    return (
      this.requests.has(event) &&
      (this.channel !== undefined || this.starting || performance.now() >= this.nextWebRequestWake)
    )
  }

  observe(
    event: ExtensionWebRequestEvent,
    details: WebRequestDetails,
    tab: { id: number; windowId: number }
  ): void {
    const filters = this.requests.get(event)
    if (!filters || !this.current() || details.webContentsId !== tab.id) {
      return
    }
    const url = extensionObservableNetworkUrl(details.url)
    if (
      !url ||
      !extensionMayObserveRequest(
        this.scope.slice('chrome-extension://'.length, -1),
        this.grant.hosts,
        details,
        url
      )
    ) {
      return
    }
    const redirect = details.redirectURL ? extensionObservableNetworkUrl(details.redirectURL) : null
    const projected =
      redirect && this.grant.hosts.some((matches) => matches(redirect))
        ? details
        : details.redirectURL
          ? { ...details, redirectURL: undefined }
          : details
    for (const filter of filters) {
      const payload = webRequestDelivery(projected, url, tab.id, tab.windowId, filter)
      if (payload) {
        this.emit(event, [payload, filter.id], undefined, filter.registrationKey)
      }
    }
  }

  emit(
    event: WorkerEvent,
    args: unknown[],
    gesture?: ExtensionActionGesture,
    webRequestRegistration?: string
  ): boolean {
    if (!this.current() || !this.listeners.has(event)) {
      return false
    }
    if (webRequestRegistration !== undefined && !this.channel && !this.starting) {
      const now = performance.now()
      if (now < this.nextWebRequestWake) {
        return false
      }
      this.nextWebRequestWake = now + WEB_REQUEST_WAKE_INTERVAL_MS
    }
    if (this.queue.length >= MAX_PENDING) {
      if (webRequestRegistration !== undefined) {
        return false
      }
      this.queue.shift()
    }
    this.queue.push({
      event,
      args,
      expires: Date.now() + EVENT_TTL,
      gesture: event === 'action.onClicked' ? gesture : undefined,
      webRequestRegistration
    })
    this.flush()
    if (!this.channel && !this.starting) {
      this.starting = true
      void this.workers
        .startWorkerForScope(this.scope)
        .then(
          (worker) => {
            if (!this.current() || !worker || !this.matches(worker.scope, worker.scriptURL)) {
              this.queue = []
            }
          },
          () => {
            this.queue = []
          }
        )
        .finally(() => {
          this.starting = false
        })
    }
    return true
  }

  takeGesture(proof: string | undefined): ExtensionActionGesture | undefined {
    if (!proof) {
      return undefined
    }
    const gesture = this.gestures.get(proof)
    this.gestures.delete(proof)
    const channel = this.channel
    return gesture &&
      channel &&
      !channel.worker.isDestroyed() &&
      this.workers.getAllRunning()[channel.version] &&
      this.current() &&
      gesture.expires >= Date.now() &&
      gesture.current()
      ? gesture
      : undefined
  }

  private issueGesture(gesture: ExtensionActionGesture | undefined): string | undefined {
    if (!gesture || gesture.expires < Date.now() || !gesture.current()) {
      return undefined
    }
    if (this.gestures.size >= MAX_PENDING) {
      const oldest = this.gestures.keys().next().value
      if (oldest) {
        this.gestures.delete(oldest)
      }
    }
    const nonce = randomBytes(32).toString('hex')
    this.gestures.set(nonce, gesture)
    return nonce
  }

  private flush(): void {
    const channel = this.channel
    if (!channel || !this.current()) {
      return
    }
    if (channel.worker.isDestroyed() || !this.workers.getAllRunning()[channel.version]) {
      this.stopped(channel.version)
      return
    }
    while (this.queue.length && (channel.controller.desiredSize ?? 0) > 0) {
      const next = this.queue.shift()
      if (!next || next.expires < Date.now() || !this.listeners.has(next.event)) {
        continue
      }
      channel.controller.enqueue(
        encoder.encode(
          `${JSON.stringify({ event: next.event, args: next.args, gesture: this.issueGesture(next.gesture) })}\n`
        )
      )
      try {
        channel.worker.startTask().end()
      } catch {
        // The worker can stop between publishing the event and resetting its idle timer.
      }
    }
  }
}
