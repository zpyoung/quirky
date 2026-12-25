import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pluginManifestSchema } from '../../../src/shared/plugins/plugin-manifest'
import { PLUGINS } from './recovery-worker-bundles'

/** By plugin key. */
export type RecoveryManifests = Map<string, ReturnType<typeof pluginManifestSchema.parse>>

export async function readManifests(): Promise<RecoveryManifests> {
  return new Map(
    await Promise.all(
      PLUGINS.map(async (id) => {
        const text = await readFile(resolve(`plugins/${id}/quirky-plugin.json`), 'utf8')
        const json = JSON.parse(text.replace('__FIRST_V2_HOST__', '2.0.0'))
        return [`quirky.${id}`, pluginManifestSchema.parse(json)] as const
      })
    )
  )
}
