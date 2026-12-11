import {
  createPairedE2EEClientHandshake,
  type PairedE2EEAuthReply,
  type PairedE2EEClientHandshake
} from './paired-e2ee-client-handshake'
import {
  createPairedE2EEFramingPolicy,
  type PairedE2EEFramingPolicy,
  isE2EEV2RequiredHelloClose,
  type PairedE2EEV2LatchStore
} from './paired-e2ee-framing-policy'
import { NODE_PAIRED_E2EE_PRIMITIVES } from './paired-e2ee-node-primitives'
import { remoteRuntimeE2EEV2HostLatchStore } from './remote-runtime-e2ee-v2-host-latch'
import { RemoteRuntimeClientError } from './remote-runtime-client-error'
import {
  E2EE_V2_AES256GCM_RUNTIME_CAPABILITY,
  E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY
} from './device-key-capability'
import type { RuntimeRpcResponse } from './runtime-rpc-envelope'
import type { RuntimeStatus } from './runtime-types'
import { serializeRemoteRuntimePayload } from './remote-runtime-memory-limits'
import { parseRemoteRuntimeJsonText } from './remote-runtime-request-frames'

// Why: a host refusing v2 may be updated while this process runs; try v2 again after a while.
const V2_REFUSAL_MEMORY_MS = 30 * 60_000
const UNSUPPORTED_HELLO_CLOSE_CODE = 4001

const policies = new Map<
  string,
  { policy: PairedE2EEFramingPolicy; store: PairedE2EEV2LatchStore; createdAt: number }
>()
const aes256GcmHosts = new Set<string>()

function framingPolicyFor(
  hostPublicKeyB64: string,
  store: PairedE2EEV2LatchStore
): PairedE2EEFramingPolicy {
  const now = Date.now()
  const existing = policies.get(hostPublicKeyB64)
  if (existing?.store === store && now - existing.createdAt < V2_REFUSAL_MEMORY_MS) {
    return existing.policy
  }
  const policy = createPairedE2EEFramingPolicy(hostPublicKeyB64, store)
  policies.set(hostPublicKeyB64, { policy, store, createdAt: now })
  return policy
}

export type RemoteRuntimeClientHandshake = PairedE2EEClientHandshake & {
  /**
   * How this dial's failure relates to v2: `older-host` (an unproven host refused v2 the way older
   * hosts do), `latched-host` (a host that took v2 before refused it), or `base-v2` (cipher refused).
   */
  v2Refusal: (error: unknown) => 'older-host' | 'latched-host' | 'base-v2' | null
  shouldRedialWithBaseV2: (code: number, reason: string) => boolean
  legacyStatusScopeIsCurrent?: () => boolean
}

type HandshakeOptions = {
  // One-shot dials may try v2 at an unproven host; long-lived sockets wait until it is latched.
  probeV2?: boolean
  // A retry uses the original v2 wire shape and cannot reuse cached optional cipher capabilities.
  // A legacy hello was refused by a v2-only host. The hint may upgrade this dial, not latch the host.
  requireV2?: boolean
  // Legacy dial to a latched host that only reads its status (see latchedHostPredatesV2Token).
  latchedHostCheck?: { isCurrent: () => boolean }
}

/**
 * Desktop and CLI runtime clients. A host this profile has authenticated with v2 always gets v2;
 * legacy reaches it only through the status check below. Otherwise only `probeV2` dials try v2.
 * Throws on an invalid host public key.
 */
export function createRemoteRuntimeClientHandshake(
  hostPublicKeyB64: string,
  options: HandshakeOptions = {}
): RemoteRuntimeClientHandshake {
  const store = remoteRuntimeE2EEV2HostLatchStore()
  const policy = framingPolicyFor(hostPublicKeyB64, store)
  const latched = store.isLatched(hostPublicKeyB64) === true
  const framing = options.latchedHostCheck
    ? 'legacy'
    : latched || options.requireV2
      ? 'v2'
      : options.probeV2
        ? policy.framingForNextDial()
        : 'legacy'
  const offeredAes = framing === 'v2' && !options.requireV2 && aes256GcmHosts.has(hostPublicKeyB64)
  const handshake = createPairedE2EEClientHandshake({
    primitives: NODE_PAIRED_E2EE_PRIMITIVES,
    hostPublicKeyB64,
    framing,
    transport: 'direct',
    ...(offeredAes ? { ciphers: ['aes-256-gcm', 'xsalsa20-poly1305'] } : {}),
    legacyGate: options.latchedHostCheck
      ? { mayUseLegacy: options.latchedHostCheck.isCurrent }
      : policy,
    v2TokenCapabilities: true,
    parseJson: parseRemoteRuntimeJsonText,
    serializeJson: serializeRemoteRuntimePayload
  })
  let readyAccepted = false
  let v2AuthRefused = false
  const forgetAesOnHelloRefusal = (code: number): boolean => {
    if (readyAccepted || !offeredAes || code !== UNSUPPORTED_HELLO_CLOSE_CODE) {
      return false
    }
    aes256GcmHosts.delete(hostPublicKeyB64)
    return true
  }
  return {
    ...handshake,
    legacyStatusScopeIsCurrent: options.latchedHostCheck?.isCurrent,
    shouldRedialWithBaseV2: (code, reason) =>
      !readyAccepted &&
      ((framing === 'legacy' && isE2EEV2RequiredHelloClose(code, reason)) ||
        forgetAesOnHelloRefusal(code)),
    acceptReadyText: (frame) => {
      const verdict = handshake.acceptReadyText(frame)
      readyAccepted ||= verdict === 'accepted'
      return verdict
    },
    classifyAuthReply: (plaintext) => {
      const reply = handshake.classifyAuthReply(plaintext)
      if (handshake.framing === 'v2' && reply.kind === 'authenticated') {
        // Why here: only an authenticated reply proves the pinned host speaks v2.
        policy.noteV2Authenticated()
      }
      if (handshake.framing === 'legacy' && isV2RequiredRefusal(reply)) {
        // Sealed to the pinned key: the host itself says this device already spoke v2 with it.
        store.latch(hostPublicKeyB64)
      }
      // Hosts that predate capabilities on v2 token auth answer bad_auth.
      v2AuthRefused ||= reply.kind === 'rejected' && reply.errorCode === 'bad_auth'
      return reply
    },
    v2Refusal: (error) => {
      const helloRefused =
        !readyAccepted &&
        error instanceof RemoteRuntimeClientError &&
        error.closeCode === UNSUPPORTED_HELLO_CLOSE_CODE
      if (handshake.framing !== 'v2' || (!helloRefused && !v2AuthRefused)) {
        return null
      }
      if (helloRefused && forgetAesOnHelloRefusal(error.closeCode ?? 0)) {
        return 'base-v2'
      }
      // Why: an on-path party can fake a refusal, so a latched host is never redialed with legacy here.
      if (policy.helloRefusalIsAuthFailure()) {
        return 'latched-host'
      }
      policy.noteV2HelloRefused()
      return policy.framingForNextDial() === 'legacy' ? 'older-host' : null
    }
  }
}

type FramingDial<TResult> = {
  attempt: (handshake: RemoteRuntimeClientHandshake) => Promise<TResult>
  readStatus: (
    handshake: RemoteRuntimeClientHandshake
  ) => Promise<RuntimeRpcResponse<RuntimeStatus>>
  signal?: AbortSignal
}

/**
 * Run a dial that sends nothing but the handshake before auth. An unproven host that refuses v2
 * gets one legacy redial. A latched host that refuses v2 is asked, over legacy framing keyed to its
 * pinned key (only the real host can answer), whether it predates v2 token auth; only that answer
 * releases the latch, so a refusal faked on the path cannot force legacy.
 */
export async function withRemoteRuntimeFramingFallback<TResult>(
  hostPublicKeyB64: string,
  dial: FramingDial<TResult>
): Promise<TResult> {
  const first = createRemoteRuntimeClientHandshake(hostPublicKeyB64, { probeV2: true })
  try {
    return await dial.attempt(first)
  } catch (error) {
    const refusal = dial.signal?.aborted ? null : first.v2Refusal(error)
    if (!refusal) {
      throw error
    }
    if (refusal === 'base-v2') {
      return dial.attempt(createRemoteRuntimeClientHandshake(hostPublicKeyB64, { requireV2: true }))
    }
    if (refusal === 'latched-host' && !(await latchedHostPredatesV2Token(hostPublicKeyB64, dial))) {
      throw latchedHostRefusalError(error)
    }
  }
  const legacy = createRemoteRuntimeClientHandshake(hostPublicKeyB64, { probeV2: true })
  try {
    return await dial.attempt(legacy)
  } catch (error) {
    // The host refused this device over legacy because it spoke v2 before: the v2 refusal was faked.
    if (
      legacy.framing === 'legacy' &&
      remoteRuntimeE2EEV2HostLatchStore().isLatched(hostPublicKeyB64)
    ) {
      throw latchedHostRefusalError(error)
    }
    throw error
  }
}

/**
 * A host whose own status (sealed to its pinned key) lists v2 token auth has advertised v2: latch
 * it, so a refused v2 hello later is never answered with a legacy redial.
 */
export function noteRemoteRuntimeHostStatus(
  hostPublicKeyB64: string,
  status: RuntimeRpcResponse<unknown>
): void {
  const result: unknown = status.ok ? status.result : null
  const capabilities =
    typeof result === 'object' && result !== null && 'capabilities' in result
      ? result.capabilities
      : null
  if (!Array.isArray(capabilities)) {
    return
  }
  if (capabilities.includes(E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY)) {
    remoteRuntimeE2EEV2HostLatchStore().latch(hostPublicKeyB64)
    if (capabilities.includes(E2EE_V2_AES256GCM_RUNTIME_CAPABILITY)) {
      aes256GcmHosts.add(hostPublicKeyB64)
      return
    }
  }
  aes256GcmHosts.delete(hostPublicKeyB64)
}

function isV2RequiredRefusal(reply: PairedE2EEAuthReply): boolean {
  return reply.kind === 'rejected' && reply.errorCode === 'e2ee_v2_required'
}

async function latchedHostPredatesV2Token(
  hostPublicKeyB64: string,
  dial: FramingDial<unknown>
): Promise<boolean> {
  const store = remoteRuntimeE2EEV2HostLatchStore()
  const check = store.beginLegacyStatusCheck(hostPublicKeyB64)
  if (!check) {
    return false
  }
  const isCurrent = (): boolean =>
    store === remoteRuntimeE2EEV2HostLatchStore() && check.isCurrent()
  let status: RuntimeRpcResponse<RuntimeStatus>
  try {
    // Why status.get only: the check sends nothing worth replaying over legacy framing.
    status = await dial.readStatus(
      createRemoteRuntimeClientHandshake(hostPublicKeyB64, { latchedHostCheck: { isCurrent } })
    )
  } catch (error) {
    // A sealed refusal of this device's credential proves the pinned host answered: it was revoked.
    if (isCurrent() && isCredentialRefusal(error)) {
      throw error
    }
    return false
  }
  const capabilities = status.ok ? (status.result.capabilities ?? []) : null
  if (
    !capabilities ||
    capabilities.includes(E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY) ||
    dial.signal?.aborted ||
    !isCurrent() ||
    !check.release()
  ) {
    return false
  }
  framingPolicyFor(hostPublicKeyB64, store).noteV2HelloRefused()
  return true
}

function latchedHostRefusalError(error: unknown): Error {
  const message =
    'This remote Quirky runtime used newer encryption (E2EE v2) before and now refuses it. ' +
    'Update Quirky on that host. If it is already up to date, something between this computer ' +
    'and the host is interfering with the connection.'
  return error instanceof RemoteRuntimeClientError
    ? new RemoteRuntimeClientError(error.code, message, {
        data: error.data,
        pairingStage: error.pairingStage,
        closeCode: error.closeCode
      })
    : new Error(message)
}

function isCredentialRefusal(error: unknown): boolean {
  return (
    error instanceof RemoteRuntimeClientError &&
    error.code === 'unauthorized' &&
    error.pairingStage === 'access-grant'
  )
}
