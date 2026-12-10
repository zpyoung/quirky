import { hasRuntimeRpcErrorCode } from '../../../shared/runtime-rpc-error-code'

export const DEFINITIVE_BROWSER_CREATE_FAILURE_CODES = [
  'browser_error',
  'capability_unsupported',
  'invalid_argument',
  'invalid_params',
  'method_not_found',
  'runtime_rpc_queue_overloaded',
  'selector_ambiguous',
  'selector_not_found',
  'unauthorized'
] as const

const BROWSER_CREATE_FAILURE_CODES = [
  ...DEFINITIVE_BROWSER_CREATE_FAILURE_CODES,
  'browser_unavailable',
  'browser_profile_unavailable',
  'browser_owner_unavailable',
  'browser_host_unavailable',
  'browser_command_unavailable',
  'browser_tab_not_found',
  'browser_timeout',
  'runtime_compat_block',
  'runtime_timeout',
  'runtime_unavailable',
  'runtime_error'
] as const

export type RuntimeBrowserOpenFailure = {
  stage: 'prepare' | 'create' | 'materialize'
  code: (typeof BROWSER_CREATE_FAILURE_CODES)[number] | 'closed_before_open' | 'unknown'
}

export function browserCreateFailureCode(error: unknown): RuntimeBrowserOpenFailure['code'] {
  return (
    BROWSER_CREATE_FAILURE_CODES.find((code) => hasRuntimeRpcErrorCode(error, code)) ?? 'unknown'
  )
}

export function browserCreateErrorForLog(
  mode: 'details' | 'operation-only' | undefined,
  error: unknown
): string {
  return mode === 'operation-only'
    ? browserCreateFailureCode(error)
    : error instanceof Error
      ? error.message
      : String(error)
}
