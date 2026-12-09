import type { z } from 'zod'
import { AcpAgentError, AcpInvalidResponseError, acpAuthRequiredError } from './acp-errors'
import type { AcpJsonRpcPeer } from './acp-json-rpc-peer'
import { acpStepBound } from './acp-peer-limits'

export function callAcpSession<T>(
  peer: AcpJsonRpcPeer,
  method: string,
  params: unknown,
  schema: z.ZodType<T>,
  answered: ((signedIn: boolean) => void) | undefined
): Promise<T> {
  return peer.request(method, params, {
    ...acpStepBound(method),
    settle: settleAcpSessionCall(method, schema, answered)
  })
}

export function settleAcpSessionCall<T>(
  method: string,
  schema: z.ZodType<T>,
  answered: ((signedIn: boolean) => void) | undefined
): (response: AcpResponse) => T {
  return (response) => {
    if ('error' in response) {
      const error = response.error
      if (error instanceof AcpAgentError && error.code === -32000) {
        answered?.(false)
        throw acpAuthRequiredError(error)
      }
      throw error
    }
    const value = readAcpResult(method, response.value, schema)
    if (['session/new', 'session/load', 'session/resume'].includes(method)) {
      answered?.(true)
    }
    return value
  }
}

export function readAcpResult<T>(method: string, value: unknown, schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    throw new AcpInvalidResponseError(`Invalid ACP response: ${method}`, value, parsed.error.issues)
  }
  return parsed.data
}

export type AcpResponse = { value: unknown } | { error: Error }
export type AcpRequestOptions<T = unknown> = {
  timeoutMs?: number | null
  settle: (response: AcpResponse) => T
}
export type AcpPendingResponse = {
  method: string
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer?: ReturnType<typeof setTimeout>
}

export function readAcpResponse(response: AcpResponse): unknown {
  if ('error' in response) {
    throw response.error
  }
  return response.value
}
