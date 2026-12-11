import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, opendir, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  profileStateAccessBootIdentity,
  profileStateAccessMachineIdentity
} from '../persistence/profile-state/profile-state-access-identity'
import {
  isProviderGroupReplacement,
  sweepOrphanedProviderGroup,
  type ProviderGroupIdentity
} from './provider-group-orphan-guard'
import { readPosixProcessRow, type ProcessRowRead } from './provider-process-row-read'
import { PROVIDER_GROUP_REAP_TIMEOUT_MS } from './provider-process-supervisor'

const JOURNAL_RECORD = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json(?:\.pending)?$/
const MAX_RECORD_BYTES = 16_384

type OwnershipRecord = {
  version: 1
  machineId: string
  bootId: string
  owner: { pid: number; startedAt: string }
  group: ProviderGroupIdentity
}

function isPid(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 1 && value <= 0x7fffffff
}

function isOwnershipRecord(value: unknown): value is OwnershipRecord {
  if (
    !value ||
    typeof value !== 'object' ||
    !('version' in value) ||
    value.version !== 1 ||
    !('machineId' in value) ||
    typeof value.machineId !== 'string' ||
    !('bootId' in value) ||
    typeof value.bootId !== 'string' ||
    !('owner' in value) ||
    !value.owner ||
    typeof value.owner !== 'object' ||
    !('group' in value) ||
    !value.group ||
    typeof value.group !== 'object'
  ) {
    return false
  }
  const { owner, group } = value
  return (
    'pid' in owner &&
    isPid(owner.pid) &&
    'startedAt' in owner &&
    typeof owner.startedAt === 'string' &&
    owner.startedAt.length > 0 &&
    'pgid' in group &&
    isPid(group.pgid) &&
    'startedAt' in group &&
    typeof group.startedAt === 'string' &&
    group.startedAt.length > 0
  )
}

/** Only ESRCH proves absence. A permission error or failed process-table query does not. */
export function providerProcessAbsent(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ESRCH'
  }
}

/** The daemon passes its own directory explicitly; app-owned providers do not use this journal. */
export class ProviderOwnershipJournal {
  private constructor(
    private readonly directory: string,
    private readonly machineId: string,
    private readonly bootId: string,
    private readonly owner: OwnershipRecord['owner']
  ) {}

  static async open(directory: string): Promise<ProviderOwnershipJournal> {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const info = await lstat(directory)
    if (!info.isDirectory() || (info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()) {
      throw new Error('Provider ownership directory is not private')
    }
    const machineId = profileStateAccessMachineIdentity()
    const bootId = profileStateAccessBootIdentity()
    const owner = await readPosixProcessRow(process.pid)
    if (!machineId || !bootId || !owner || owner === 'unverifiable') {
      throw new Error('Provider ownership identity is unavailable')
    }
    const journal = new ProviderOwnershipJournal(directory, machineId, bootId, {
      pid: owner.pid,
      startedAt: owner.startedAt
    })
    await journal.recover()
    return journal
  }

  async publish(group: ProviderGroupIdentity): Promise<string> {
    const path = join(this.directory, `${randomUUID()}.json`)
    const pending = `${path}.pending`
    const file = await open(pending, 'wx', 0o600)
    const record: OwnershipRecord = {
      version: 1,
      machineId: this.machineId,
      bootId: this.bootId,
      owner: this.owner,
      group
    }
    try {
      try {
        await file.writeFile(JSON.stringify(record))
      } finally {
        await file.close()
      }
      await rename(pending, path)
      return path
    } catch (error) {
      await unlink(pending).catch(() => {})
      throw error
    }
  }

  async retire(path: string, group: ProviderGroupIdentity, knownGone = false): Promise<boolean> {
    const deadline = performance.now() + PROVIDER_GROUP_REAP_TIMEOUT_MS
    while (!knownGone && !providerProcessAbsent(-group.pgid)) {
      if (performance.now() >= deadline) {
        if (!isProviderGroupReplacement(group, await readPosixProcessRow(group.pgid))) {
          return false
        }
        break
      }
      await delay(25, undefined, { ref: false })
    }
    await unlink(path).catch(() => {})
    return true
  }

  private async recover(): Promise<void> {
    const owners = new Map<number, Promise<ProcessRowRead>>()
    const entries = await opendir(this.directory)
    for await (const entry of entries) {
      if (!entry.isFile() || !JOURNAL_RECORD.test(entry.name)) {
        continue
      }
      const path = join(this.directory, entry.name)
      const record = await readOwnershipRecord(path)
      if (!record || record.machineId !== this.machineId) {
        continue
      }
      if (record.bootId !== this.bootId) {
        await unlink(path).catch(() => {})
        continue
      }
      const { pid, startedAt } = record.owner
      let ownerRead = owners.get(pid)
      if (!ownerRead) {
        ownerRead = readPosixProcessRow(pid)
        owners.set(pid, ownerRead)
      }
      const owner = await ownerRead
      if (
        owner === 'unverifiable' ||
        (owner ? owner.startedAt === startedAt : !providerProcessAbsent(pid))
      ) {
        continue
      }
      const verdict = await sweepOrphanedProviderGroup(record.group, {
        site: 'daemon-provider-relay-recovery',
        supervised: true
      })
      if (verdict !== 'refused') {
        await this.retire(path, record.group, verdict !== 'killed')
      }
    }
  }
}

async function readOwnershipRecord(path: string): Promise<OwnershipRecord | null> {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await file.stat()
      if (
        !info.isFile() ||
        info.size > MAX_RECORD_BYTES ||
        (info.mode & 0o077) !== 0 ||
        info.uid !== process.getuid?.()
      ) {
        return null
      }
      const buffer = Buffer.alloc(info.size + 1)
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
      if (bytesRead !== info.size) {
        return null
      }
      const record: unknown = JSON.parse(buffer.toString('utf8', 0, bytesRead))
      return isOwnershipRecord(record) ? record : null
    } finally {
      await file.close()
    }
  } catch {
    return null
  }
}
