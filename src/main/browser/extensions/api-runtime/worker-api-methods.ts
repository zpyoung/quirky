import { z } from 'zod'
import { contextMenuCalls } from './context-menus'
import { dispatchManagement, managementCalls, type ManagementOwner } from './management-api'
import { dispatchTabOperation, tabOperationCalls, type BrowserTabLifecycle } from './tab-operations'
import {
  extensionTabId,
  extensionTabQuery,
  getExtensionTab,
  InvalidExtensionTabPattern,
  queryExtensionTabs,
  type ExtensionTabSnapshot
} from './tabs-api'
import { allFramesQuery, frameQuery, getExtensionFrame, getExtensionFrames } from './web-navigation'
import type { ExtensionProtocolSession } from './worker-api-host'
import type { WorkerGrant } from './worker-load'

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

export async function dispatchCoreExtensionCall({
  id,
  grant,
  raw,
  headers,
  authorized,
  session,
  tabs,
  management,
  lifecycle
}: {
  id: string
  grant: WorkerGrant
  raw: unknown
  headers: HeadersInit
  authorized: () => boolean
  session: ExtensionProtocolSession
  tabs: () => ExtensionTabSnapshot
  management?: ManagementOwner
  lifecycle?: BrowserTabLifecycle
}): Promise<Response> {
  const json = (value: unknown) => Response.json(value, { headers })
  const ok = (value: unknown) => json({ ok: true, value })
  const error = (message: string) => json({ ok: false, error: message })
  const parsed = invocation.safeParse(raw)
  if (!parsed.success) {
    return error('Unsupported extension API method or invalid arguments')
  }
  const call = parsed.data
  switch (call.method) {
    case 'tabs.query':
    case 'tabs.get':
    case 'tabs.getCurrent':
    case 'storage.managed.get':
      return json(dispatchRead(id, grant, call, tabs))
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
          ? getExtensionFrame(tabs(), session, id, call.args[0])
          : getExtensionFrames(tabs(), session, id, call.args[0].tabId)
      )
    case 'management.getSelf':
    case 'management.getAll':
    case 'management.get':
    case 'management.setEnabled':
      if (call.method !== 'management.getSelf' && !grant.permissions.has('management')) {
        return error('The management permission is required')
      }
      return management
        ? json(await dispatchManagement(call, id, management, session.extensions, authorized))
        : error('Extension management is unavailable')
    default: {
      const result = await dispatchTabOperation(
        call,
        { id, grant },
        session,
        tabs,
        authorized,
        lifecycle
      )
      return authorized() ? ok(result) : error('Extension API request was refused')
    }
  }
}
