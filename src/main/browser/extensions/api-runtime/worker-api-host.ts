import { z } from 'zod'
import { extensionDocumentOrigin } from '../../../../shared/browser-extension-surfaces'
import { dispatchExtensionAction, forgetExtensionAction } from './action-api'
import { dispatchCookieCall } from './cookies-api'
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

export type ExtensionProtocolSession = {
  protocol: Pick<Electron.Protocol, 'handle' | 'unhandle'>
  extensions: Pick<Electron.Extensions, 'getExtension'>
}

const MAX_REQUEST_BYTES = 64 * 1024
const envelope = z.strictObject({
  token: z.string().regex(/^[\da-f]{64}$/),
  method: z.string(),
  args: z.array(z.unknown()).max(1)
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

function dispatch(
  id: string,
  grant: WorkerGrant,
  raw: unknown,
  tabs: () => ExtensionTabSnapshot
): Reply {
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

/** One handler for one admitted Session, kept off the app/default profile. */
export class ExtensionWorkerApiHost {
  private readonly grants = new Map<string, WorkerGrant>()
  private attached = false

  constructor(
    private readonly session: ExtensionProtocolSession,
    private readonly admitted: () => boolean,
    private readonly tabs: () => ExtensionTabSnapshot,
    private readonly cookies?: WorkerCookieStore
  ) {}

  admit(extensionId: string, grant: WorkerGrant): void {
    if (!this.attached) {
      this.session.protocol.handle(EXTENSION_WORKER_SCHEME, (request) => this.handle(request))
      this.attached = true
    }
    this.grants.set(extensionId, grant)
  }

  revoke(extensionId: string): void {
    this.grants.delete(extensionId)
    forgetExtensionAction(this.session, extensionId)
  }

  close(): void {
    this.grants.clear()
    if (this.attached) {
      this.attached = false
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
    if (!grant || this.session.extensions.getExtension(id)?.path !== grant.path) {
      return new Response(null, { status: 403 })
    }
    const parsed = envelope.safeParse(await readRequest(request))
    if (!parsed.success) {
      return new Response(null, { status: 400 })
    }
    const { token, method, args } = parsed.data
    const current = () => {
      const extension = this.session.extensions.getExtension(id)
      return this.grants.get(id) === grant && this.admitted() && extension?.path === grant.path
        ? extension
        : null
    }
    const extension = current()
    if (token !== grant.token || !extension) {
      return new Response(null, { status: 403 })
    }
    const headers = { 'access-control-allow-origin': origin, 'cache-control': 'no-store' }
    try {
      const call = { method, args }
      const reply = method.startsWith('cookies.')
        ? await dispatchCookieCall(grant, call, this.tabs, this.cookies, () => current() !== null)
        : method.startsWith('action.')
          ? await dispatchExtensionAction(this.session, extension, call, this.tabs)
          : dispatch(id, grant, call, this.tabs)
      return current() ? Response.json(reply, { headers }) : new Response(null, { status: 403 })
    } catch {
      if (!current()) {
        return new Response(null, { status: 403 })
      }
      // Never pass a Node/Electron error (which can contain filesystem paths) to the extension.
      return Response.json({ ok: false, error: 'Extension API call failed' }, { headers })
    }
  }
}
