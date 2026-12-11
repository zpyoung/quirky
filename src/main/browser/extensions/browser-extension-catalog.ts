import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  CHROME_EXTENSION_ID_PATTERN,
  type BrowserExtensionEntry
} from '../../../shared/browser-extensions'
import { AtomicSnapshotWriter } from '../../persistence/atomic-snapshot-writer'
import { isBrowserRoutePartition } from '../browser-route-identity'

const extensionVersionSchema = z.object({
  id: z.string().regex(CHROME_EXTENSION_ID_PATTERN),
  directory: z.uuid(),
  name: z.string().min(1),
  version: z.string().min(1),
  previousVersion: z.string().min(1).optional(),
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

const storedExtensionSchema = extensionVersionSchema.extend({
  rollback: extensionVersionSchema.optional()
})

const catalogSchema = z.object({
  schemaVersion: z.literal(1),
  entries: z.array(storedExtensionSchema),
  usedRoutes: z.array(z.string().refine(isBrowserRoutePartition)).optional()
})
export type StoredBrowserExtension = z.infer<typeof storedExtensionSchema>

/** The renderer-facing view of a stored extension, without package directories or staged rollback data. */
export function listedBrowserExtension(
  stored: StoredBrowserExtension,
  loadFailed: boolean
): BrowserExtensionEntry {
  const {
    directory: _directory,
    removed: _removed,
    previousVersion: _previousVersion,
    rollback: _rollback,
    ...entry
  } = stored
  return { ...entry, loadFailed }
}

export class BrowserExtensionCatalog {
  private readonly file: string
  private writer: AtomicSnapshotWriter | null = null
  private entries: StoredBrowserExtension[] | null = null
  private usedRoutes = new Set<string>()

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
    const { entries, usedRoutes } = catalogSchema.parse(JSON.parse(json))
    this.usedRoutes = new Set(usedRoutes)
    if (new Set(entries.map(({ id }) => id)).size !== entries.length) {
      throw new Error('Duplicate browser extension IDs')
    }
    for (const entry of entries) {
      if (
        entry.rollback &&
        (entry.rollback.id !== entry.id ||
          entry.rollback.directory === entry.directory ||
          entry.rollback.removed)
      ) {
        throw new Error('Invalid browser extension rollback package')
      }
    }
    this.entries = entries
    return entries
  }

  async routePartitions(): Promise<ReadonlySet<string>> {
    await this.read()
    return this.usedRoutes
  }

  async recordRoute(partition: string): Promise<void> {
    const entries = await this.read()
    if (!this.usedRoutes.has(partition)) {
      await this.write(entries, new Set([...this.usedRoutes, partition]))
    }
  }

  async write(entries: StoredBrowserExtension[], usedRoutes = this.usedRoutes): Promise<void> {
    this.writer ??= new AtomicSnapshotWriter(() => this.file, {
      fileMode: 0o600,
      directoryMode: 0o700
    })
    await this.writer.write(() =>
      JSON.stringify({
        schemaVersion: 1,
        entries,
        ...(usedRoutes.size ? { usedRoutes: [...usedRoutes] } : {})
      })
    )
    this.usedRoutes = usedRoutes
    this.entries = entries
  }
}
