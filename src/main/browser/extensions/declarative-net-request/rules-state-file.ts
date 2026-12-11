import { constants } from 'node:fs'
import { open, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { getSecretStore, hasSecretStore } from '../../../../shared/secret-store'
import { CHROME_EXTENSION_ID_PATTERN } from '../../../../shared/browser-extensions'
import { AtomicSnapshotWriter } from '../../../persistence/atomic-snapshot-writer'

export const MAX_DYNAMIC_RULES = 30_000
export const MAX_SESSION_RULES = 5_000
export const MAX_DISABLED_STATIC_RULES = 5_000
const MAX_FILE_BYTES = 16 * 1024 * 1024
const version = z.string().max(24)
const positiveId = z
  .number()
  .int()
  .min(1)
  .max(2 ** 31 - 1)
const rulesetId = z.string().min(1).max(256)
const state = z.object({
  format: z.literal(1),
  version,
  dynamic: z.array(z.unknown()).max(MAX_DYNAMIC_RULES),
  staticEnabled: z.array(rulesetId).max(50).optional(),
  staticDisabled: z
    .array(z.tuple([rulesetId, z.array(positiveId).max(MAX_DISABLED_STATIC_RULES)]))
    .max(100)
})
export type DnrRulesState = z.infer<typeof state>

function rulesFile(storage: string, extensionId: string): string {
  if (!CHROME_EXTENSION_ID_PATTERN.test(extensionId)) {
    throw new Error('Invalid extension ID')
  }
  return join(storage, 'Quirky Extension Rules', `${extensionId}.sealed`)
}

export function removeExtensionRulesState(storage: string, extensionId: string): Promise<void> {
  return rm(rulesFile(storage, extensionId), { force: true })
}

export class DnrRulesStateFile {
  private readonly path: string | null
  private writer: AtomicSnapshotWriter | undefined

  constructor(storage: string | null, extensionId: string) {
    this.path = storage === null ? null : rulesFile(storage, extensionId)
  }

  async read(extensionVersion: string): Promise<DnrRulesState> {
    const empty: DnrRulesState = {
      format: 1,
      version: extensionVersion,
      dynamic: [],
      staticDisabled: []
    }
    if (!this.path) {
      return empty
    }
    try {
      const file = await open(
        this.path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
      )
      let sealed: Buffer
      try {
        const info = await file.stat()
        if (!info.isFile() || info.size > MAX_FILE_BYTES) {
          throw new Error('Invalid saved extension rules')
        }
        sealed = Buffer.from(await file.readFile('ascii'), 'base64')
      } finally {
        await file.close()
      }
      const saved = state.parse(JSON.parse(await getSecretStore().decryptString(sealed)))
      return saved.version === extensionVersion ? saved : { ...empty, dynamic: saved.dynamic }
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        return empty
      }
      // Unreadable state may recover later. Do not silently replace it with an empty configuration.
      throw new Error('Could not read saved extension rules')
    }
  }

  async write(next: DnrRulesState): Promise<void> {
    const path = this.path
    const store = hasSecretStore() ? getSecretStore() : null
    if (!path || !store) {
      throw new Error('Persistent extension rules require encrypted profile storage')
    }
    this.writer ??= new AtomicSnapshotWriter(() => path, { fileMode: 0o600, directoryMode: 0o700 })
    if (!(await store.isEncryptionAvailable()) || (await store.describeProtectionGap()) !== null) {
      throw new Error('Persistent extension rules require encrypted profile storage')
    }
    const sealed = (await store.encryptString(JSON.stringify(next))).toString('base64')
    if (sealed.length > MAX_FILE_BYTES) {
      throw new Error('Persistent extension rules exceed the storage limit')
    }
    await this.writer.write(() => sealed)
  }

  close(): void {
    this.writer?.close()
  }
}
