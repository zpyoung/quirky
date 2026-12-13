import { watch } from 'node:fs'
import { cp, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import type { build as bundle } from 'esbuild'
import { hashPluginTree } from '../main/plugins/plugin-content-hash'
import { writePluginFileAtomically } from '../main/plugins/plugin-atomic-file-write'
import { validateDeclaredPluginArtifacts } from '../main/plugins/plugin-artifact-validation'
import {
  isSafePluginId,
  pluginManifestSchema,
  qualifiedPluginKey
} from '../shared/plugins/plugin-manifest'

export async function createPlugin(cwd: string, id: string, publisher: string) {
  if (!isSafePluginId(id) || !isSafePluginId(publisher)) {
    throw new Error('Expected kebab-case plugin and publisher names')
  }
  const root = join(cwd, id)
  await mkdir(root)
  await mkdir(join(root, 'src', 'ui'), { recursive: true })
  await cp(join(__dirname, '..', 'packages', 'plugin-sdk'), join(root, 'sdk'), {
    recursive: true,
    filter: (path) => !path.endsWith('node_modules')
  })
  const json = (path: string, value: unknown) =>
    writeFile(join(root, path), JSON.stringify(value, null, 2))
  await json('package.json', {
    name: id,
    private: true,
    type: 'module',
    scripts: {
      build: 'quirky plugin pack',
      dev: 'quirky plugin dev',
      test: 'node --test test.mjs'
    },
    devDependencies: { '@quirky/plugin-sdk': 'file:./sdk', esbuild: '0.28.2' }
  })
  await json('quirky-plugin.json', {
    manifestVersion: 1,
    pluginApi: 2,
    id,
    publisher,
    name: id,
    version: '0.1.0',
    engines: { quirky: '>=__FIRST_V2_HOST__' },
    main: 'worker.mjs',
    requires: { commands: 1 },
    capabilities: [{ kind: 'panel:invoke' }],
    contributes: {
      panels: [{ id: 'home', title: id, location: 'main', entry: 'home.html' }],
      commands: [{ id: 'hello', title: 'Hello' }],
      panelCommands: [{ id: 'hello', access: 'read' }]
    }
  })
  await writeFile(
    join(root, 'src', 'worker.ts'),
    `import {definePlugin} from '@quirky/plugin-sdk'
export default definePlugin({
  prepare(registry) {
    registry.command('hello', () => 'Hello from ${publisher}.${id}')
  }
})
`
  )
  await writeFile(
    join(root, 'src', 'ui', 'home.html'),
    `<h1 id="title">Loading…</h1>
<script>
window.quirky.commands.invoke('hello').then(text => {
  document.getElementById('title').textContent = text
})
</script>
`
  )
  await writeFile(
    join(root, 'test.mjs'),
    `import {test} from 'node:test'
import {strict as assert} from 'node:assert'
import {preparePlugin} from '@quirky/plugin-sdk/test'
import plugin from './src/worker.ts'
test('hello',async()=>{
  const invoke=await preparePlugin(plugin,['hello'])
  assert.equal(await invoke('hello',{}),'Hello from ${publisher}.${id}')
})
`
  )
  await writeFile(join(root, '.gitignore'), 'node_modules/\n.quirky/\n')
  await writeFile(
    join(root, 'README.md'),
    'Use Node 24. Run npm install and npm test, then quirky plugin dev. Link this project in Settings → Plugins → Development and review the folder. Run quirky plugin pack to print the release directory. Publish only its contents.\n'
  )
  return root
}

export async function buildPlugin(root: string, version: string) {
  const manifest = pluginManifestSchema.parse(
    JSON.parse(
      (await readFile(join(root, 'quirky-plugin.json'), 'utf8')).replace(
        '__FIRST_V2_HOST__',
        version
      )
    )
  )
  if (manifest.pluginApi !== 2 || manifest.main !== 'worker.mjs') {
    throw new Error('Expected an API 2 project with main worker.mjs')
  }
  const pluginKey = qualifiedPluginKey(manifest)
  const metadata = join(root, '.quirky')
  const builds = join(metadata, 'builds')
  await mkdir(builds, { recursive: true })
  if (!(await lstat(metadata)).isDirectory() || !(await lstat(builds)).isDirectory()) {
    throw new Error('Expected private build directories')
  }
  const stage = await mkdtemp(join(metadata, 'stage-'))
  try {
    const { build }: { build: typeof bundle } = createRequire(join(root, 'package.json'))('esbuild')
    const output = await build({
      absWorkingDir: resolve(root),
      entryPoints: ['src/worker.ts'],
      outfile: join(stage, manifest.main),
      bundle: true,
      platform: 'neutral',
      format: 'esm',
      target: 'es2022',
      metafile: true,
      write: false
    })
    for (const input of Object.keys(output.metafile.inputs)) {
      if (
        (!input.startsWith('src/') &&
          !input.startsWith('node_modules/') &&
          !input.startsWith('sdk/')) ||
        /(^|\/)electron(\/|$)/.test(input)
      ) {
        throw new Error(`Unsupported plugin import ${input}`)
      }
    }
    if (output.outputFiles.length !== 1) {
      throw new Error('The worker must be a single ESM bundle')
    }
    await writeFile(join(stage, manifest.main), output.outputFiles[0]!.contents)
    for (const panel of manifest.contributes.panels) {
      if (!panel.entry.endsWith('.html')) {
        throw new Error('Expected an inline HTML panel')
      }
      const path = join(stage, panel.entry)
      await mkdir(dirname(path), { recursive: true })
      const source = join(root, 'src', 'ui', panel.entry)
      if (!(await lstat(source)).isFile()) {
        throw new Error('Expected a regular HTML file')
      }
      await writeFile(path, await readFile(source))
    }
    // Only package a declared, self-contained Node service. No install or
    // build scripts from the release tree run on the consuming host.
    for (const service of manifest.contributes.services ?? []) {
      const entry = service.args[0]
      if (!entry || !/^services\/[a-z0-9-]+\.cjs$/.test(entry)) {
        continue
      }
      const source = join(root, 'src', entry)
      if (
        !(await lstat(join(root, 'src', 'services'))).isDirectory() ||
        !(await lstat(source)).isFile()
      ) {
        throw new Error('Expected a regular service entry')
      }
      await mkdir(join(stage, 'services'), { recursive: true })
      await writeFile(join(stage, entry), await readFile(source))
    }
    await writeFile(join(stage, 'quirky-plugin.json'), JSON.stringify(manifest, null, 2))
    const valid = await validateDeclaredPluginArtifacts(stage, manifest)
    if (!valid.ok) {
      throw new Error(valid.error)
    }
    const tree = await hashPluginTree(stage)
    if (!tree.ok) {
      throw new Error(tree.error)
    }
    const path = join(builds, tree.hash)
    try {
      await rename(stage, path)
    } catch (error) {
      const existing = await hashPluginTree(path)
      if (!existing.ok || existing.hash !== tree.hash) {
        throw error
      }
    }
    const marker = { format: 1, pluginKey, hash: tree.hash }
    await writePluginFileAtomically(join(metadata, 'ready.json'), JSON.stringify(marker))
    return { ...marker, path }
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

export async function watchPlugin(root: string, version: string) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let chain = Promise.resolve()
  const refresh = () => {
    chain = chain.then(async () => {
      try {
        console.log(await buildPlugin(root, version))
      } catch (error) {
        console.error(error)
      }
    })
  }
  const schedule = () => {
    clearTimeout(timer)
    timer = setTimeout(refresh, 150)
  }
  const watcher = watch(join(root, 'src'), { recursive: true }, schedule)
  const manifest = watch(root, (_, name) => {
    if (name === 'quirky-plugin.json') {
      schedule()
    }
  })
  refresh()
  try {
    await new Promise<void>((resolveStop) => process.once('SIGINT', resolveStop))
  } finally {
    clearTimeout(timer)
    watcher.close()
    manifest.close()
    await chain
  }
}
