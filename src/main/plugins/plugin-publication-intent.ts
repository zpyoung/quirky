import { lstat, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod'
import {
  pluginLockEntrySchema,
  PLUGIN_CONTENT_HASH_PATTERN,
  type PluginLockEntry
} from '../../shared/plugins/plugin-install-lockfile'
import {
  pluginManifestSchema,
  qualifiedPluginKey,
  type PluginManifest
} from '../../shared/plugins/plugin-manifest'
import { writePluginFileAtomically } from './plugin-atomic-file-write'
import { readContainedPluginArtifactText } from './plugin-artifact-validation'
import { readPluginManifestText } from './plugin-manifest-file'
import { readPluginInstallProvenance } from './plugin-install-provenance'
import { readPluginLockfile, writePluginLockfile } from './plugin-install-lockfile-store'
import { readPluginCurrentPointer } from './plugin-current-pointer'
import { hashPluginTree } from './plugin-content-hash'
import { pluginInstallTrustError } from './plugin-install-trust'

const file = '.publication.json'
const intent = z.strictObject({
  format: z.literal(1),
  fresh: z.boolean(),
  previous: z.string().regex(PLUGIN_CONTENT_HASH_PATTERN).nullable(),
  target: pluginLockEntrySchema,
  range: z.strictObject({
    min: z.number().int().positive(),
    max: z.number().int().positive(),
    write: z.number().int().positive()
  })
})
function range(manifest: PluginManifest) {
  const { min, max, write } = manifest.dataSchema ?? { min: 1, max: 1, write: 1 }
  return { min, max, write }
}
async function manifestAt(dir: string, hash: string) {
  if (!PLUGIN_CONTENT_HASH_PATTERN.test(hash)) {
    throw new Error('Invalid installation selection')
  }
  const manifest = pluginManifestSchema.parse(
    JSON.parse(await readPluginManifestText(join(dir, hash)))
  )
  if (qualifiedPluginKey(manifest) !== basename(dir)) {
    throw new Error('Invalid installation identity')
  }
  return manifest
}

export async function beginPublication(
  dir: string,
  previous: string | null,
  target: PluginLockEntry,
  manifest: PluginManifest,
  fresh = false
) {
  const to = range(manifest)
  if (previous && previous !== target.contentHash) {
    const from = range(await manifestAt(dir, previous))
    if (from.min > to.write || from.max < to.write || to.min > from.write || to.max < from.write) {
      throw new Error('Incompatible data schema. Back up and migrate offline.')
    }
  }
  const record = intent.parse({ format: 1, fresh, previous, target, range: to })
  await writePluginFileAtomically(join(dir, file), JSON.stringify(record), { mode: 0o600 })
}

// The pointer, never the presence of a staged directory, decides which side
// of an interrupted switch committed. Only the installer writes this record.
export async function recoverPublication(dir: string) {
  const path = join(dir, file)
  const stat = await lstat(path).catch((e: unknown) => {
    if (e instanceof Error && 'code' in e && e.code === 'ENOENT') {
      return null
    }
    throw e
  })
  if (!stat) {
    return
  }
  if (!stat.isFile()) {
    throw new Error('Invalid publication record')
  }
  const {
    target,
    previous,
    range: expected,
    fresh
  } = intent.parse(JSON.parse(await readContainedPluginArtifactText(dir, file, 128 * 1024)))
  const pointer = await readPluginCurrentPointer(dir)
  const key = basename(dir)
  if (target.pluginKey !== key || (pointer !== target.contentHash && pointer !== previous)) {
    throw new Error('Ambiguous installation selection')
  }
  if (pointer) {
    const manifest = await manifestAt(dir, pointer)
    const tree = await hashPluginTree(join(dir, pointer))
    const entry = await readPluginInstallProvenance(dir, pointer)
    if (
      !tree.ok ||
      tree.hash !== pointer ||
      !entry ||
      entry.pluginKey !== key ||
      entry.contentHash !== pointer ||
      pluginInstallTrustError(key, entry.source) ||
      (pointer === target.contentHash &&
        (JSON.stringify(entry) !== JSON.stringify(target) ||
          JSON.stringify(range(manifest)) !== JSON.stringify(expected)))
    ) {
      throw new Error('Failed to verify selected plugin publication')
    }
    const pluginsDir = dirname(dir)
    const repaired = await readPluginLockfile(pluginsDir)
    if (JSON.stringify(repaired.plugins[key]) !== JSON.stringify(entry)) {
      throw new Error('Could not reconcile installation provenance')
    }
    await writePluginLockfile(pluginsDir, repaired)
  }
  if (fresh && pointer !== target.contentHash) {
    // This tree never became current. Do not offer it as a rollback.
    await rm(join(dir, target.contentHash), { recursive: true, force: true })
  }
  await rm(path, { force: true })
}
