import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import {
  pluginManifestSchema,
  qualifiedPluginKey
} from '../../../src/shared/plugins/plugin-manifest'
import { buildIssuePilot } from '../helpers/issue-plugin-build'
import { buildPilot } from '../helpers/run-history-pilot'
import type { PackedRelease } from '../recovery/plugin-worker-bundles'

const packed = z.looseObject({ path: z.string() })
const routed = z.looseObject({
  contributes: z.looseObject({
    provides: z.array(z.unknown()).default([]),
    requests: z.array(z.unknown()).default([])
  })
})

/** Every package here that provides a route or asks for one, so a new plugin joins on its own. */
function routedPackages(directory: string): string[] {
  return readdirSync(directory).filter((name) => {
    const file = join(directory, name, 'quirky-plugin.json')
    if (!existsSync(file)) {
      return false
    }
    const { provides, requests } = routed.parse(JSON.parse(readFileSync(file, 'utf8'))).contributes
    return provides.length + requests.length > 0
  })
}

function readRelease(path: string): PackedRelease {
  const manifest = JSON.parse(readFileSync(join(path, 'quirky-plugin.json'), 'utf8'))
  return { path, manifest: pluginManifestSchema.parse(manifest) }
}

/**
 * Each plugin packed on its own. CI's plugin job names the releases it made with locked packages in
 * QUIRKY_PACKED_PLUGINS; elsewhere the same packer builds them here, each from its own folder.
 */
export async function packedReleases(base: string): Promise<Map<string, PackedRelease>> {
  const kit = process.env.QUIRKY_PACKED_PLUGINS
  const packages = [
    ...routedPackages('plugins').map((name) => ({ name, example: false })),
    ...routedPackages(join('examples', 'plugins')).map((name) => ({ name, example: true }))
  ]
  const releases = await Promise.all(
    packages.map(async ({ name, example }) => {
      if (kit) {
        const file = resolve(kit, `${name}.json`)
        return readRelease(packed.parse(JSON.parse(readFileSync(file, 'utf8'))).path)
      }
      const { path } = example
        ? (await buildPilot(base, name)).first
        : (await buildIssuePilot(base, name)).build
      return readRelease(path)
    })
  )
  return new Map(releases.map((release) => [qualifiedPluginKey(release.manifest), release]))
}

/** A caller made only for this check, for a provider whose own callers do not ask yet. */
export async function packedFixture(base: string, name: string): Promise<PackedRelease> {
  const source = resolve('tests', 'e2e', 'packed-contracts', name)
  return readRelease((await buildPilot(base, name, source)).first.path)
}

/**
 * Stands in for another version of a packed plugin: its real worker with a changed manifest, and a
 * module expression `(registry, id, handler) => void` that decides how each command registers.
 */
export function otherVersion(
  release: PackedRelease,
  change: { provides?: (route: { name: string; version: number }) => boolean; register?: string }
): PackedRelease {
  const { manifest } = release
  const register = change.register ?? '(registry, id, handler) => registry.command(id, handler)'
  const { provides = [] } = manifest.contributes
  return {
    path: release.path,
    manifest: {
      ...manifest,
      contributes: {
        ...manifest.contributes,
        provides: provides.filter(change.provides ?? Boolean)
      }
    },
    wrapper: `const release = (await import('./release/worker.mjs')).default
const register = ${register}
export default {
  ...release,
  prepare: (registry) =>
    release.prepare({
      ...registry,
      command: (id, handler) => register(registry, id, handler)
    })
}`
  }
}
