import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const projectRoot = resolve(import.meta.dirname, '../..')
const rendererDir = join(projectRoot, 'out/renderer')
const companionDir = join(projectRoot, 'out/local-modules')
const desktopEntries = ['index', 'popout', 'space']
const assetsDir = 'local-assets'
const bootstrapFile = `${assetsDir}/runtime.js`
const htmlBootstrap = '<!-- quirky-local-module-bootstrap -->'

export function skipModuleCompanion(env) {
  if (env.QUIRKY_SKIP_MODULE_COMPANION !== '1') {
    return false
  }
  if (env.CI !== 'true' && env.GITHUB_ACTIONS !== 'true') {
    throw new Error('Skipping the local module companion is only supported for CI stock controls')
  }
  if (env.QUIRKY_MAC_RELEASE === '1') {
    throw new Error('A macOS release requires the local module companion')
  }
  return true
}

function removeCompanion() {
  rmSync(companionDir, { recursive: true, force: true })
  rmSync(join(rendererDir, assetsDir), { recursive: true, force: true })
  for (const name of desktopEntries) {
    rmSync(join(rendererDir, `local-${name}.html`), { force: true })
  }
}

function assetText(asset) {
  if (asset?.type !== 'asset') {
    throw new Error(`Expected a local module build asset, got ${asset?.fileName ?? 'no output'}`)
  }
  return typeof asset.source === 'string'
    ? asset.source
    : Buffer.from(asset.source).toString('utf8')
}

function scriptEntry(html) {
  const match = html.match(/<script\s+type="module"[^>]*\bsrc="\.\/([^"]+)"/)
  if (!match) {
    throw new Error('Missing desktop companion entry script')
  }
  return match[1]
}

export function nativeLoaderScript(entry, output, entryRoots, modules) {
  const pending = [entry]
  const chunks = new Set()
  for (const fileName of pending) {
    if (chunks.has(fileName)) {
      continue
    }
    if (fileName !== entry && entryRoots.has(fileName)) {
      throw new Error(`Desktop companion entry ${entry} loads another root: ${fileName}`)
    }
    const chunk = output.get(fileName)
    if (chunk?.type !== 'chunk' || !fileName.startsWith(`${assetsDir}/`)) {
      throw new Error(`Missing desktop companion chunk: ${fileName}`)
    }
    chunks.add(fileName)
    pending.push(...chunk.imports, ...chunk.dynamicImports)
  }

  const idsByChunk = new Map()
  const assets = []
  for (const { id, chunk, kind } of Object.values(modules)) {
    if (
      kind === 'asset' &&
      chunk?.startsWith(`${assetsDir}/`) &&
      output.get(chunk)?.type === 'asset'
    ) {
      assets.push([id, `./${chunk}`])
    }
    if (!chunks.has(chunk) || kind === 'style' || kind === 'asset' || kind === 'worker') {
      continue
    }
    let ids = idsByChunk.get(chunk)
    if (!ids) {
      ids = []
      idsByChunk.set(chunk, ids)
    }
    ids.push(id)
  }
  return `(() => {
const runtime = globalThis.__quirkyLocalModules;
for (const [id, path] of ${JSON.stringify(assets)}) {
  let namespace;
  runtime.provide(id, () => namespace ??= { default: new URL(path, document.baseURI).href });
}
${[...idsByChunk]
  .map(([chunk, ids], number) => {
    const spec = `./${chunk.slice(assetsDir.length + 1)}`
    return `const load${number} = () => import(${JSON.stringify(spec)});
for (const id of ${JSON.stringify(ids)}) { runtime.provideLoader(id, load${number}); }`
  })
  .join('\n')}
})();\n`
}

export function desktopCompanionHtml(html, loader) {
  if (!html.includes(htmlBootstrap)) {
    throw new Error('Missing desktop companion bootstrap position')
  }
  return html.replace(
    htmlBootstrap,
    `<script src="./${bootstrapFile}"></script>\n    <script src="./${loader}"></script>`
  )
}

function minifyClassicScript(minify, fileName, source) {
  const { code, errors } = minify(fileName, source, {
    module: false,
    compress: { target: 'es2022' },
    codegen: { legalComments: 'inline' }
  })
  if (errors.length) {
    throw new Error(`${fileName}: ${errors.map(({ message }) => message).join('\n')}`)
  }
  return code
}

async function bundleRuntime(styleCoverage) {
  const { build } = await import('esbuild')
  const refreshPath = join(
    dirname(fileURLToPath(import.meta.resolve('@vitejs/plugin-react'))),
    'refresh-runtime.js'
  )
  const { outputFiles } = await build({
    stdin: {
      contents: `${readFileSync(refreshPath, 'utf8')}
import { startLocalModules } from './runtime.js';
import { installStyleCoverage } from './style-runtime.js';
installStyleCoverage(${JSON.stringify(styleCoverage)});
startLocalModules({
  register, injectIntoGlobalHook, createSignatureFunctionForTransform, performReactRefresh,
  count: () => allFamiliesByID.size
});`,
      resolveDir: import.meta.dirname,
      sourcefile: 'local-module-bootstrap.js'
    },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022'
  })
  return outputFiles[0].text
}

async function buildCompanion(mode) {
  const { build, minifySync } = await import('vite')
  let transformOptions
  const result = await build({
    configFile: join(import.meta.dirname, 'lab.config.mjs'),
    mode,
    plugins: [
      {
        name: 'quirky-local-module-compiler-options',
        configResolved(config) {
          transformOptions = { env: config.env, define: config.define }
        }
      }
    ]
  })
  const output = new Map(result.output.map((file) => [file.fileName, file]))
  const graphText = assetText(output.get('graph.json'))
  const stylesText = assetText(output.get('styles.json'))
  const installedStyles = JSON.parse(stylesText)
  const graph = JSON.parse(graphText)
  const htmlByEntry = new Map(
    desktopEntries.map((name) => [name, assetText(output.get(`${name}.html`))])
  )
  const roots = new Set([...htmlByEntry.values()].map(scriptEntry))
  const pages = [...htmlByEntry].map(([name, html]) => {
    const loader = `${assetsDir}/${name}-loaders.js`
    return {
      name,
      html: desktopCompanionHtml(html, loader),
      loader,
      loaderCode: minifyClassicScript(
        minifySync,
        loader,
        nativeLoaderScript(scriptEntry(html), output, roots, graph.modules)
      )
    }
  })

  const { styleModuleIds } = await import('./style-assets.mjs')
  const styleCoverage = Object.fromEntries(
    Object.entries(installedStyles.sheets).map(([path, body]) => [path, [...styleModuleIds(body)]])
  )
  const runtime = minifyClassicScript(minifySync, bootstrapFile, await bundleRuntime(styleCoverage))
  const { createStyleDesign } = await import('./styles.mjs')
  const { buildCompiler } = await import('./package-compiler.mjs')
  mkdirSync(companionDir, { recursive: true })
  await buildCompiler({
    ...transformOptions,
    designCss: await createStyleDesign(projectRoot, Object.keys(installedStyles.styles))
  })

  mkdirSync(join(rendererDir, assetsDir), { recursive: true })
  for (const [name, file] of output) {
    if (name.startsWith(`${assetsDir}/`)) {
      const destination = join(rendererDir, name)
      mkdirSync(dirname(destination), { recursive: true })
      writeFileSync(destination, file.type === 'chunk' ? file.code : file.source)
    }
  }
  writeFileSync(join(rendererDir, bootstrapFile), runtime)
  for (const page of pages) {
    writeFileSync(join(rendererDir, page.loader), page.loaderCode)
    writeFileSync(join(rendererDir, `local-${page.name}.html`), page.html)
  }
  writeFileSync(join(companionDir, 'styles.json'), stylesText)
  writeFileSync(join(companionDir, 'graph.json'), graphText)
  console.log(`Local module companion: ${Object.keys(graph.modules).length} installed modules`)
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { mode: { type: 'string', short: 'm', default: 'production' } },
    strict: false,
    allowPositionals: true
  })
  const skip = skipModuleCompanion(process.env)
  removeCompanion()
  if (!skip) {
    if (!existsSync(join(rendererDir, 'index.html'))) {
      throw new Error('Build the stock desktop renderer before its local module companion')
    }
    await buildCompanion(values.mode)
  }
}
