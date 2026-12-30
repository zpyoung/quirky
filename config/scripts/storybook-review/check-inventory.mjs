import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const indexArg = process.argv[2]
if (!indexArg || process.argv.length !== 3) {
  throw new Error('Usage: node config/scripts/storybook-review/check-inventory.mjs <index.json>')
}

const indexPath = resolve(indexArg)
const root = fileURLToPath(new URL('../../../', import.meta.url))
const out = join(root, 'out')
process.chdir(root)
const index = JSON.parse(await readFile(indexPath, 'utf8'))

await mkdir(out, { recursive: true })
const temp = await mkdtemp(join(out, 'storybook-inventory-'))
try {
  const bundle = join(temp, 'inventory.mjs')
  await build({
    absWorkingDir: root,
    entryPoints: ['tests/e2e/helpers/storybook-inventory.ts'],
    outfile: bundle,
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external'
  })
  const { assertLiveStoryInventory, assertNativeRouteInventory } = await import(
    pathToFileURL(bundle).href
  )
  await assertLiveStoryInventory(index)
  await assertNativeRouteInventory()
} finally {
  await rm(temp, { recursive: true, force: true })
}
