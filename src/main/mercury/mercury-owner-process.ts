// One Mercury owner process for one profile store, started in required execution-policy mode. It is
// ready only once its loopback endpoint, its authenticated identity and its enforced policy contract
// are all proven; liveness alone never counts.

import { randomBytes } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PipedChildProcess, PipedProcessSpec } from '@quirky/process-host/process-spec'
import { spawnProcess } from '@quirky/process-host'
import {
  mercuryControlCall,
  mercuryControlCallAt,
  MercuryControlError,
  type MercuryControlEndpoint
} from './mercury-owner-control'
import {
  MercuryOwnerStartError,
  proveReady,
  ticketFrom,
  type MercuryOwnerIdentity,
  type MercurySessionTicket
} from './mercury-owner-readiness'

export {
  loopbackEndpoint,
  MercuryOwnerStartError,
  type MercuryOwnerIdentity,
  type MercuryOwnerStartFailure,
  type MercurySessionTicket
} from './mercury-owner-readiness'

const STDERR_TAIL_BYTES = 8 * 1024
const PARENT_GRACE_SECONDS = 15
const TERMINATE_GRACE_MS = 10_000
const DRAIN_SETTLE_MARGIN_MS = 8_000
const SYSTEM_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'
/** Where the owner binds its control socket when `<data>/gateway.sock` is too long to bind. */
const FALLBACK_SOCKET = join('hermes-gw-XXXXXX', 'control.sock')
const FALLBACK_SOCKET_MAX_BYTES = 100
export const OWNER_TEMP_PREFIX = 'quirky-mercury-'
const OWNER_TEMP_SAMPLE = `${OWNER_TEMP_PREFIX}XXXXXX`

/** The provider an owner calls: Quirky's loopback relay route, never a provider endpoint. */
export type MercuryOwnerProvider = {
  /** Ends in `/v1/messages`, which the gateway reads as Anthropic's Messages protocol. */
  baseUrl: string
  /** Scoped to this launch's route; the relay alone turns it into the profile's real key. */
  token: string
  model: string
}

/** Where an owner with no route of its own sends model calls: a loopback port nothing serves,
 *  so an unconfigured owner fails its call locally instead of reaching any provider default. */
export const MERCURY_UNROUTED_PROVIDER_URL = 'http://127.0.0.1:1/v1/messages'

export type MercuryOwnerLaunch = {
  binary: string
  dataDir: string
  homeDir: string
  tmpDir: string
  startupTimeoutMs: number
  provider?: MercuryOwnerProvider
  signal?: AbortSignal
  spawn?: (spec: PipedProcessSpec) => PipedChildProcess
}

export type MercuryOwnerExit = { code: number | null; signal: NodeJS.Signals | null }

/** The environment an owner runs with: its own homes, system tools only, and no credential. Its
 *  only provider is the relay route it was given, or a dead loopback port without one. */
export function mercuryOwnerEnvironment(
  launch: Pick<MercuryOwnerLaunch, 'dataDir' | 'homeDir' | 'tmpDir' | 'provider'>
): NodeJS.ProcessEnv {
  const provider = launch.provider
  return {
    HOME: launch.homeDir,
    HERMES_HOME: `${launch.homeDir}/hermes`,
    HERMES_RUST_DATA_DIR: launch.dataDir,
    HERMES_GATEWAY_EXECUTION_POLICY: 'required',
    TMPDIR: `${launch.tmpDir}/`,
    PATH: SYSTEM_PATH,
    LANG: 'en_US.UTF-8',
    NO_PROXY: '127.0.0.1,localhost',
    HERMES_RUST_BASE_URL: provider?.baseUrl ?? MERCURY_UNROUTED_PROVIDER_URL,
    ...(provider
      ? {
          HERMES_RUST_API_KEY: provider.token,
          HERMES_RUST_MODEL: provider.model,
          // an owner that meters calls sends each one only here, attributed; an older one ignores it
          QUIRKY_SPEND_RELAY: provider.baseUrl
        }
      : {})
  }
}

/** The profile's own temp folder while the owner's fallback control socket fits under it. A deeper
 *  profile gets a fresh private folder under a short root instead, removed once its owner exits. */
async function ownerTempDir(
  tmpDir: string
): Promise<{ dir: string; release: () => Promise<void> }> {
  const fits = (dir: string): boolean =>
    Buffer.byteLength(join(dir, FALLBACK_SOCKET)) < FALLBACK_SOCKET_MAX_BYTES
  if (fits(tmpDir)) {
    return { dir: tmpDir, release: async () => {} }
  }
  const root = [tmpdir(), '/private/tmp'].find((dir) => fits(join(dir, OWNER_TEMP_SAMPLE)))
  const dir = await mkdtemp(join(root ?? '/private/tmp', OWNER_TEMP_PREFIX))
  return { dir, release: () => rm(dir, { recursive: true, force: true }) }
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
    '--host-key-stdin',
    // the owner drains and exits by itself when this pipe closes, so a crashed Quirky orphans nothing
    '--parent-lifetime-stdin',
    '--parent-grace-seconds',
    String(PARENT_GRACE_SECONDS)
  ]
}

export class MercuryOwnerProcess {
  readonly exited: Promise<MercuryOwnerExit>
  private exit: MercuryOwnerExit | null = null

  private constructor(
    private readonly child: PipedChildProcess,
    private readonly hostKey: string,
    private readonly control: MercuryControlEndpoint,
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
    const temp = await ownerTempDir(launch.tmpDir)
    let child: PipedChildProcess
    try {
      child = spawn({
        program: launch.binary,
        args: mercuryOwnerArguments(dataDir),
        cwd: launch.homeDir,
        env: mercuryOwnerEnvironment({ ...launch, dataDir, tmpDir: temp.dir }),
        stdio: 'pipe'
      })
    } catch (error) {
      await temp.release()
      throw error
    }
    const exited = new Promise<MercuryOwnerExit>((resolve) => {
      child.once('exit', (code, signal) => resolve({ code, signal }))
      child.once('error', () => resolve({ code: null, signal: null }))
    }).then(async (exit) => {
      await temp.release().catch((error: unknown) => {
        console.warn('[mercury] owner temp folder not removed:', describe(error))
      })
      return exit
    })
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_TAIL_BYTES)
    })
    child.stdin.on('error', () => {})
    // stdin stays open: with --parent-lifetime-stdin its close drains the owner
    child.stdin.write(`${hostKey}\n`)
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
      const { identity, control } = await Promise.race([proving, timeout, died, aborted])
      clearTimeout(timer)
      return new MercuryOwnerProcess(child, hostKey, control, identity, exited)
    } catch (error) {
      clearTimeout(timer)
      await terminate(child, exited)
      throw error
    }
  }

  /** A one-use native ticket carrying the private profile client authority, for main only. */
  async mintSessionTicket(): Promise<MercurySessionTicket> {
    const { profileId, instanceId } = this.identity
    const reply = await this.keyedCall('session-ticket', {
      profile_id: profileId,
      instance_id: instanceId,
      purpose: 'interactive'
    })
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
      const reply = await this.keyedCall('rust.drain', {
        profile_id: profileId,
        instance_id: instanceId,
        grace_ms: graceMs
      })
      remaining = typeof reply?.remaining_ms === 'number' ? reply.remaining_ms : graceMs
    } catch (error) {
      console.warn('[mercury] drain request refused; closing the owner stdin:', describe(error))
      remaining = PARENT_GRACE_SECONDS * 1000
    }
    // a settled owner still waits for its launcher's stdin to close before it exits; closing it
    // also drains an owner that refused the request, and keeps an accepted drain's deadline
    this.child.stdin.end()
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

  /** Sends the host key only to the socket pinned at launch, and only after that socket, asked
   *  without the key, still answers as this child's owner instance. */
  private async keyedCall(
    verb: string,
    params: Record<string, unknown>
  ): Promise<Record<string, unknown> | null> {
    const identify = await mercuryControlCallAt(this.control, 'identify', {})
    if (identify === null) {
      return null
    }
    if (identify.instance_id !== this.identity.instanceId || identify.pid !== this.child.pid) {
      throw new MercuryControlError(verb, 'control endpoint answers as another owner')
    }
    return mercuryControlCallAt(this.control, verb, params, this.hostKey)
  }
}

/** Whether a process may already own `dataDir`. Only a definite absence (no socket, or one nobody
 *  listens on) counts as free; a reply, refusal or timeout is a live or unknown owner, which
 *  Quirky leaves alone. */
export async function probeProfileOwner(dataDir: string): Promise<'none' | 'in-use'> {
  try {
    return (await mercuryControlCall(dataDir, 'identify', {})) === null ? 'none' : 'in-use'
  } catch {
    return 'in-use'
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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref?.())
}
