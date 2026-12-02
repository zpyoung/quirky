import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { runProcess } from '@quirky/process-host'
import { writeSecureFile } from '../../shared/secure-file'
import { isQualifiedPluginKey } from '../../shared/plugins/plugin-manifest'
import { pluginDataDir } from './plugin-storage-store'

const LEDGER_FILE = 'service-pids.json'

export type PluginServicePidRecord = {
  serviceId: string
  supervisorPid: number
  servicePgid: number
  resolvedCommand: string
  args: string[]
  startedAt: number
}

type PluginServicePidLedgerDeps = {
  /** Command lines of the group's members; empty when the group is gone. */
  listGroupCommands?: (pgid: number) => Promise<string[]>
  killGroup?: (pgid: number) => void
  log?: (message: string) => void
}

async function listGroupCommandsViaPs(pgid: number): Promise<string[]> {
  const result = await runProcess({
    program: '/bin/ps',
    args: ['-o', 'pid=,command=', '-g', String(pgid)],
    timeoutMs: 5_000,
    maxOutputBytes: 1024 * 1024
  }).catch(() => null)
  if (!result || result.code !== 0) {
    return []
  }
  const commands: string[] = []
  for (const line of result.stdout.split('\n')) {
    const match = /^\s*\d+\s+(.+)$/.exec(line)
    if (match?.[1]) {
      commands.push(match[1])
    }
  }
  return commands
}

/** Records live service process groups so a force-quit Quirky can reap them on the next launch. */
export class PluginServicePidLedger {
  private readonly listGroupCommands: (pgid: number) => Promise<string[]>
  private readonly killGroup: (pgid: number) => void
  private readonly log: (message: string) => void

  constructor(
    private readonly pluginsDataDir: string,
    deps: PluginServicePidLedgerDeps = {}
  ) {
    this.listGroupCommands = deps.listGroupCommands ?? listGroupCommandsViaPs
    this.killGroup = deps.killGroup ?? ((pgid) => process.kill(-pgid, 'SIGKILL'))
    this.log = deps.log ?? console.warn
  }

  private filePath(pluginKey: string): string {
    return join(pluginDataDir(this.pluginsDataDir, pluginKey), LEDGER_FILE)
  }

  read(pluginKey: string): PluginServicePidRecord[] {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.filePath(pluginKey), 'utf8'))
      return Array.isArray(parsed) ? parsed.filter(isRecord) : []
    } catch {
      return []
    }
  }

  private write(pluginKey: string, records: PluginServicePidRecord[]): void {
    const path = this.filePath(pluginKey)
    if (records.length === 0) {
      rmSync(path, { force: true })
      return
    }
    mkdirSync(pluginDataDir(this.pluginsDataDir, pluginKey), { recursive: true })
    writeSecureFile(path, JSON.stringify(records))
  }

  add(pluginKey: string, record: PluginServicePidRecord): void {
    const others = this.read(pluginKey).filter((entry) => entry.serviceId !== record.serviceId)
    this.write(pluginKey, [...others, record])
  }

  remove(pluginKey: string, serviceId: string): void {
    const records = this.read(pluginKey)
    const kept = records.filter((entry) => entry.serviceId !== serviceId)
    if (kept.length !== records.length) {
      this.write(pluginKey, kept)
    }
  }

  /**
   * Kills recorded groups that are still alive and whose members match the recorded command line
   * exactly, then drops every record. Must finish before any service starts.
   */
  async sweep(): Promise<void> {
    if (!existsSync(this.pluginsDataDir)) {
      return
    }
    for (const entry of readdirSync(this.pluginsDataDir)) {
      if (!isQualifiedPluginKey(entry)) {
        continue
      }
      const records = this.read(entry)
      for (const record of records) {
        await this.sweepRecord(entry, record)
      }
      if (records.length > 0) {
        this.write(entry, [])
      }
    }
  }

  private async sweepRecord(pluginKey: string, record: PluginServicePidRecord): Promise<void> {
    const expected = [record.resolvedCommand, ...record.args].join(' ')
    const commands = await this.listGroupCommands(record.servicePgid)
    if (!commands.some((command) => command.startsWith(expected))) {
      return
    }
    try {
      this.killGroup(record.servicePgid)
      this.log(`[plugins] ${pluginKey}: killed orphaned service ${record.serviceId}`)
    } catch {
      // the group exited between the listing and the kill
    }
  }
}

function isRecord(value: unknown): value is PluginServicePidRecord {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const record: Partial<Record<keyof PluginServicePidRecord, unknown>> = value
  return (
    typeof record.serviceId === 'string' &&
    typeof record.supervisorPid === 'number' &&
    typeof record.servicePgid === 'number' &&
    Number.isSafeInteger(record.servicePgid) &&
    record.servicePgid > 1 &&
    typeof record.resolvedCommand === 'string' &&
    Array.isArray(record.args) &&
    record.args.every((arg) => typeof arg === 'string') &&
    typeof record.startedAt === 'number'
  )
}
