import type { PipedProcessSpawner } from '@quirky/process-host/process-spec'
import type { NdjsonRejectedRecord } from '../../shared/main-process-ndjson-framer'
import { spawnManagedProviderProcess } from '../provider-process/managed-provider-process'
import {
  createProviderRecordReader,
  type ProviderRecordReader
} from '../provider-process/provider-record-reader'
import type { ProviderProcessLaunch } from '../provider-process/provider-process-launch'
import type { CodexAppServerRelay } from './codex-app-server-connection-types'

export type CodexTransportRecords = {
  record: (value: unknown, line: string, replayed?: boolean) => void
  rejected: (record: NdjsonRejectedRecord) => void
  failed: (error: Error, closeTransport?: boolean) => void
  exited: () => void
}

/** A persistent, bidirectional app-server. Losing contact with it is not exit proof. */
export type CodexAppServerTransport = {
  readonly pid: number | undefined
  readonly exited: boolean
  readonly processTreeUnproven: boolean
  readonly executableMissing: boolean
  readonly writable: boolean
  readonly relay?: CodexAppServerRelay
  readonly previousRequestId?: number
  readonly initializeResponse?: Record<string, unknown> | undefined
  stderrTail: () => string
  listen: (records: CodexTransportRecords) => void
  attach?: () => Promise<void>
  write: (line: string) => undefined | Promise<void>
  pause: () => void
  resume: () => void
  close: () => Promise<boolean>
}

export function spawnCodexStdioTransport(
  launch: ProviderProcessLaunch,
  spawnImpl: PipedProcessSpawner
): CodexAppServerTransport {
  const managed = spawnManagedProviderProcess(launch, {
    spawnImpl,
    site: 'codex-app-server-teardown'
  })
  const { child } = managed
  let reader: ProviderRecordReader | undefined
  return {
    get pid() {
      return child.pid
    },
    get exited() {
      return managed.rootVerdict === 'exited'
    },
    get processTreeUnproven() {
      const result = managed.lastCloseResult
      return result?.root === 'exited' && (result.tree === 'unverifiable' || result.tree === 'live')
    },
    get executableMissing() {
      return managed.executableMissing
    },
    get writable() {
      return !child.stdin.destroyed && child.stdin.writable
    },
    stderrTail: () => managed.stderrTail(),
    listen: (records) => {
      child.on('error', records.failed)
      managed.onExit(records.exited)
      child.stdin.on('error', (error) => records.failed(error, true))
      reader = createProviderRecordReader({
        stdout: child.stdout,
        onRecord: records.record,
        onRejected: records.rejected,
        onFatal: (error) => records.failed(error, true)
      })
    },
    write: (line) => {
      child.stdin.write(line)
      return undefined
    },
    pause: () => reader?.pause(),
    resume: () => reader?.resume(),
    close: async () => (await managed.close()).root === 'exited'
  }
}
