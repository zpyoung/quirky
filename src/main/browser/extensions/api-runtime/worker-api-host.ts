import { z } from 'zod'
import { extensionDocumentOrigin } from '../../../../shared/browser-extension-surfaces'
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

export type ExtensionProtocolSession = {
  protocol: Pick<Electron.Protocol, 'handle' | 'unhandle'>
  extensions: Pick<Electron.Extensions, 'getExtension'>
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
  z.strictObject({ method: z.literal('webNavigation.events'), args: z.tuple([]) }),
  ...managementCalls,
  ...tabOperationCalls,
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

/** One handler for one admitted Session, kept off the app/default profile. */
export class ExtensionWorkerApiHost {
  private readonly grants = new Map<string, WorkerGrant>()
  private readonly navigationStreams = new Map<
    string,
    ReadableStreamDefaultController<Uint8Array>
  >()
  private readonly encoder = new TextEncoder()
  private attached = false

  constructor(
    private readonly session: ExtensionProtocolSession,
    private readonly admitted: () => boolean,
    private readonly tabs: () => ExtensionTabSnapshot,
    private readonly management?: ManagementOwner,
    private readonly lifecycle?: BrowserTabLifecycle
  ) {}

  admit(extensionId: string, grant: WorkerGrant): void {
    if (!this.attached) {
      this.session.protocol.handle(EXTENSION_WORKER_SCHEME, (request) => this.handle(request))
      this.attached = true
    }
    this.stopNavigationStream(extensionId)
    this.grants.set(extensionId, grant)
  }

  revoke(extensionId: string): void {
    this.grants.delete(extensionId)
    this.stopNavigationStream(extensionId)
  }

  close(): void {
    this.grants.clear()
    for (const id of this.navigationStreams.keys()) {
      this.stopNavigationStream(id)
    }
    if (this.attached) {
      this.attached = false
      this.session.protocol.unhandle(EXTENSION_WORKER_SCHEME)
    }
  }

  deliverNavigation(guest: Electron.WebContents, event: NavigationEvent): void {
    if (guest.isDestroyed() || guest.session !== this.session) {
      return
    }
    for (const [id, stream] of this.navigationStreams) {
      const grant = this.grants.get(id)
      if (!grant?.permissions.has('webNavigation') || !this.isAuthorized(id, grant)) {
        this.stopNavigationStream(id)
        continue
      }
      const details = event.detailsFor(id)
      if (!details) {
        continue
      }
      const chunk = this.encoder.encode(`${JSON.stringify({ name: event.name, details })}\n`)
      if (chunk.byteLength > (stream.desiredSize ?? 0)) {
        this.stopNavigationStream(id)
      } else {
        stream.enqueue(chunk)
      }
    }
  }

  private isAuthorized(id: string, grant: WorkerGrant): boolean {
    return (
      this.admitted() &&
      this.grants.get(id) === grant &&
      this.session.extensions.getExtension(id)?.path === grant.path
    )
  }

  private stopNavigationStream(id: string): void {
    const stream = this.navigationStreams.get(id)
    if (stream) {
      this.navigationStreams.delete(id)
      stream.error(new Error('Navigation event stream closed'))
    }
  }

  private navigationStream(id: string, headers: HeadersInit): Response {
    this.stopNavigationStream(id)
    let subscription: ReadableStreamDefaultController<Uint8Array>
    return new Response(
      new ReadableStream<Uint8Array>(
        {
          start: (controller) => {
            subscription = controller
            this.navigationStreams.set(id, controller)
            controller.enqueue(this.encoder.encode('\n'))
          },
          cancel: () => {
            if (this.navigationStreams.get(id) === subscription) {
              this.navigationStreams.delete(id)
            }
          }
        },
        { highWaterMark: 256 * 1024, size: (chunk) => chunk.byteLength }
      ),
      { headers }
    )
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
    const authorized = () => this.isAuthorized(id, grant)
    switch (call.method) {
      case 'tabs.query':
      case 'tabs.get':
      case 'tabs.getCurrent':
      case 'storage.managed.get':
        return json(dispatchRead(id, grant, call, this.tabs))
      case 'webNavigation.events':
      case 'webNavigation.getAllFrames':
      case 'webNavigation.getFrame':
        if (!grant.permissions.has('webNavigation')) {
          return error('The webNavigation permission is required')
        }
        if (call.method === 'webNavigation.events') {
          return this.navigationStream(id, headers)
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
    if (!grant || this.session.extensions.getExtension(id)?.path !== grant.path) {
      return new Response(null, { status: 403 })
    }
    const parsed = envelope.safeParse(await readRequest(request))
    if (!parsed.success) {
      return new Response(null, { status: 400 })
    }
    const { token, method, args } = parsed.data
    if (token !== grant.token || !this.isAuthorized(id, grant)) {
      return new Response(null, { status: 403 })
    }
    const headers = { 'access-control-allow-origin': origin, 'cache-control': 'no-store' }
    try {
      return await this.dispatch(id, grant, { method, args }, headers)
    } catch (error) {
      if (error instanceof TabOperationError) {
        return Response.json({ ok: false, error: error.message }, { headers })
      }
      // Never pass a Node/Electron error (which can contain filesystem paths) to the extension.
      return Response.json({ ok: false, error: 'Extension API call failed' }, { headers })
    }
  }
}
