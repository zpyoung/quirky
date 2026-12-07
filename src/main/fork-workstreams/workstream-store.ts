import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { writeDurableSecureJsonFile } from '../../shared/secure-file'
import {
  MAX_WORKSTREAM_ACTIVITY,
  workstreamSchema
} from '../../shared/fork-workstreams/workstream-schema'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'

import { fileErrorCode } from './workstream-folder'

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const WORKSTREAM_FILE = /^(ws_[0-9A-Za-z]+)\.json$/

/** `ws_` plus a time-ordered ULID body, so a directory listing sorts by creation. */
export function createWorkstreamId(nowMs: number = Date.now()): string {
  let time = ''
  let remaining = nowMs
  for (let index = 0; index < 10; index += 1) {
    time = CROCKFORD.charAt(remaining % 32) + time
    remaining = Math.floor(remaining / 32)
  }
  const random = Array.from(randomBytes(16), (byte) => CROCKFORD.charAt(byte % 32)).join('')
  return `ws_${time}${random}`
}

/** The profile's `workstreams` directory, beside the data file the way the ledger directory is. */
export function workstreamDirectoryForDataFile(dataFile: string): string {
  return join(dirname(dataFile), 'workstreams')
}

/**
 * One JSON file per workstream. Reads are schema-checked and a malformed file is set aside so it
 * never blocks the rest; writes go through one queue so two saves of a record cannot interleave.
 */
export class WorkstreamStore {
  private writeQueue: Promise<void> = Promise.resolve()

  constructor(
    readonly directory: string,
    private readonly now: () => number = Date.now
  ) {}

  /** Every readable record. Files that fail validation are renamed `<id>.json.corrupt-<timestamp>`. */
  loadAll(): Workstream[] {
    let names: string[]
    try {
      names = readdirSync(this.directory)
    } catch (error) {
      if (fileErrorCode(error) === 'ENOENT') {
        return []
      }
      throw error
    }
    const loaded: Workstream[] = []
    for (const name of names) {
      const match = WORKSTREAM_FILE.exec(name)
      if (!match) {
        continue
      }
      const record = this.readRecord(name, match[1])
      if (record) {
        loaded.push(record)
      }
    }
    return loaded
  }

  /** Persists the record; the activity log is cut to its cap first so the file always reloads. */
  save(workstream: Workstream): Promise<void> {
    const snapshot: Workstream = {
      ...workstream,
      activity: workstream.activity.slice(-MAX_WORKSTREAM_ACTIVITY)
    }
    const next = this.writeQueue.then(() => {
      mkdirSync(this.directory, { recursive: true })
      writeDurableSecureJsonFile(this.pathFor(snapshot.id), snapshot)
    })
    this.writeQueue = next.catch(() => undefined)
    return next
  }

  delete(id: string): Promise<void> {
    const next = this.writeQueue.then(() => {
      try {
        unlinkSync(this.pathFor(id))
      } catch (error) {
        if (fileErrorCode(error) !== 'ENOENT') {
          throw error
        }
      }
    })
    this.writeQueue = next.catch(() => undefined)
    return next
  }

  pathFor(id: string): string {
    return join(this.directory, `${id}.json`)
  }

  private readRecord(name: string, id: string): Workstream | null {
    const path = join(this.directory, name)
    try {
      const parsed = workstreamSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')))
      if (parsed.success && parsed.data.id === id) {
        return parsed.data
      }
    } catch {
      // unreadable or not JSON: quarantined below
    }
    this.quarantine(path)
    return null
  }

  private quarantine(path: string): void {
    try {
      renameSync(path, `${path}.corrupt-${this.now()}`)
    } catch (error) {
      console.warn('[workstreams] could not set aside a malformed record', path, error)
    }
  }
}
