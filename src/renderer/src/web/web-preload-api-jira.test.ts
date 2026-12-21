import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeRpcResponse } from '../../../shared/runtime-rpc-envelope'
import {
  installBrowserGlobals,
  writeStoredRuntimeEnvironment
} from './web-preload-api-test-harness'

type RuntimeCall = { method: string; params: unknown }

function mockRuntimeClient(resultFor: (method: string) => unknown): RuntimeCall[] {
  const runtimeCalls: RuntimeCall[] = []
  vi.doMock('./web-runtime-client', () => ({
    WebRuntimeClient: class {
      call(method: string, params?: unknown): Promise<RuntimeRpcResponse<unknown>> {
        runtimeCalls.push({ method, params })
        return Promise.resolve({
          id: `call-${runtimeCalls.length}`,
          ok: true,
          result: resultFor(method),
          _meta: { runtimeId: 'runtime-1' }
        })
      }

      close(): void {}
    }
  }))
  return runtimeCalls
}

async function installApi() {
  const globals = installBrowserGlobals('Linux')
  writeStoredRuntimeEnvironment(globals.storage)
  const { installWebPreloadApi } = await import('./web-preload-api')
  installWebPreloadApi()
  // Why: return the globals, not the api proxy, which reads as a thenable.
  return globals
}

describe('web Jira preload API', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.doUnmock('./web-runtime-client')
  })

  it('serves project user search with the site-wide search the server has', async () => {
    const runtimeCalls = mockRuntimeClient(() => [])
    const {
      window: { api }
    } = await installApi()

    await api.jira.listAssignableUsersForProject({
      projectIdOrKey: 'QUIRKY',
      query: 'ann',
      siteId: 'site-1'
    })

    expect(runtimeCalls).toEqual([
      { method: 'jira.searchUsers', params: { query: 'ann', siteId: 'site-1' } }
    ])
  })
})
