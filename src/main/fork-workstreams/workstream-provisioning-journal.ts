import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { writeDurableSecureJsonFile } from '../../shared/secure-file'
import { fileErrorCode } from './workstream-folder'

export const PROVISIONING_DIRECTORY = 'provisioning'

const entrySchema = z.object({
  stepKey: z.string(),
  attempt: z.number().int(),
  workstreamId: z.string(),
  slug: z.string(),
  folderPath: z.string(),
  orchestratorSessionId: z.string(),
  createdAt: z.string(),
  name: z.string(),
  workspaceKey: z.string().nullable()
})

/**
 * The identity a workflow-origin create chooses before its first effect. `name` and
 * `workspaceKey` let a recovery describe the half-made record without the original request.
 */
export type ProvisioningEntry = z.infer<typeof entrySchema>

function fileNameFor(stepKey: string): string {
  return `${createHash('sha256').update(stepKey).digest('hex').slice(0, 32)}.json`
}

/**
 * One JSON file per workflow step whose create has begun and not yet inserted its record, so a
 * crash between the first effect and the record can still be found and finished by step key.
 */
export class ProvisioningJournal {
  constructor(private readonly directory: string) {}

  /** Durable before it returns; an entry for the same step key is replaced. */
  begin(entry: ProvisioningEntry): Promise<void> {
    return Promise.resolve().then(() => {
      mkdirSync(this.directory, { recursive: true })
      writeDurableSecureJsonFile(join(this.directory, fileNameFor(entry.stepKey)), entry)
    })
  }

  /** The entry for a step key, or null when none exists; an unreadable entry throws. */
  find(stepKey: string): ProvisioningEntry | null {
    return this.read(fileNameFor(stepKey))
  }

  /** The entry that chose this workstream id, for an abandon that has no record to read. */
  findByWorkstreamId(workstreamId: string): ProvisioningEntry | null {
    return this.list().find((entry) => entry.workstreamId === workstreamId) ?? null
  }

  list(): ProvisioningEntry[] {
    let names: string[]
    try {
      names = readdirSync(this.directory)
    } catch (error) {
      if (fileErrorCode(error) === 'ENOENT') {
        return []
      }
      throw error
    }
    return names.flatMap((name) => {
      const entry = name.endsWith('.json') ? this.read(name) : null
      return entry ? [entry] : []
    })
  }

  /** Removes the entry once the record that carries the identity is persisted. */
  finish(stepKey: string): Promise<void> {
    return Promise.resolve().then(() => {
      try {
        unlinkSync(join(this.directory, fileNameFor(stepKey)))
      } catch (error) {
        if (fileErrorCode(error) !== 'ENOENT') {
          throw error
        }
      }
    })
  }

  private read(name: string): ProvisioningEntry | null {
    try {
      return entrySchema.parse(JSON.parse(readFileSync(join(this.directory, name), 'utf8')))
    } catch (error) {
      if (fileErrorCode(error) === 'ENOENT') {
        return null
      }
      throw error
    }
  }
}
