// One Mercury owner process for one profile store, started in required execution-policy mode. It is
// ready only once its loopback endpoint, its authenticated identity and its enforced policy contract
// are all proven; liveness alone never counts.

import { randomBytes } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import type { PipedChildProcess, PipedProcessSpec } from '@quirky/process-host/process-spec'
import { spawnProcess } from '@quirky/process-host'
import WebSocket from 'ws'
import {
  MERCURY_EXECUTION_POLICY_CONTRACT,
  MERCURY_EXECUTION_POLICY_VERSION
} from '../../shared/mercury-runtime'
import { isRecord, mercuryControlCall, MercuryControlError } from './mercury-owner-control'

const STDERR_TAIL_BYTES = 8 * 1024
const TERMINATE_GRACE_MS = 10_000
const DRAIN_SETTLE_MARGIN_MS = 8_000
const READINESS_SOCKET_TIMEOUT_MS = 10_000
const WIRE_PROTOCOL = 'hermes-gateway-v1'
const TICKET_PREFIX = 'hermes-gateway-ticket.'
const SYSTEM_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'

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
}

export type MercurySessionTicket = {
  ticket: string
  instanceId: string
  authorityEpoch: number
  /** Epoch milliseconds after which the owner refuses the ticket; it is also single use. */
  expiresAt: number
}

export type MercuryOwnerLaunch = {
  binary: string
  dataDir: string
  homeDir: string
  tmpDir: string
  startupTimeoutMs: number
  signal?: AbortSignal
  spawn?: (spec: PipedProcessSpec) => PipedChildProcess
}

export type MercuryOwnerExit = { code: number | null; signal: NodeJS.Signals | null }

/** The environment an owner runs with: its own homes, system tools only, and no credential. */
export function mercuryOwnerEnvironment(
  launch: Pick<MercuryOwnerLaunch, 'dataDir' | 'homeDir' | 'tmpDir'>
): NodeJS.ProcessEnv {
  return {
    HOME: launch.homeDir,
    HERMES_HOME: `${launch.homeDir}/hermes`,
    HERMES_RUST_DATA_DIR: launch.dataDir,
    HERMES_GATEWAY_EXECUTION_POLICY: 'required',
    TMPDIR: `${launch.tmpDir}/`,
    PATH: SYSTEM_PATH,
    LANG: 'en_US.UTF-8',
    NO_PROXY: '127.0.0.1,localhost'
  }
}

export function mercuryOwnerArguments(dataDir: string): string[] {
  return [
    'gateway',
    'run',
    '--host',
    '127.0.0.1',
    '--port',
    '0',
    '--data-dir',
    dataDir,
    '--require-execution-policy',
    '--host-key-stdin'
  ]
}

export class MercuryOwnerProcess {
  readonly exited: Promise<MercuryOwnerExit>
  private exit: MercuryOwnerExit | null = null

  private constructor(
    private readonly child: PipedChildProcess,
    private readonly hostKey: string,
    private readonly dataDir: string,
    readonly identity: MercuryOwnerIdentity,
    exited: Promise<MercuryOwnerExit>
  ) {
    this.exited = exited.then((exit) => (this.exit = exit))
  }

  get pid(): number | undefined {
    return this.child.pid
  }

  get running(): boolean {
    return this.exit === null
  }

  /** Spawns the owner, hands it a fresh host key on stdin and proves it ready; kills it otherwise. */
  static async start(launch: MercuryOwnerLaunch): Promise<MercuryOwnerProcess> {
    const hostKey = randomBytes(32).toString('base64url')
    const dataDir = await realpath(launch.dataDir)
    const spawn = launch.spawn ?? ((spec: PipedProcessSpec) => spawnProcess(spec))
    const child = spawn({
      program: launch.binary,
      args: mercuryOwnerArguments(dataDir),
      cwd: launch.homeDir,
      env: mercuryOwnerEnvironment({ ...launch, dataDir }),
      stdio: 'pipe'
    })
    const exited = new Promise<MercuryOwnerExit>((resolve) => {
      child.once('exit', (code, signal) => resolve({ code, signal }))
      child.once('error', () => resolve({ code: null, signal: null }))
    })
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_TAIL_BYTES)
    })
    child.stdin.on('error', () => {})
    child.stdin.end(`${hostKey}\n`)
    const tail = (): string => redact(stderr, hostKey).trim().split('\n').slice(-3).join(' ')
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new MercuryOwnerStartError(
              'timeout',
              `Mercury was not ready within ${launch.startupTimeoutMs} ms.`
            )
          ),
        launch.startupTimeoutMs
      )
    })
    const aborted = new Promise<never>((_, reject) => {
      launch.signal?.addEventListener('abort', () => reject(launch.signal?.reason), { once: true })
    })
    const died = exited.then((exit) => {
      throw new MercuryOwnerStartError(
        'exited',
        `Mercury exited before it was ready (${exit.signal ?? `code ${exit.code}`}). ${tail()}`.trim()
      )
    })
    const proving = proveReady(child, dataDir, hostKey)
    // the losers of the race below settle later; they must not surface as unhandled
    for (const loser of [proving, timeout, aborted, died]) {
      loser.catch(() => {})
    }
    try {
      const identity = await Promise.race([proving, timeout, died, aborted])
      clearTimeout(timer)
      return new MercuryOwnerProcess(child, hostKey, dataDir, identity, exited)
    } catch (error) {
      clearTimeout(timer)
      await terminate(child, exited)
      throw error
    }
  }

  /** A one-use native ticket carrying the private profile client authority, for main only. */
  async mintSessionTicket(): Promise<MercurySessionTicket> {
    const { profileId, instanceId, authorityEpoch } = this.identity
    const reply = await mercuryControlCall(
      this.dataDir,
      'session-ticket',
      { profile_id: profileId, instance_id: instanceId, purpose: 'interactive' },
      this.hostKey
    )
    const ticket = reply ? ticketFrom(reply, this.identity) : null
    if (!ticket) {
      throw new MercuryControlError('session-ticket', 'the owner returned no ticket for itself')
    }
    return ticket
  }

  /** Fences new work, lets admitted turns settle for `graceMs`, then waits for the owner to exit.
   *  Persisted admissions stay in the store for the next owner to reconcile. */
  async drain(graceMs: number): Promise<'drained' | 'terminated'> {
    if (!this.running) {
      return 'drained'
    }
    const { profileId, instanceId } = this.identity
    let remaining = graceMs
    try {
      const reply = await mercuryControlCall(
        this.dataDir,
        'rust.drain',
        { profile_id: profileId, instance_id: instanceId, grace_ms: graceMs },
        this.hostKey
      )
      remaining = typeof reply?.remaining_ms === 'number' ? reply.remaining_ms : graceMs
    } catch (error) {
      console.warn('[mercury] drain request refused; stopping the owner:', describe(error))
      await terminate(this.child, this.exited)
      return 'terminated'
    }
    const settled = await Promise.race([
      this.exited.then(() => true),
      delay(remaining + DRAIN_SETTLE_MARGIN_MS).then(() => false)
    ])
    if (settled) {
      return 'drained'
    }
    await terminate(this.child, this.exited)
    return 'terminated'
  }

  async terminate(): Promise<void> {
    await terminate(this.child, this.exited)
  }
}

/** Settles an owner of `dataDir` this Quirky did not start, such as one left by a crash, so a new
 *  owner can take the profile lock. Its key died with the run that started it, and required mode
 *  refuses keyless lifecycle verbs, so it is signalled instead: SIGTERM saves interrupted turns as
 *  unknown for reconciliation. Answers whether one ran. */
export async function drainStrayOwner(dataDir: string, graceMs: number): Promise<boolean> {
  const identify = await mercuryControlCall(dataDir, 'identify', {}).catch(() => null)
  const instanceId = identify?.instance_id
  const pid = identify?.pid
  if (
    typeof instanceId !== 'string' ||
    identify?.hermes_home !== (await realpath(dataDir)) ||
    typeof pid !== 'number' ||
    !Number.isSafeInteger(pid) ||
    pid <= 1
  ) {
    return false
  }
  const params = { profile_id: identify.hermes_home, instance_id: instanceId }
  // owners that predate keyed lifecycle verbs still settle admitted work this way
  const drained = await mercuryControlCall(dataDir, 'rust.drain', { ...params, grace_ms: graceMs })
    .then(() => true)
    .catch(() => false)
  const gone = async (until: number): Promise<boolean> => {
    while (Date.now() < until) {
      const current = await mercuryControlCall(dataDir, 'identify', {}).catch(() => null)
      if (current?.instance_id !== instanceId) {
        return true
      }
      await delay(100)
    }
    return false
  }
  if (drained && (await gone(Date.now() + graceMs + DRAIN_SETTLE_MARGIN_MS))) {
    return true
  }
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    try {
      process.kill(pid, signal)
    } catch {
      return true
    }
    if (await gone(Date.now() + TERMINATE_GRACE_MS)) {
      return true
    }
  }
  return true
}

async function proveReady(
  child: PipedChildProcess,
  dataDir: string,
  hostKey: string
): Promise<MercuryOwnerIdentity> {
  const startup = await readStartupRecord(child)
  const endpoint = loopbackEndpoint(startup)
  const identify = await mercuryControlCall(dataDir, 'identify', {})
  const instanceId = identify?.instance_id
  const authorityEpoch = identify?.authority_epoch
  if (
    !identify ||
    identify.runtime_protocol !== 1 ||
    identify.hermes_home !== dataDir ||
    identify.api_origin !== endpoint.httpUrl ||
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
  const identity: MercuryOwnerIdentity = {
    profileId: dataDir,
    instanceId,
    authorityEpoch,
    ...endpoint
  }
  const reply = await mercuryControlCall(
    dataDir,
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
  await proveEnforcedPolicy(identity, ticket.ticket)
  return identity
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

/** Redeems the ticket once and checks the owner enforces execution-policy-v1 in required mode. */
async function proveEnforcedPolicy(identity: MercuryOwnerIdentity, ticket: string): Promise<void> {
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
    if (
      description.instance_id !== identity.instanceId ||
      description.profile_id !== identity.profileId ||
      description.authority_epoch !== identity.authorityEpoch ||
      !Array.isArray(description.capabilities) ||
      !description.capabilities.includes(MERCURY_EXECUTION_POLICY_CONTRACT) ||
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
  } finally {
    socket.removeAllListeners()
    socket.on('error', () => {})
    socket.terminate()
  }
}

function ticketFrom(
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

async function terminate(
  child: PipedChildProcess,
  exited: Promise<MercuryOwnerExit>
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return
  }
  child.kill('SIGTERM')
  const stopped = await Promise.race([
    exited.then(() => true),
    delay(TERMINATE_GRACE_MS).then(() => false)
  ])
  if (!stopped) {
    child.kill('SIGKILL')
    await exited
  }
}

function redact(text: string, secret: string): string {
  return text.split(secret).join('[host key]')
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref?.())
}
