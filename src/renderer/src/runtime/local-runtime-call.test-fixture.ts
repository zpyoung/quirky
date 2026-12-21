import { vi, type Mock } from 'vitest'
import type { RuntimeRpcResponse } from '../../../shared/runtime-rpc-envelope'

/** One handler per runtime method, called with that method's params. */
export type LocalRuntimeMethods = Record<string, (params: never) => unknown>

/**
 * `window.api.runtime` as this machine answers it: each named method runs its handler, a throw
 * comes back as an error envelope, and any other method is refused by name.
 */
export function localRuntimeApi(methods: LocalRuntimeMethods): {
  call: Mock<
    (args: {
      method: string
      params?: unknown
      callId?: string
    }) => Promise<RuntimeRpcResponse<unknown>>
  >
  cancelCall: Mock<(callId: string) => void>
} {
  const _meta = { runtimeId: 'local-runtime' }
  return {
    call: vi.fn(async ({ method, params }) => {
      const handler = methods[method]
      if (!handler) {
        const error = { code: 'method_not_found', message: `Unknown method: ${method}` }
        return { id: 'local', ok: false as const, error, _meta }
      }
      try {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each test's handler names the params its own method receives.
        return { id: 'local', ok: true as const, result: await handler(params as never), _meta }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { id: 'local', ok: false as const, error: { code: 'runtime_error', message }, _meta }
      }
    }),
    cancelCall: vi.fn()
  }
}
