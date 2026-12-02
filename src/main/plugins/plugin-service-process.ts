import { spawnManagedProviderProcess } from '../provider-process/managed-provider-process'
import type { ProviderProcessExit } from '../provider-process/managed-provider-process'

const STDERR_TAIL_LINES = 20

export type PluginServiceProcessLaunch = {
  command: string
  args: string[]
  cwd: string
  env: Record<string, string>
}

export type PluginServiceProcess = {
  /** The supervisor's pid; the service itself leads its own group. */
  readonly supervisorPid: number | undefined
  /** Resolves with the service's process group once the supervisor reports it, or null if it exited first. */
  readonly groupReported: Promise<number | null>
  readonly exited: boolean
  stderrTail(): string[]
  onExit(listener: (exit: ProviderProcessExit) => void): void
  /** Runs the supervisor's stop ladder, then the tree teardown if the root is still live. */
  stop(): Promise<void>
}

function reportedGroup(message: unknown): number | null {
  const pgid =
    typeof message === 'object' && message !== null && 'pgid' in message ? message.pgid : null
  return typeof pgid === 'number' && Number.isSafeInteger(pgid) && pgid > 1 ? pgid : null
}

const MAX_PENDING_LINE_CHARS = 64 * 1024

function splitLines(emit: (line: string) => void): (chunk: string) => void {
  let pending = ''
  return (chunk) => {
    const lines = (pending + chunk).split('\n')
    pending = lines.pop() ?? ''
    for (const line of lines) {
      emit(line)
    }
    if (pending.length > MAX_PENDING_LINE_CHARS) {
      emit(`${pending.slice(0, MAX_PENDING_LINE_CHARS)} [truncated]`)
      pending = ''
    }
  }
}

/** Launches one service under the provider supervisor with only the given env, stdin held open. */
export function startPluginServiceProcess(
  launch: PluginServiceProcessLaunch,
  onLine: (stream: 'stdout' | 'stderr', line: string) => void
): PluginServiceProcess {
  const managed = spawnManagedProviderProcess(
    { command: launch.command, args: launch.args, cwd: launch.cwd, env: launch.env },
    {
      site: 'plugin-service',
      inheritedEnv: {},
      lifetime: 'session',
      onStderrLine: (line) => {
        onLine('stderr', line)
        return false
      }
    }
  )
  const { child } = managed
  let resolveGroup: (pgid: number | null) => void = () => {}
  const groupReported = new Promise<number | null>((resolve) => {
    resolveGroup = resolve
  })
  child.on('message', (message: unknown) => {
    const pgid = reportedGroup(message)
    if (pgid !== null) {
      resolveGroup(pgid)
    }
  })
  managed.onExit(() => resolveGroup(null))
  child.stdout.setEncoding('utf8').on(
    'data',
    splitLines((line) => onLine('stdout', line))
  )
  // spawn failures surface through the exit observer; an unhandled stream error must not crash main
  child.stdin.on('error', () => {})
  child.stdout.on('error', () => {})
  let exited = false
  managed.onExit(() => {
    exited = true
  })
  return {
    supervisorPid: child.pid,
    groupReported,
    get exited() {
      return exited
    },
    stderrTail: () =>
      managed
        .stderrTail()
        .split('\n')
        .filter((line) => line.length > 0)
        .slice(-STDERR_TAIL_LINES),
    onExit: (listener) => managed.onExit(listener),
    async stop() {
      const result = await managed.close()
      if (result.root !== 'exited') {
        await managed.terminateTree()
      }
    }
  }
}
