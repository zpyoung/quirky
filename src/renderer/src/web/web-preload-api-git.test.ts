import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeRpcResponse } from '../../../shared/runtime-rpc-envelope'
import type * as AbortableRuntimeEnvironmentCall from '../runtime/abortable-runtime-environment-call'
import {
  installBrowserGlobals,
  writeStoredRuntimeEnvironment
} from './web-preload-api-test-harness'

describe('web runtime call cancellation', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.doUnmock('../runtime/abortable-runtime-environment-call')
  })

  it("aborts the server's work when a call with a callId is cancelled", async () => {
    let serverSignal: AbortSignal | undefined
    vi.doMock('../runtime/abortable-runtime-environment-call', async (importOriginal) => {
      const actual = await importOriginal<typeof AbortableRuntimeEnvironmentCall>()
      return {
        ...actual,
        callAbortableRuntimeEnvironment: (
          _environmentId: string,
          _method: string,
          _params: unknown,
          _timeoutMs: number | undefined,
          signal: AbortSignal
        ): Promise<RuntimeRpcResponse<unknown>> => {
          serverSignal = signal
          return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(actual.createRuntimeRpcAbortError()))
          })
        }
      }
    })

    const globals = installBrowserGlobals('Linux')
    writeStoredRuntimeEnvironment(globals.storage)
    const { installWebPreloadApi } = await import('./web-preload-api')
    installWebPreloadApi()

    const diff = globals.window.api.runtime.call({
      method: 'git.diff',
      params: { worktree: 'id:wt-1', filePath: 'src/file.ts', staged: false },
      callId: 'diff-1'
    })
    const assertion = expect(diff).rejects.toThrow('Runtime request aborted')
    globals.window.api.runtime.cancelCall('diff-1')

    await assertion
    expect(serverSignal?.aborted).toBe(true)
  })
})
