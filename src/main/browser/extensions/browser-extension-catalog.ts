import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { CHROME_EXTENSION_ID_PATTERN } from '../../../shared/browser-extensions'
import { AtomicSnapshotWriter } from '../../persistence/atomic-snapshot-writer'

const storedExtensionSchema = z.object({
  id: z.string().regex(CHROME_EXTENSION_ID_PATTERN),
  directory: z.uuid(),
  name: z.string().min(1),
  version: z.string().min(1),
  permissions: z.array(z.string()),
  hostPermissions: z.array(z.string()),
  optionalPermissions: z.array(z.string()).optional(),
  optionalHostPermissions: z.array(z.string()).optional(),
  externallyConnectable: z
    .object({
      sites: z.array(z.string()),
      extensionIds: z.array(z.string())
    })
    .optional(),
  enabled: z.boolean(),
  removed: z.literal(true).optional()
})

const catalogSchema = z.object({
  schemaVersion: z.literal(1),
  entries: z.array(storedExtensionSchema)
})
export type StoredBrowserExtension = z.infer<typeof storedExtensionSchema>

export class BrowserExtensionCatalog {
  private readonly file: string
  private writer: AtomicSnapshotWriter | null = null
  private entries: StoredBrowserExtension[] | null = null

  constructor(root: string) {
    this.file = join(root, 'installed.json')
  }

  async read(): Promise<StoredBrowserExtension[]> {
    if (this.entries) {
      return this.entries
    }
    let json: string
    try {
      json = await readFile(this.file, 'utf8')
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        return (this.entries = [])
      }
      throw error
    }
    const { entries } = catalogSchema.parse(JSON.parse(json))
    if (new Set(entries.map(({ id }) => id)).size !== entries.length) {
      throw new Error('Duplicate browser extension IDs')
    }
    this.entries = entries
    return entries
  }

  async write(entries: StoredBrowserExtension[]): Promise<void> {
    this.writer ??= new AtomicSnapshotWriter(() => this.file, {
      fileMode: 0o600,
      directoryMode: 0o700
    })
    await this.writer.write(() => JSON.stringify({ schemaVersion: 1, entries }))
    this.entries = entries
  }
}
