import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'

// The web bundle carries the same resource strings as native, but inflates them only on use.
export const compactDictationCatalogPlugin = {
  name: 'compact-dictation-catalog',
  setup(build) {
    build.onLoad({ filter: /[/\\]mobile-dictation-translations\.ts$/ }, async ({ path }) => {
      const resolveDir = dirname(path)
      const source = join(resolveDir, 'mobile-dictation-catalog.json')
      const catalog = JSON.parse(await readFile(source, 'utf8'))
      const encoded = gzipSync(JSON.stringify(catalog), { level: 9 }).toString('base64')
      return {
        loader: 'js',
        resolveDir,
        watchFiles: [source],
        contents: `
import { gunzipSync, strFromU8 } from 'fflate'
import { decodeBase64Bytes } from '../transport/base64-byte-codec'
let catalog
export function getDictationTranslation(locale, key) {
  catalog ??= JSON.parse(strFromU8(gunzipSync(decodeBase64Bytes(${JSON.stringify(encoded)}))))
  return catalog[key]?.[locale]
}
`
      }
    })
  }
}
