import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'

// The web bundle carries the same resource strings as native, but inflates them only on use.
export const compactDictationCatalogPlugin = {
  name: 'compact-dictation-catalog',
  setup(build) {
    build.onLoad({ filter: /[/\\]mobile-dictation-translations\.ts$/ }, async ({ path }) => {
      const resolveDir = dirname(path)
      const sources = ['mobile-dictation-catalog.ts', 'mobile-dictation-setup-catalog.ts'].map(
        (name) => join(resolveDir, name)
      )
      const [{ mobileDictationCatalog }, { mobileDictationSetupCatalog }] = await Promise.all(
        sources.map((source) => import(pathToFileURL(source).href))
      )
      const encoded = gzipSync(
        JSON.stringify({ ...mobileDictationCatalog, ...mobileDictationSetupCatalog }),
        { level: 9 }
      ).toString('base64')
      return {
        loader: 'js',
        resolveDir,
        watchFiles: sources,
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
