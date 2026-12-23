import { vi } from 'vitest'

type Params = Record<string, unknown>

type CatalogRoute = {
  /** Where the test's stub lives, as `namespace.operation`. */
  stub: string
  args?: (params: Params) => unknown[]
  reply?: (result: unknown) => unknown
}

const asParams = (params: Params): unknown[] => [params]
const wrap =
  (key: string) =>
  (result: unknown): unknown => ({ [key]: result })

const CATALOG_ROUTES: Record<string, CatalogRoute> = {
  'projectGroup.list': { stub: 'projectGroups.list', reply: wrap('groups') },
  'projectGroup.create': { stub: 'projectGroups.create', args: asParams, reply: wrap('group') },
  'projectGroup.update': { stub: 'projectGroups.update', args: asParams, reply: wrap('group') },
  'projectGroup.delete': { stub: 'projectGroups.delete', args: asParams, reply: wrap('deleted') },
  'projectGroup.moveProject': {
    stub: 'projectGroups.moveProject',
    args: ({ repo, repoHostId, connectionId: _connectionId, ...rest }) => [
      { projectId: repo, hostId: repoHostId, ...rest }
    ],
    reply: wrap('repo')
  },
  'projectGroup.importNested': { stub: 'projectGroups.importNested', args: asParams },
  'folderWorkspace.list': { stub: 'folderWorkspaces.list', reply: wrap('folderWorkspaces') },
  'folderWorkspace.create': {
    stub: 'folderWorkspaces.create',
    args: asParams,
    reply: wrap('folderWorkspace')
  },
  'folderWorkspace.update': {
    stub: 'folderWorkspaces.update',
    args: asParams,
    reply: wrap('folderWorkspace')
  },
  'folderWorkspace.delete': {
    stub: 'folderWorkspaces.delete',
    args: asParams,
    reply: (result) => (typeof result === 'boolean' ? { deleted: result } : result)
  },
  'folderWorkspace.getPathStatus': {
    stub: 'folderWorkspaces.getPathStatus',
    args: asParams,
    reply: wrap('status')
  }
}

type RuntimeCallArgs = { method: string; params?: unknown; callId?: string }
type StubbedApi = {
  runtime?: { call?: (args: RuntimeCallArgs) => unknown; cancelCall?: unknown }
}

function stubFor(api: object, path: string): ((...args: unknown[]) => unknown) | undefined {
  const [namespace, operation] = path.split('.')
  const stub: unknown = Reflect.get(Reflect.get(api, namespace) ?? {}, operation)
  return typeof stub === 'function' ? (stub as (...args: unknown[]) => unknown) : undefined
}

/**
 * Makes a stubbed `window.api` answer this machine's catalog methods from its per-operation stubs,
 * looked up at call time. Other methods go to the api's own `runtime.call`, if it had one.
 */
export function answerLocalCatalogCalls<T extends object>(api: T): T {
  const target = api as T & StubbedApi
  const previous = target.runtime?.call
  const _meta = { runtimeId: 'local-runtime' }
  const call = vi.fn(async (request: RuntimeCallArgs) => {
    const route = CATALOG_ROUTES[request.method]
    const stub = route && stubFor(api, route.stub)
    if (!stub) {
      if (previous) {
        return previous(request)
      }
      const error = { code: 'method_not_found', message: `Unknown method: ${request.method}` }
      return { id: 'local', ok: false, error, _meta }
    }
    try {
      const params = (request.params ?? {}) as Params
      const result = await stub(...(route.args?.(params) ?? []))
      return { id: 'local', ok: true, result: route.reply ? route.reply(result) : result, _meta }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const code = (error as { code?: string } | null)?.code ?? 'runtime_error'
      return { id: 'local', ok: false, error: { code, message }, _meta }
    }
  })
  target.runtime = { ...target.runtime, call, cancelCall: target.runtime?.cancelCall ?? vi.fn() }
  return target
}
