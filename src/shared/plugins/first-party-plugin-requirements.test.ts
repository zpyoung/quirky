import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parsePluginManifest } from './plugin-manifest'

describe.each(['code-intelligence', 'project-resources', 'pipelines'])(
  'the %s manifest',
  (plugin) => {
    const source = readFileSync(
      new URL(`../../../plugins/${plugin}/quirky-plugin.json`, import.meta.url),
      'utf8'
    )

    it('is refused by a host that lacks any contract it needs', () => {
      const manifest = JSON.parse(source.replace('__FIRST_V2_HOST__', '2.0.0'))
      expect(parsePluginManifest(manifest).ok).toBe(true)
      for (const [contract, version] of Object.entries<number>(manifest.requires)) {
        const requires = { ...manifest.requires, [contract]: version + 1 }
        expect(parsePluginManifest({ ...manifest, requires }).ok, contract).toBe(false)
      }
    })

    it('needs at least the first host with API 2 plugins', () => {
      expect(JSON.parse(source).engines.quirky).toBe('>=__FIRST_V2_HOST__')
    })
  }
)
