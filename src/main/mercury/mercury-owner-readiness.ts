// What makes a Mercury owner ready: its startup record names a private loopback endpoint, its
// control socket identifies it as this profile's owner and accepts the host key, and the native
// socket that ticket opens reports the enforced execution policy.

import { createInterface } from 'node:readline'
import type { PipedChildProcess } from '@quirky/process-host/process-spec'
import WebSocket from 'ws'
import {
  MERCURY_EXECUTION_POLICY_CONTRACT,
  MERCURY_EXECUTION_POLICY_VERSION
} from '../../shared/mercury-runtime'
import {
  isRecord,
  mercuryControlCallAt,
  resolveMercuryControlEndpoint,
  type MercuryControlEndpoint
} from './mercury-owner-control'
import {
  negotiateMercuryRuntime,
  type MercuryRuntimeFeatures
} from './mercury-runtime-capabilities'

const READINESS_SOCKET_TIMEOUT_MS = 10_000
const WIRE_PROTOCOL = 'hermes-gateway-v1'
const TICKET_PREFIX = 'hermes-gateway-ticket.'

export type MercuryOwnerStartFailure =
  | 'exited'
  | 'timeout'
  | 'startup-record'
  | 'endpoint'
  | 'identity'
  | 'policy'

export class MercuryOwnerStartError extends Error {
  constructor(
    readonly failure: MercuryOwnerStartFailure,
    message: string
  ) {
    super(message)
  }
}

export type MercuryOwnerIdentity = {
  profileId: string
  instanceId: string
  authorityEpoch: number
  httpUrl: string
  websocketUrl: string
  /** What this owner offers that Quirky may rely on, read from its `runtime.describe`. */
  runtime: MercuryRuntimeFeatures
}

type ClaimedIdentity = Omit<MercuryOwnerIdentity, 'runtime'>

export type MercurySessionTicket = {
  ticket: string
  instanceId: string
  authorityEpoch: number
  /** Epoch milliseconds after which the owner refuses the ticket; it is also single use. */
  expiresAt: number
}

/** Pins the launched owner's control socket and proves, without the key, that it is this child
 *  serving this profile; only then is the host key sent, and only to that pinned socket. */
export async function proveReady(
  child: PipedChildProcess,
  dataDir: string,
  hostKey: string
): Promise<{ identity: MercuryOwnerIdentity; control: MercuryControlEndpoint }> {
  const startup = await readStartupRecord(child)
  const listener = loopbackEndpoint(startup)
  const lookup = await resolveMercuryControlEndpoint(dataDir)
  if (lookup.kind !== 'endpoint') {
    throw new MercuryOwnerStartError(
      'identity',
      lookup.kind === 'untrusted'
        ? `Mercury's control socket is not private to this user (${lookup.reason}).`
        : 'Mercury published no control socket.'
    )
  }
  const control = lookup.endpoint
  const identify = await mercuryControlCallAt(control, 'identify', {}).catch(() => null)
  const instanceId = identify?.instance_id
  const authorityEpoch = identify?.authority_epoch
  if (
    !identify ||
    identify.runtime_protocol !== 1 ||
    identify.hermes_home !== dataDir ||
    identify.api_origin !== listener.httpUrl ||
    identify.pid !== child.pid ||
    identify.state !== 'ready' ||
    typeof instanceId !== 'string' ||
    instanceId.length === 0 ||
    typeof authorityEpoch !== 'number' ||
    !Number.isSafeInteger(authorityEpoch)
  ) {
    throw new MercuryOwnerStartError(
      'identity',
      'Mercury did not identify as the owner of this profile.'
    )
  }
  const identity: ClaimedIdentity = {
    profileId: dataDir,
    instanceId,
    authorityEpoch,
    ...listener
  }
  const reply = await mercuryControlCallAt(
    control,
    'session-ticket',
    { profile_id: dataDir, instance_id: instanceId, purpose: 'interactive' },
    hostKey
  ).catch((error: unknown) => {
    throw new MercuryOwnerStartError(
      'identity',
      `Mercury did not accept its host key: ${describe(error)}`
    )
  })
  const ticket = reply ? ticketFrom(reply, identity) : null
  if (!ticket) {
    throw new MercuryOwnerStartError('identity', 'Mercury issued no ticket for its own profile.')
  }
  const runtime = await proveEnforcedPolicy(identity, ticket.ticket)
  return { identity: { ...identity, runtime }, control }
}

function readStartupRecord(child: PipedChildProcess): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: child.stdout })
    lines.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed.startsWith('{')) {
        return
      }
      lines.close()
      // later output is not read, but it must not fill the pipe and stall the owner
      child.stdout.resume()
      let record: unknown
      try {
        record = JSON.parse(trimmed)
      } catch {
        reject(
          new MercuryOwnerStartError(
            'startup-record',
            'Mercury printed a malformed startup record.'
          )
        )
        return
      }
      if (!isRecord(record)) {
        reject(new MercuryOwnerStartError('startup-record', 'Mercury printed no startup record.'))
        return
      }
      resolve(record)
    })
  })
}

/** Only `http://127.0.0.1:<port>` and its `/api/ws` socket on that same port are accepted. */
export function loopbackEndpoint(
  startup: Record<string, unknown>
): Pick<MercuryOwnerIdentity, 'httpUrl' | 'websocketUrl'> {
  const fail = (): never => {
    throw new MercuryOwnerStartError(
      'endpoint',
      'Mercury did not listen on a private loopback port.'
    )
  }
  if (startup.implementation !== 'hermes-rust' || startup.protocol !== WIRE_PROTOCOL) {
    fail()
  }
  const http = parseUrl(startup.http_url)
  const ws = parseUrl(startup.websocket_url)
  if (
    !http ||
    !ws ||
    http.protocol !== 'http:' ||
    ws.protocol !== 'ws:' ||
    http.hostname !== '127.0.0.1' ||
    ws.hostname !== '127.0.0.1' ||
    !/^[1-9][0-9]{0,4}$/.test(http.port) ||
    ws.port !== http.port ||
    http.pathname !== '/' ||
    ws.pathname !== '/api/ws' ||
    http.search !== '' ||
    ws.search !== '' ||
    http.username !== '' ||
    ws.username !== ''
  ) {
    return fail()
  }
  return { httpUrl: http.origin, websocketUrl: `ws://127.0.0.1:${ws.port}/api/ws` }
}

/** Redeems the ticket once, checks the owner enforces execution-policy-v1 in required mode and
 *  returns what else it offers. */
async function proveEnforcedPolicy(
  identity: ClaimedIdentity,
  ticket: string
): Promise<MercuryRuntimeFeatures> {
  const socket = new WebSocket(`${identity.websocketUrl}?native_dial=1`, [
    WIRE_PROTOCOL,
    `${TICKET_PREFIX}${ticket}`
  ])
  try {
    const description = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(new MercuryOwnerStartError('policy', 'Mercury did not describe itself in time.')),
        READINESS_SOCKET_TIMEOUT_MS
      )
      const fail = (message: string): void => {
        clearTimeout(timer)
        reject(new MercuryOwnerStartError('policy', message))
      }
      socket.on('error', () => fail('Mercury refused the private connection.'))
      socket.on('close', () => fail('Mercury closed the private connection.'))
      socket.on('message', (data) => {
        const frame: unknown = parseJson(String(data))
        if (!isRecord(frame)) {
          return
        }
        const params = frame.params
        if (frame.method === 'event' && isRecord(params) && params.type === 'gateway.ready') {
          const ready = isRecord(params.payload) ? params.payload : params
          if (
            ready.instance_id !== identity.instanceId ||
            ready.authority_epoch !== identity.authorityEpoch ||
            ready.profile_id !== identity.profileId
          ) {
            fail('Mercury announced a different owner on its private connection.')
            return
          }
          socket.send(
            JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'runtime.describe', params: {} })
          )
          return
        }
        if (frame.id === 1) {
          clearTimeout(timer)
          if (isRecord(frame.result)) {
            resolve(frame.result)
          } else {
            fail('Mercury refused runtime.describe.')
          }
        }
      })
    })
    const authorization = description.authorization
    const versions = isRecord(authorization) ? authorization.supported_versions : null
    const runtime = negotiateMercuryRuntime(description)
    if (
      description.instance_id !== identity.instanceId ||
      description.profile_id !== identity.profileId ||
      description.authority_epoch !== identity.authorityEpoch ||
      !runtime.capabilities.includes(MERCURY_EXECUTION_POLICY_CONTRACT) ||
      !isRecord(authorization) ||
      authorization.contract !== MERCURY_EXECUTION_POLICY_CONTRACT ||
      authorization.required !== true ||
      !Array.isArray(versions) ||
      !versions.includes(MERCURY_EXECUTION_POLICY_VERSION)
    ) {
      throw new MercuryOwnerStartError(
        'policy',
        'Mercury does not enforce the required execution policy for this profile.'
      )
    }
    return runtime
  } finally {
    socket.removeAllListeners()
    socket.on('error', () => {})
    socket.terminate()
  }
}

export function ticketFrom(
  reply: Record<string, unknown>,
  identity: Pick<MercuryOwnerIdentity, 'profileId' | 'instanceId' | 'authorityEpoch'>
): MercurySessionTicket | null {
  const { ticket } = reply
  const ttl = typeof reply.expires_in_seconds === 'number' ? reply.expires_in_seconds : 0
  if (
    typeof ticket !== 'string' ||
    ticket.length === 0 ||
    ticket.length > 256 ||
    reply.profile_id !== identity.profileId ||
    reply.instance_id !== identity.instanceId ||
    reply.runtime_protocol !== 1 ||
    (reply.authority_epoch !== undefined && reply.authority_epoch !== identity.authorityEpoch) ||
    ttl <= 0
  ) {
    return null
  }
  return {
    ticket,
    instanceId: identity.instanceId,
    authorityEpoch: identity.authorityEpoch,
    expiresAt: Date.now() + ttl * 1000
  }
}

function parseUrl(value: unknown): URL | null {
  if (typeof value !== 'string') {
    return null
  }
  try {
    return new URL(value)
  } catch {
    return null
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
