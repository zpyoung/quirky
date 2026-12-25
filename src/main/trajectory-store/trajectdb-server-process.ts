import { join } from 'node:path'
import { runProcess } from '@quirky/process-host'
import { spawnManagedProviderProcess } from '../provider-process/managed-provider-process'
import { isMissingProviderExecutable } from '../provider-process/provider-executable-missing'
import { TrajectoryStoreError } from './trajectdb-client'
import { apiKeyFile } from './trajectory-store-settings'

const QUERY_MEMORY_MB = 512
const VERSION_TIMEOUT_MS = 10_000

export type TrajectdbServer = {
  readonly exited: boolean
  onExit(listener: () => void): void
  stop(): Promise<void>
}

/** Asked before a launch, so another version never opens the data folder. */
export async function readProgramVersion(program: string): Promise<string | null> {
  try {
    const result = await runProcess({
      program,
      args: ['--version'],
      env: {},
      timeoutMs: VERSION_TIMEOUT_MS,
      maxOutputBytes: 4096
    })
    return /^trajectdb (\d{1,5}\.\d{1,5}\.\d{1,5}\S{0,32})\s*$/.exec(result.stdout)?.[1] ?? null
  } catch (error) {
    throw isMissingProviderExecutable(error, program)
      ? new TrajectoryStoreError('executable_missing', 'The TrajectDB program is not there.')
      : new TrajectoryStoreError('start_failed', 'The TrajectDB program did not run.')
  }
}

/** Runs under the provider supervisor, which stops the server when Quirky exits, even by a kill. */
export function startTrajectdbServer(launch: {
  program: string
  port: number
  dataFolder: string
}): TrajectdbServer {
  const flags = {
    data: join(launch.dataFolder, 'db'),
    bind: `127.0.0.1:${launch.port}`,
    'api-keys-file': apiKeyFile(launch.dataFolder),
    'clickhouse-tcp-port': '0',
    'max-query-memory-mb': String(QUERY_MEMORY_MB),
    'http-max-connections': '32',
    workers: '2',
    // The only client is the one that stops it, and quitting waits for this.
    'drain-secs': '0'
  }
  const args = ['serve', ...Object.entries(flags).map(([name, value]) => `--${name}=${value}`)]
  const managed = spawnManagedProviderProcess(
    { command: launch.program, args, cwd: launch.dataFolder, env: {} },
    // No inherited environment: it can hold provider keys, and TRAJECTDB_* would change the server.
    { site: 'trajectdb', inheritedEnv: {}, lifetime: 'session' }
  )
  managed.child.stdin.on('error', () => {})
  managed.child.stdout.on('error', () => {}).resume()
  let exited = false
  managed.onExit(() => {
    exited = true
  })
  return {
    get exited() {
      return exited
    },
    onExit: (listener) => managed.onExit(() => listener()),
    async stop() {
      const result = await managed.close()
      if (result.root !== 'exited') {
        await managed.terminateTree()
      }
    }
  }
}
