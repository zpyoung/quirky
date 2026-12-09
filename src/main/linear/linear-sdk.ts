import type { LinearClient, LinearClientOptions, LinearError } from '@linear/sdk'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { isBunCompiledExecutable } from '../../shared/bun-compiled-executable'
import { QUIRKYD_LINEAR_SDK_ENTRY } from '../../shared/quirkyd-artifacts'
import { resolveQuirkydInstallRoot } from '../quirkyd/quirkyd-app-paths'
import { recoverLinearQuery } from './linear-request-recovery'

// The subset of @linear/sdk that client.ts constructs / type-checks. Declared
// structurally (not `typeof import('@linear/sdk')`) so this loader never forces
// an eager module import and satisfies the no-`import()`-type lint rule.
export type LinearSdkModule = {
  LinearClient: new (options: LinearClientOptions) => LinearClient
  AuthenticationLinearError: new (...args: never[]) => Error
  LinearError: new (...args: never[]) => LinearError
}

// Why: @linear/sdk is a ~2.6MB CJS bundle (~33ms to parse). The Linear client
// module is imported on the main-process startup path (quirky-runtime + ipc), but
// the SDK itself is only needed once the user actually acts on Linear. Load it
// lazily via createRequire so launch never parses it for the majority who never
// connect Linear, and cache it so repeat calls are free. The accessor stays
// synchronous so the client factories don't have to become async.
//
// Kept in its own module (rather than a bare createRequire in client.ts) so
// tests can mock the loader — a raw createRequire bypasses vitest's module
// registry, but `vi.doMock('./linear-sdk', …)` on this module works.
const requireFromMain = createRequire(__filename)
let cached: LinearSdkModule | null = null

export function loadLinearSdk(): LinearSdkModule {
  if (!cached) {
    const sdk: LinearSdkModule = isBunCompiledExecutable()
      ? requireFromMain(join(resolveQuirkydInstallRoot(), QUIRKYD_LINEAR_SDK_ENTRY))
      : requireFromMain('@linear/sdk')
    cached = sdk
  }
  return cached
}

export function createLinearClient(options: LinearClientOptions): LinearClient {
  const client = new (loadLinearSdk().LinearClient)(options)
  const requestOptions = client.options
  const request = client.client.request.bind(client.client)
  const rawRequest = client.client.rawRequest.bind(client.client)
  client.client.request = <Data, Variables extends Record<string, unknown>>(
    query: string,
    variables?: Variables,
    headers?: RequestInit['headers']
  ): Promise<Data> =>
    recoverLinearQuery(
      query,
      () => request<Data, Variables>(query, variables, headers),
      requestOptions
    )
  client.client.rawRequest = <Data, Variables extends Record<string, unknown>>(
    query: string,
    variables?: Variables,
    headers?: RequestInit['headers']
  ) =>
    recoverLinearQuery(
      query,
      () => rawRequest<Data, Variables>(query, variables, headers),
      requestOptions
    )
  return client
}
