/**
 * Deploy failures that mean managed quirkyd can't run on this host at all, as opposed to failures
 * a later connect may not hit again. Only these send a host back to the pinned-relay ladder.
 */

/** No quirkyd build exists for this host's platform or target. */
export class QuirkydHostUnsupportedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'QuirkydHostUnsupportedError'
  }
}

/** This build carries no quirkyd template (dev builds): retried once the app version changes. */
export class QuirkydArtifactsUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'QuirkydArtifactsUnavailableError'
  }
}

/** The host refuses port forwarding and can't run the stdio bridge either. */
export class QuirkydStdioBridgeUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'QuirkydStdioBridgeUnavailableError'
  }
}

export const QUIRKYD_TUNNEL_UNAVAILABLE_REASON = 'ssh_tunnel_unavailable'

export type QuirkydHostUnavailableReason =
  | 'unsupported_host'
  | 'artifacts_unavailable'
  | 'libc_unidentified'
  | 'runtime_self_test'
  | 'runtime_noexec'
  | 'security_software'
  | 'native_preflight'
  | typeof QUIRKYD_TUNNEL_UNAVAILABLE_REASON

const UNAVAILABLE_BY_ERROR_NAME: Record<string, QuirkydHostUnavailableReason> = {
  QuirkydHostUnsupportedError: 'unsupported_host',
  QuirkydArtifactsUnavailableError: 'artifacts_unavailable',
  UnidentifiedHostLibcError: 'libc_unidentified',
  RemoteNodeRuntimeSelfTestError: 'runtime_self_test',
  RemoteNodeRuntimeNoexecError: 'runtime_noexec',
  RemoteNodeRuntimeSecurityModifiedError: 'security_software',
  QuirkydStdioBridgeUnavailableError: QUIRKYD_TUNNEL_UNAVAILABLE_REASON
}

// Why only these deferrals: the candidate's native preflight (libc floor, missing libraries) and
// its PTY self-test fail the same way on every retry; races don't.
const UNAVAILABLE_BY_DEFERRAL_CODE: Record<string, QuirkydHostUnavailableReason> = {
  quirkyd_candidate_preflight_failed: 'native_preflight',
  quirkyd_activation_pty_self_test_failed: 'native_preflight'
}

/** Host settings the user can change, so a later connect checks again instead of remembering it. */
export function isQuirkydHostUnavailableFixableOnHost(reason: string): boolean {
  return reason === 'runtime_noexec'
}

export function classifyQuirkydHostUnavailable(
  failure: unknown
): QuirkydHostUnavailableReason | null {
  if (failure instanceof Error) {
    return UNAVAILABLE_BY_ERROR_NAME[failure.name] ?? null
  }
  if (failure && typeof failure === 'object' && 'code' in failure) {
    const code = failure.code
    return typeof code === 'string' ? (UNAVAILABLE_BY_DEFERRAL_CODE[code] ?? null) : null
  }
  return null
}
