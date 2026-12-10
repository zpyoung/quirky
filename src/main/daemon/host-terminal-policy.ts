import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, renameSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { InFlightPromiseDedupe } from '../../shared/in-flight-promise-dedupe'
import { readNodeFileSyncWithinLimit } from '../../shared/node-bounded-file-reader'
import {
  isConfiguredTerminalLimit,
  MAX_CONFIGURED_TERMINALS,
  terminalLimitInputMaximum,
  type TerminalLimitStatus
} from '../../shared/terminal-limit-policy'
import { profileStateAccessMachineIdentity } from '../persistence/profile-state/profile-state-access-identity'
import { awaitDaemonWorkWithinCallerDeadline } from './daemon-request-deadline'
import { DEFAULT_MAX_HOST_TERMINALS, readMaxHostTerminalsOverride } from './host-terminal-ledger'
import { probeSystemPtyLimit } from './system-pty-limit'

export function hostTerminalPolicyPath(home: string, machine: string | null): string | null {
  if (!machine) {
    return null
  }
  const key = createHash('sha256').update(machine).digest('hex').slice(0, 16)
  return join(home, '.quirky', 'host-settings', key, 'terminals.json')
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

function checkPrivatePolicyDirectory(path: string): void {
  const directory = lstatSync(path)
  if (
    !directory.isDirectory() ||
    directory.uid !== process.getuid?.() ||
    (directory.mode & 0o077) !== 0
  ) {
    throw new Error('Terminal policy directory is not private')
  }
}

function readSavedMaximum(path: string): number {
  checkPrivatePolicyDirectory(dirname(path))
  const entry = lstatSync(path)
  if (!entry.isFile() || entry.uid !== process.getuid?.() || (entry.mode & 0o077) !== 0) {
    throw new Error('Terminal policy file is not private')
  }
  const { buffer, stats } = readNodeFileSyncWithinLimit(path, 1024, { regularFileOnly: true })
  if (stats.uid !== entry.uid || (stats.mode & 0o077) !== 0) {
    throw new Error('Terminal policy file is not private')
  }
  const saved: unknown = JSON.parse(buffer.toString('utf8'))
  if (
    typeof saved !== 'object' ||
    saved === null ||
    !('schemaVersion' in saved) ||
    saved.schemaVersion !== 1 ||
    !('maxTerminals' in saved) ||
    !isConfiguredTerminalLimit(saved.maxTerminals)
  ) {
    throw new Error('Invalid terminal policy')
  }
  return saved.maxTerminals
}

export const TERMINAL_LIMIT_CHANGED = 'Terminal host changed. Refresh the setting and try again.'

/** One durable file per user and physical host, independent of profiles and daemon generations. */
export class HostTerminalPolicy {
  private defaultMaximum = DEFAULT_MAX_HOST_TERMINALS
  private savedMaximum: number | null = null
  private savedUnreadable = false
  private readonly environment: number | null
  private readonly pendingProbe = new InFlightPromiseDedupe<number | null>(0, 1)

  constructor(
    private readonly path = hostTerminalPolicyPath(homedir(), profileStateAccessMachineIdentity()),
    env = process.env,
    private readonly probe = probeSystemPtyLimit
  ) {
    this.environment = readMaxHostTerminalsOverride(env)
  }

  async initialize(): Promise<void> {
    const limit = await this.readSystemLimit()
    if (limit !== null) {
      this.defaultMaximum = Math.min(MAX_CONFIGURED_TERMINALS, Math.ceil(limit / 2))
    }
    this.admissionMaximum()
  }

  admissionMaximum(): number {
    if (this.environment !== null) {
      return this.environment
    }
    if (this.path) {
      // Read through at the fork gate: a confirmed lowering must bind other generations too.
      try {
        this.savedMaximum = readSavedMaximum(this.path)
        this.savedUnreadable = false
      } catch (error) {
        this.savedUnreadable = this.savedMaximum !== null || !isMissing(error)
      }
    }
    return this.savedMaximum ?? this.defaultMaximum
  }

  private readSystemLimit(): Promise<number | null> {
    return this.pendingProbe.run('system', this.probe)
  }

  private observedStatus(daemonNonce: string, systemPtyLimit: number | null): TerminalLimitStatus {
    const maxTerminals = this.admissionMaximum()
    return {
      maxTerminals,
      systemPtyLimit,
      source:
        this.environment !== null
          ? 'environment'
          : this.savedMaximum !== null
            ? 'saved'
            : 'default',
      savedUnreadable: this.savedUnreadable,
      editable: this.environment === null && this.path !== null,
      daemonNonce
    }
  }

  async status(daemonNonce: string, isCurrent: () => boolean): Promise<TerminalLimitStatus> {
    const systemPtyLimit = await this.readSystemLimit()
    if (!isCurrent()) {
      throw new Error(TERMINAL_LIMIT_CHANGED)
    }
    return this.observedStatus(daemonNonce, systemPtyLimit)
  }

  async save(
    maximum: number,
    daemonNonce: string,
    isCurrent: () => boolean,
    deadline = Date.now() + 2_000
  ): Promise<TerminalLimitStatus> {
    const path = this.path
    if (!path || this.environment !== null) {
      throw new Error('Terminal setting unavailable')
    }
    let confirmed: TerminalLimitStatus | undefined
    const assertCurrent = (): void => {
      if (Date.now() >= deadline || !isCurrent()) {
        throw new Error(TERMINAL_LIMIT_CHANGED)
      }
    }
    const save = async (): Promise<void> => {
      assertCurrent()
      const limit = await this.readSystemLimit()
      assertCurrent()
      if (!isConfiguredTerminalLimit(maximum) || maximum > terminalLimitInputMaximum(limit)) {
        throw new Error('Terminal limit exceeds host capacity')
      }
      const directory = dirname(path)
      await mkdir(directory, { recursive: true, mode: 0o700 })
      assertCurrent()
      checkPrivatePolicyDirectory(directory)
      const temporary = `${path}.${randomUUID()}.tmp`
      try {
        await writeFile(temporary, JSON.stringify({ schemaVersion: 1, maxTerminals: maximum }), {
          flag: 'wx',
          mode: 0o600
        })
        checkPrivatePolicyDirectory(directory)
        assertCurrent()
        // No await between the fresh endpoint check and publication.
        renameSync(temporary, path)
        this.savedMaximum = maximum
        confirmed = this.observedStatus(daemonNonce, limit)
      } finally {
        void rm(temporary, { force: true }).catch(() => {})
      }
    }
    if (!(await awaitDaemonWorkWithinCallerDeadline(save(), deadline)) || !confirmed) {
      throw new Error(TERMINAL_LIMIT_CHANGED)
    }
    return confirmed
  }
}
