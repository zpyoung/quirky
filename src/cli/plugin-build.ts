import { tmpdir } from 'node:os'
import { existsSync, unwatchFile, watch, watchFile, type Stats } from 'node:fs'
import { cp, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import type { build as bundle } from 'esbuild'
import {
  copyPluginFileModes,
  hashPluginTree,
  MAX_PLUGIN_TOTAL_BYTES
} from '../main/plugins/plugin-content-hash'
import { buildPluginChatViews } from './plugin-chat-view-build'
import { writePluginFileAtomically } from '../main/plugins/plugin-atomic-file-write'
import {
  PLUGIN_PANEL_ENTRY_MAX_BYTES,
  readContainedPluginArtifactText,
  resolveContainedPluginArtifact,
  validateDeclaredPluginArtifacts
} from '../main/plugins/plugin-artifact-validation'
import {
  isSafePluginId,
  pluginManifestSchema,
  qualifiedPluginKey,
  type PluginManifest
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
  const lockTemplate = join(root, 'sdk', 'scaffold-lock.json')
  const lock = (await readFile(lockTemplate, 'utf8')).replaceAll('__PLUGIN_ID__', id)
  await writeFile(join(root, 'package-lock.json'), lock)
  await rm(lockTemplate)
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
    devDependencies: JSON.parse(lock).packages[''].devDependencies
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
  await writeFile(join(root, 'src', 'ui', 'theme.css'), '@import "@quirky/plugin-sdk/panel.css";\n')
  await writeFile(
    join(root, 'src', 'ui', 'home.html'),
    `<!-- quirky:inline theme.css -->
<main class="quirky-panel">
  <h1 id="title" aria-live="polite">Loading…</h1>
</main>
<script>
window.quirky.commands.invoke('hello').then(text => {
  document.getElementById('title').textContent = text
})
</script>
`
  )
  const validator = await lstat(join(root, 'sdk', 'manifest.js')).catch(() => null)
  const schemaTest = validator?.isFile()
    ? `
import {readFile} from 'node:fs/promises'
import {parsePluginManifest} from '@quirky/plugin-sdk/manifest'
test('manifest',async()=>{
  const source=await readFile(new URL('./quirky-plugin.json',import.meta.url),'utf8')
  const raw=JSON.parse(source.replace('__FIRST_V2_HOST__','1.0.0'))
  const parsed=parsePluginManifest(raw)
  assert.equal(parsed.ok,true,parsed.error)
  assert.equal(parsePluginManifest({...raw,pluginApi:99}).ok,false)
})
`
    : ''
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
${schemaTest}`
  )
  await writeFile(join(root, '.gitignore'), 'node_modules/\n.quirky/\n')
  await writeFile(
    join(root, 'README.md'),
    'Use Node 24. Run npm ci --ignore-scripts and npm test, then quirky plugin dev. Link this project in Settings → Plugins → Development and review the folder. Run quirky plugin pack to print the release directory. Publish only its contents.\n'
  )
  return root
}

async function inlinePanel(root: string, source: string, build: typeof bundle) {
  const html = await readContainedPluginArtifactText(root, source, PLUGIN_PANEL_ENTRY_MAX_BYTES)
  const marker = /<!--\s*quirky:inline\s+([\w./-]+)\s*-->/g
  let result = ''
  let start = 0
  for (const match of html.matchAll(marker)) {
    const name = match[1]!
    if (!/^(?:[\w-]+\/)*[\w.-]+\.(?:css|js|ts)$/.test(name)) {
      throw new Error('Expected a relative panel stylesheet or script')
    }
    const style = name.endsWith('.css')
    const tag = style ? 'style' : 'script'
    const bundle = await build({
      absWorkingDir: resolve(root),
      entryPoints: [join(dirname(resolve(root, source)), name)],
      bundle: true,
      platform: 'browser',
      format: 'iife',
      write: false,
      metafile: true,
      loader: { '.png': 'dataurl', '.svg': 'dataurl', '.woff2': 'dataurl' }
    })
    for (const file of Object.keys(bundle.metafile.inputs)) {
      if (
        !file.startsWith('src/') &&
        !file.startsWith('sdk/') &&
        !file.startsWith('node_modules/')
      ) {
        throw new Error('Panel import outside the project')
      }
    }
    const output = bundle.outputFiles[0]?.text
    if (!output || bundle.outputFiles.length !== 1 || output.toLowerCase().includes(`</${tag}`)) {
      throw new Error('Expected a single inline panel asset')
    }
    result += `${html.slice(start, match.index)}<${tag}>${output}</${tag}>`
    start = match.index + match[0].length
  }
  return result + html.slice(start)
}

/** Files a release carries as the project has them: icons and programs the plugin bundles. */
function declaredCopiedFiles(manifest: PluginManifest): Set<string> {
  const harnesses = manifest.contributes.agentHarnesses ?? []
  return new Set(
    [
      manifest.icon,
      ...harnesses.map(({ icon }) => icon),
      ...harnesses.map(({ command }) => (command.startsWith('./') ? command.slice(2) : undefined))
    ].filter((path) => path !== undefined)
  )
}

async function copyDeclaredFiles(root: string, stage: string, manifest: PluginManifest) {
  for (const file of declaredCopiedFiles(manifest)) {
    const source = await resolveContainedPluginArtifact(root, file, MAX_PLUGIN_TOTAL_BYTES)
    await mkdir(dirname(join(stage, file)), { recursive: true })
    await cp(source, join(stage, file))
  }
}

/** A project is built from source when it has a worker, or only declares agents and chat views. */
function isBuildableProject({ pluginApi, main, contributes }: PluginManifest): boolean {
  if (pluginApi !== 2) {
    return false
  }
  return main === undefined
    ? Boolean(contributes.agentHarnesses || contributes.chatViews)
    : main === 'worker.mjs'
}

async function readProjectManifest(root: string, version: string): Promise<PluginManifest> {
  const text = await readFile(join(root, 'quirky-plugin.json'), 'utf8')
  return pluginManifestSchema.parse(JSON.parse(text.replace('__FIRST_V2_HOST__', version)))
}

export async function buildPlugin(root: string, version: string) {
  const manifest = await readProjectManifest(root, version)
  if (!isBuildableProject(manifest)) {
    throw new Error('Expected an API 2 project with main worker.mjs, or with agents or chat views')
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
    // Loaded on first use: a plugin with nothing to bundle needs no esbuild.
    const build: typeof bundle = (options) => {
      const esbuild: { build: typeof bundle } = createRequire(join(root, 'package.json'))('esbuild')
      return esbuild.build(options)
    }
    const entries: { source: string; entry: string }[] = manifest.main
      ? [{ source: 'src/worker.ts', entry: manifest.main }]
      : []
    if (manifest.profileSetup) {
      entries.push({ source: 'src/setup.mjs', entry: manifest.profileSetup })
    }
    for (const { id, extension } of manifest.contributes.agentHarnesses ?? []) {
      if (extension) {
        entries.push({ source: `src/extension/${id}.ts`, entry: extension.entry })
      }
    }
    for (const { source, entry } of entries) {
      const output = await build({
        absWorkingDir: resolve(root),
        entryPoints: [source],
        outfile: join(stage, entry),
        bundle: true,
        platform: 'neutral',
        external: ['node:*'],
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
        throw new Error('Each entry must be a single ESM bundle')
      }
      await mkdir(dirname(join(stage, entry)), { recursive: true })
      await writeFile(join(stage, entry), output.outputFiles[0]!.contents)
    }
    const panelEntries = new Set(
      manifest.contributes.panels.map(({ entry }) => entry.replaceAll('\\', '/'))
    )
    for (const { entry } of manifest.workflowPanels ?? []) {
      panelEntries.add(entry)
    }
    for (const entry of panelEntries) {
      if (!entry.endsWith('.html')) {
        throw new Error('Expected an inline HTML panel')
      }
      const path = join(stage, entry)
      await mkdir(dirname(path), { recursive: true })
      const source = join('src', 'ui', entry)
      if (!(await lstat(join(root, source))).isFile()) {
        throw new Error('Expected a regular HTML file')
      }
      await writeFile(path, await inlinePanel(root, source, build))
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
    await buildPluginChatViews({
      root,
      stage,
      views: manifest.contributes.chatViews ?? [],
      build
    })
    await copyDeclaredFiles(root, stage, manifest)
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
      await copyPluginFileModes(stage, path)
    }
    const marker = { format: 1, pluginKey, hash: tree.hash }
    await writePluginFileAtomically(join(metadata, 'ready.json'), JSON.stringify(marker))
    return { ...marker, path }
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

export async function packPlugin(root: string, version: string) {
  const result = await buildPlugin(root, version)
  const path = await mkdtemp(join(tmpdir(), 'quirky-release-'))
  try {
    await cp(result.path, path, { recursive: true })
    const verified = await hashPluginTree(path)
    if (!verified.ok || verified.hash !== result.hash) {
      throw new Error('Release changed while packaging')
    }
    return { ...result, path }
  } catch (error) {
    await rm(path, { recursive: true, force: true })
    throw error
  }
}

/** Rebuilds on each change to what a build reads, until `stopped` settles. */
export async function watchPlugin(
  root: string,
  version: string,
  stopped = new Promise<unknown>((done) => process.once('SIGINT', done))
) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let chain = Promise.resolve()
  const watched = new Set<string>()
  const changed = (current: Stats, previous: Stats) => {
    // A file that isn't there yet is reported once with nothing changed.
    if (current.ctimeMs !== previous.ctimeMs) {
      schedule()
    }
  }
  // Polled, since a declared file may not exist yet and editors replace files by renaming.
  const watchDeclaredFiles = async () => {
    const manifest = await readProjectManifest(root, version).catch(() => null)
    // An unreadable manifest is one being edited; the files it named stay watched.
    if (!manifest) {
      return
    }
    const files = new Set([...declaredCopiedFiles(manifest)].map((file) => join(root, file)))
    for (const file of watched) {
      if (!files.has(file)) {
        unwatchFile(file, changed)
        watched.delete(file)
      }
    }
    for (const file of files) {
      if (!watched.has(file)) {
        watchFile(file, { interval: 200 }, changed)
        watched.add(file)
      }
    }
  }
  const refresh = () => {
    chain = chain.then(async () => {
      await watchDeclaredFiles()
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
  const sourceDir = join(root, 'src')
  let closeSources = () => {}
  // a watcher stays on the directory it opened, so each arrival or removal of src/ reopens it
  const watchSources = () => {
    closeSources()
    closeSources = () => {}
    try {
      // A plugin that only declares agents has no sources until someone adds them.
      if (existsSync(sourceDir)) {
        const sources = watch(sourceDir, { recursive: true }, schedule)
        sources.on('error', console.error)
        closeSources = () => sources.close()
      }
    } catch (error) {
      console.error(error)
    }
  }
  const project = watch(root, (_, name) => {
    if (name === 'src') {
      watchSources()
    }
    if (name === 'src' || name === 'quirky-plugin.json') {
      schedule()
    }
  })
  watchSources()
  refresh()
  try {
    await stopped
  } finally {
    clearTimeout(timer)
    project.close()
    closeSources()
    await chain
    for (const file of watched) {
      unwatchFile(file, changed)
    }
  }
}
