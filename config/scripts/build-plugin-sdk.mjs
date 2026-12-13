import { cp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { isDirectInvocation } from './script-entry-detection.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))
export async function buildPluginSdk() {
  const out = join(root, 'out/packages/plugin-sdk')
  await cp(join(root, 'src/packages/plugin-sdk'), out, {
    recursive: true,
    filter: (path) => !path.endsWith('node_modules')
  })
  await build({
    stdin: {
      contents:
        "export {parsePluginManifest, satisfiesQuirkyEngineRange, PLUGIN_V2_CONTRACTS} from './src/shared/plugins/plugin-manifest.ts'",
      resolveDir: root
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    minify: true,
    outfile: join(out, 'manifest.js')
  })
  const file = join(out, 'package.json')
  const metadata = JSON.parse(await readFile(file, 'utf8'))
  metadata.exports['./manifest'] = './manifest.js'
  await writeFile(file, JSON.stringify(metadata, null, 2))
}
if (isDirectInvocation(import.meta.url, process.argv[1])) {
  await buildPluginSdk()
}
