import { createHash } from 'node:crypto'
import {
  getPreferredPairedRuntimeConnection,
  redactRuntimeEnvironment,
  type KnownRuntimeEnvironment,
  type PublicKnownRuntimeEnvironment
} from '../../../shared/runtime-environments'

/** A digest of a paired server's persistent E2EE host key, safe to show the renderer or save. */
export function runtimeHostKeyFingerprint(publicKeyB64: string): string {
  return createHash('sha256').update(publicKeyB64).digest('hex').slice(0, 32)
}

/**
 * The redacted record plus a digest of the host's E2EE public key. The host keeps that key in its
 * own profile across updates and proves it in every pairing handshake; a reinstalled or different
 * host has another. The renderer cannot see the key itself, so it compares this digest.
 */
export function publicRuntimeEnvironmentWithHostKey(
  environment: KnownRuntimeEnvironment
): PublicKnownRuntimeEnvironment {
  const publicKey = getPreferredPairedRuntimeConnection(environment).hostPublicKeyB64
  return {
    ...redactRuntimeEnvironment(environment),
    ...(publicKey ? { hostKeyFingerprint: runtimeHostKeyFingerprint(publicKey) } : {})
  }
}
