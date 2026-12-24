import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeRpcResponse } from '../../../shared/runtime-rpc-envelope'
import {
  installApi,
  installBrowserGlobals,
  writeStoredRuntimeEnvironment
} from './web-preload-api-test-harness'

describe('web GitHub preload API', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.doUnmock('./web-runtime-client')
  })

  it('keeps the web GitHub preload key set in parity with the preload contract', async () => {
    const { api } = await installApi('Linux')

    expect(Object.keys(api.gh).sort()).toEqual(
      [
        'diagnoseAuth',
        'enqueuePRRefresh',
        'notifyWorkItemMutated',
        'onPRRefreshEvent',
        'onWorkItemMutated',
        'refreshPRNow',
        'reportVisiblePRRefreshCandidates',
        'viewer'
      ].sort()
    )
  })

  it('answers a manual PR refresh from the paired host', async () => {
    const runtimeCalls: { method: string; params: unknown }[] = []
    const found = {
      kind: 'found',
      pr: { number: 9, url: 'https://github.com/acme/quirky/pull/9' },
      fetchedAt: 5
    }
    vi.doMock('./web-runtime-client', () => ({
      WebRuntimeClient: class {
        call(method: string, params?: unknown): Promise<RuntimeRpcResponse<unknown>> {
          runtimeCalls.push({ method, params })
          return Promise.resolve({
            id: `call-${runtimeCalls.length}`,
            ok: true,
            result: found,
            _meta: { runtimeId: 'runtime-1' }
          })
        }

        close(): void {}
      }
    }))

    const globals = installBrowserGlobals('Linux')
    writeStoredRuntimeEnvironment(globals.storage)
    const { installWebPreloadApi } = await import('./web-preload-api')
    installWebPreloadApi()

    await expect(
      globals.window.api.gh.refreshPRNow({
        candidate: {
          cacheKey: 'repo-1:feature',
          repoKind: 'git',
          repoId: 'repo-1',
          repoPath: '/workspace/repo',
          branch: 'feature',
          currentHeadOid: 'head-oid',
          linkedPRNumber: null,
          fallbackPRNumber: 9,
          fallbackPRSource: 'pr-cache'
        }
      })
    ).resolves.toEqual(found)
    expect(runtimeCalls).toEqual([
      {
        method: 'github.prForBranch',
        params: {
          repo: 'id:repo-1',
          branch: 'feature',
          linkedPRNumber: null,
          fallbackPRNumber: 9,
          currentHeadOid: 'head-oid',
          acceptMergedFallbackPR: true
        }
      }
    ])
  })
})
