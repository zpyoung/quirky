import { runtimeApi } from './runtime-bridge'

/** Runs one of this machine's runtime methods, as every other client does, and unwraps its reply. */
export async function callOwnRuntime<TResult>(
  method: string,
  params: unknown = {}
): Promise<TResult> {
  const response = await runtimeApi.call({ method, params })
  if (!response.ok) {
    throw new Error(response.error.message)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: IPC boundary, response.result is unknown; the preload API type names each method's reply.
  return response.result as TResult
}
