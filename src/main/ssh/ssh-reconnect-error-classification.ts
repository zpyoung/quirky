import type { SshTarget } from '../../shared/ssh-types'
import type { SshResolvedConfig } from './config/ssh-g-config-resolution'
import { isHostKeyVerificationError } from './ssh-host-key-decision'
import {
  SSH2_STARTUP_TIMEOUT_MESSAGE,
  SSH_DEFINITE_HOST_FAILURE_FRAGMENTS,
  SSH_NETWORK_LIKE_FAILURE_FRAGMENTS,
  SSH_TRANSIENT_ERRNO_CODES
} from '../../shared/ssh-network-failure-vocabulary'

export function isPassphraseError(err: Error): boolean {
  const msg = err.message.toLowerCase()
  return msg.includes('passphrase') || msg.includes('encrypted key') || msg.includes('bad decrypt')
}

function sshErrorLevel(err: Error): unknown {
  return 'level' in err ? err.level : undefined
}

export function isAuthError(err: Error): boolean {
  const msg = err.message.toLowerCase()
  return (
    msg.includes('all configured authentication methods failed') ||
    msg.includes('authentication failed') ||
    msg.includes('too many authentication failures') ||
    /permission denied(?:, please try again\.?| \([^)]*(?:publickey|password|keyboard-interactive|gssapi|hostbased)[^)]*\))/.test(
      msg
    ) ||
    sshErrorLevel(err) === 'client-authentication'
  )
}

export function isAgentFallbackError(err: Error): boolean {
  return isAuthError(err) || sshErrorLevel(err) === 'agent'
}

export function isTransientError(err: Error): boolean {
  if (sshErrorLevel(err) === 'client-timeout' || err.message === SSH2_STARTUP_TIMEOUT_MESSAGE) {
    return true
  }
  const code = 'code' in err && typeof err.code === 'string' ? err.code : undefined
  if (code && SSH_TRANSIENT_ERRNO_CODES.has(code)) {
    return true
  }
  if (err.message.includes('ETIMEDOUT')) {
    return true
  }
  if (err.message.includes('ECONNREFUSED')) {
    return true
  }
  if (err.message.includes('ECONNRESET')) {
    return true
  }
  return false
}

const SYSTEM_SSH_FALLBACK_ERROR_CODES = new Set(['EHOSTUNREACH', 'ENETUNREACH'])

export function isSystemSshFallbackError(err: Error): boolean {
  const code = 'code' in err && typeof err.code === 'string' ? err.code : undefined
  if (code && SYSTEM_SSH_FALLBACK_ERROR_CODES.has(code)) {
    return true
  }
  return err.message.includes('EHOSTUNREACH') || err.message.includes('ENETUNREACH')
}

/** ssh2 supports fewer algorithms than OpenSSH (no host certificates, for one), so no shared algorithm is a client gap. */
export function isSsh2AlgorithmNegotiationError(err: Error): boolean {
  return err.message.startsWith('Handshake failed: no matching ')
}

// Why: ssh2 has no gssapi-with-mic support. When the effective OpenSSH config
// enables GSSAPIAuthentication (often a distro-wide /etc/ssh default), a
// Kerberos ticket can still authenticate through the system ssh binary after
// key/agent auth fails — but only auth-shaped failures qualify, so network
// errors keep their existing retry semantics.
export function isGssapiSystemSshFallbackCandidate(
  err: Error,
  target: Pick<SshTarget, 'gssapiAuthentication'>,
  resolved: Pick<SshResolvedConfig, 'gssapiAuthentication'> | null
): boolean {
  // Why: targets with an explicit per-host flag already tried system ssh
  // proactively during this attempt; probing again cannot succeed.
  if (target.gssapiAuthentication === true) {
    return false
  }
  return (isAuthError(err) || isPassphraseError(err)) && resolved?.gssapiAuthentication === true
}

const DEFINITE_HOST_FAILURE_CODES = new Set(['EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN'])

const OPENSSH_HOST_CONNECT_FAILURE =
  /\bconnect to host .+? port \d+: (?:connection (?:timed out|refused|reset(?: by peer)?)|operation timed out)\b/i

const EMPTY_SYSTEM_SSH_PROBE_EXIT_255 = /^system ssh probe failed \(exit 255\)\.$/

/**
 * Why a second classifier: connect() spends isTransientError on INITIAL_RETRY_ATTEMPTS, so widening
 * it would turn one 30s system-SSH timeout into ~160s of silence and five security-key touch
 * prompts. The reconnect ladder has its own backoff and give-up bound, so it can afford to treat a
 * network-shaped failure as recoverable. Auth stays permanent on both paths.
 */
export function isTransientReconnectError(err: Error): boolean {
  // A denied host key is a decision, not a fault: retrying re-derives the same answer, so the ladder
  // would back off forever against a host it has already refused. Checked by type rather than left
  // to the fragment lists below, which would silently start retrying if the wording changed.
  if (isHostKeyVerificationError(err)) {
    return false
  }
  if (isAuthError(err) || isPassphraseError(err)) {
    return false
  }
  // ssh2's ENOTFOUND is OpenSSH's "could not resolve hostname": a known host's DNS is not back yet.
  if (isTransientError(err) || ('code' in err && err.code === 'ENOTFOUND')) {
    return true
  }
  const message = err.message.toLowerCase()
  return (
    EMPTY_SYSTEM_SSH_PROBE_EXIT_255.test(message) ||
    SSH_NETWORK_LIKE_FAILURE_FRAGMENTS.some((fragment) => message.includes(fragment))
  )
}

/** Definite host failures where a ControlMaster-free retry cannot help. */
export function isDefiniteSystemSshHostFailure(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false
  }
  const code = (err as NodeJS.ErrnoException).code
  if (code && DEFINITE_HOST_FAILURE_CODES.has(code)) {
    return true
  }
  const message = err.message.toLowerCase()
  return (
    SSH_DEFINITE_HOST_FAILURE_FRAGMENTS.some((fragment) => message.includes(fragment)) ||
    OPENSSH_HOST_CONNECT_FAILURE.test(err.message)
  )
}
