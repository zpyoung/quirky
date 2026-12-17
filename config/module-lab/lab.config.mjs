import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import { parseAst } from 'vite'
import { electronViteConfig } from '../../electron.vite.config.ts'
import {
  isSafeLocalModuleId,
  LOCAL_MODULE_ABI,
  LOCAL_MODULE_FONT_WORKER_ID,
  LOCAL_MODULE_ORIGIN,
  LocalModuleGraphSchema
} from '../../src/shared/local-modules/artifacts.ts'
import { createInstalledStylePlugin } from './styles.mjs'
import {
  compile,
  digest,
  fullPackageProvider,
  instrument,
  isRendererModule,
  isUrlAsset,
  normalizeAssetKey
} from './transform.mjs'

const projectRoot = resolve(import.meta.dirname, '../..')
const renderer = electronViteConfig.renderer
const reactStack = /\/node_modules\/(?:react|react-dom|scheduler)\//
const sourceTree = /^(?:src\/(?:renderer\/src|shared|main)\/|resources\/)/
const policyMeta = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"\s*\/?>/i
const imageSources =
  "'self' data: blob: http: https: file: quirky-media: quirky-preview: quirky-jira-image:"
const signedChatOrigin = 'quirky-chat-release://release'
const chatBridge = 'src/renderer/src/components/chat-plugin/ChatReleaseControllerBridge.tsx'
const capabilityBridge = 'src/renderer/src/lib/local-modules-capabilities.ts'

function filePart(id) {
  return id.split('?', 1)[0]
}

function localId(root, rawId) {
  if (!isAbsolute(rawId)) {
    return undefined
  }
  const id = normalizeAssetKey(relative(root, rawId))
  return sourceTree.test(id) && isSafeLocalModuleId(id) ? id : undefined
}

function companionPolicy(html) {
  const original = html.match(policyMeta)?.[1]
  const directives = new Map()
  for (const directive of original?.split(';') ?? []) {
    const [name, ...sources] = directive.trim().split(/\s+/)
    if (name) {
      directives.set(name, sources.join(' '))
    }
  }
  const images = directives.get('img-src') ?? imageSources
  directives.set('img-src', `${images} ${LOCAL_MODULE_ORIGIN}`)
  directives.set(
    'script-src',
    `'self' 'wasm-unsafe-eval' ${signedChatOrigin} ${LOCAL_MODULE_ORIGIN}`
  )
  directives.set('style-src', `'self' 'unsafe-inline' ${signedChatOrigin} ${LOCAL_MODULE_ORIGIN}`)
  directives.set('font-src', `'self' data: blob: ${LOCAL_MODULE_ORIGIN}`)
  directives.set('worker-src', "'self' blob:")
  directives.set('object-src', "'none'")
  directives.set('base-uri', "'none'")
  const policy = [...directives].map(([name, sources]) => `${name} ${sources}`).join('; ')
  return html
    .replace(policyMeta, '')
    .replace(
      '<head>',
      `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />\n    <!-- quirky-local-module-bootstrap -->`
    )
}

function sortedNames(names) {
  return [...new Set(names)].filter((name) => name !== '*' && name !== '__esModule').sort()
}

function installedEntry(root, id, kind, imports, exports, chunk) {
  return {
    id,
    digest: digest(readFileSync(resolve(root, filePart(id)))),
    imports,
    exports,
    kind,
    chunk
  }
}

function includedModules(bundle) {
  const included = new Map()
  for (const chunk of Object.values(bundle)) {
    if (chunk.type === 'chunk') {
      for (const id of chunk.moduleIds) {
        included.set(id, chunk)
      }
    }
  }
  return included
}

async function namespaceExports(context, included, rawId, seen = new Set()) {
  const info = context.getModuleInfo(rawId)
  if (!info || seen.has(rawId)) {
    return []
  }
  seen.add(rawId)
  const chunk = included.get(rawId)
  const names = new Set(info.exports)
  if (info.inputFormat === 'cjs') {
    names.add('default')
  }
  for (const name of chunk?.modules[rawId]?.renderedExports ?? []) {
    names.add(name)
  }
  if (chunk?.facadeModuleId === rawId) {
    for (const name of chunk.exports) {
      names.add(name)
    }
  }
  if (info.code && /\bexport\s*\*/.test(info.code)) {
    for (const statement of parseAst(info.code).body) {
      if (statement.type !== 'ExportAllDeclaration' || statement.exported) {
        continue
      }
      const resolved = await context.resolve(statement.source.value, rawId)
      if (resolved && included.has(resolved.id)) {
        for (const name of await namespaceExports(context, included, resolved.id, seen)) {
          if (name !== 'default') {
            names.add(name)
          }
        }
      }
    }
  }
  seen.delete(rawId)
  return sortedNames(names)
}

function rendererEntryPreamble(id) {
  if (!/^src\/renderer\/src\/(?:main|popout|space)\.tsx$/.test(id)) {
    return ''
  }
  const index = id === 'src/renderer/src/main.tsx'
  const chat = index
    ? `import {installLocalChatGate as __quirkyInstallChatGate} from './components/chat-plugin/ChatReleaseControllerBridge';\n`
    : ''
  return `import {installLocalModuleCapabilities as __quirkyInstallCapabilities} from './lib/local-modules-capabilities';
import * as __quirkyCompilerRuntime from 'react/compiler-runtime';
${chat}globalThis.__quirkyLocalModules.provide('react/compiler-runtime', () => __quirkyCompilerRuntime);
window.addEventListener('pagehide', __quirkyInstallCapabilities(globalThis.__quirkyLocalModules${index ? ', __quirkyInstallChatGate' : ''}), { once: true });
`
}

export function createLocalModulePlugins(
  sourceRoot,
  { entryPreamble = () => '', backendWorkers = [] } = {}
) {
  // Vite resolves build inputs to real paths, including sources beneath a symlinked root.
  const root = realpathSync.native(sourceRoot)
  const transformed = new Map()
  const styleEntries = new Map()
  const workerEntries = new Map()
  let styles
  let environment

  // Workers keep the stock transform pipeline and never receive the renderer runtime.
  const workerPlugin = () => ({
    name: 'quirky-local-module-worker-graph',
    generateBundle(_options, bundle) {
      const included = includedModules(bundle)
      for (const [rawId, chunk] of included) {
        const id = localId(root, filePart(rawId))
        if (!id) {
          continue
        }
        const info = this.getModuleInfo(rawId)
        const edges = (ids, lazy) =>
          ids.flatMap((dep) => {
            const key = localId(root, filePart(dep))
            return key && included.has(dep) ? [{ spec: key, key, names: [], lazy }] : []
          })
        let entries = workerEntries.get(chunk.fileName)
        if (!entries) {
          entries = []
          workerEntries.set(chunk.fileName, entries)
        }
        entries.push(
          installedEntry(
            root,
            id,
            'root',
            [...edges(info.importedIds, false), ...edges(info.dynamicallyImportedIds, true)],
            sortedNames(info.exports),
            chunk.fileName
          )
        )
      }
    }
  })

  const graphPlugin = {
    name: 'quirky-local-module-graph',
    enforce: 'pre',
    configResolved(config) {
      environment = { env: config.env, define: config.define }
    },
    async transform(source, rawId) {
      if (reactStack.test(rawId)) {
        // Only the development reconciler exposes the Refresh hooks.
        return source.replaceAll('process.env.NODE_ENV', '"development"')
      }
      const id = localId(root, rawId)
      if (!id || !isRendererModule(id)) {
        return
      }
      const preamble = entryPreamble(id)
      const compiled = compile(id, preamble + source, environment)
      if (preamble || id === capabilityBridge || id === chatBridge) {
        compiled.kind = 'root'
      }
      const resolved = await Promise.all(
        compiled.imports.map(async (edge) => {
          const target = await this.resolve(edge.spec, rawId)
          return {
            edge: { ...edge, key: (target && localId(root, target.id)) || edge.key },
            target
          }
        })
      )
      const imports = resolved.map(({ edge }) => edge)
      transformed.set(rawId, {
        id,
        digest: digest(source),
        imports: resolved,
        exports: compiled.exports,
        kind: compiled.kind,
        annotated: compiled.annotated,
        compilerOutput: Boolean(
          compiled.annotated && compiled.code.includes('react/compiler-runtime')
        ),
        requires: compiled.requires,
        localBindings: compiled.localBindings
      })
      return instrument(id, { ...compiled, imports })
    },
    transformIndexHtml: {
      order: 'post',
      handler: companionPolicy
    },
    generateBundle: {
      order: 'post',
      async handler(_options, bundle) {
        const included = includedModules(bundle)
        const modules = new Map()
        const packages = new Map()
        const namespaces = new Map()
        const readExports = (id) => {
          let names = namespaces.get(id)
          if (!names) {
            names = namespaceExports(this, included, id)
            namespaces.set(id, names)
          }
          return names
        }
        if (!styles) {
          this.error('Missing installed style manifest for the local module companion')
        }
        for (const [id, entry] of styleEntries) {
          if (entry.kind === 'asset' ? bundle[entry.chunk] : Object.hasOwn(styles.styles, id)) {
            modules.set(id, entry)
          }
        }
        for (const [path, entries] of workerEntries) {
          if (bundle[path]) {
            for (const entry of entries) {
              modules.set(entry.id, entry)
            }
          }
        }
        for (const [rawId, chunk] of included) {
          const id = localId(root, rawId)
          if (!id || modules.get(id)?.kind === 'style') {
            continue
          }
          const source = transformed.get(rawId)
          if (source) {
            modules.set(id, { ...source, imports: [], chunk: chunk.fileName })
          } else {
            const kind = !id.includes('?') && isUrlAsset(id) ? 'asset' : 'root'
            const asset = modules.get(id)
            modules.set(
              id,
              installedEntry(
                root,
                id,
                kind,
                [],
                await readExports(rawId),
                asset?.chunk ?? chunk.fileName
              )
            )
          }
        }
        for (const output of Object.values(bundle)) {
          if (output.type !== 'asset' || !output.fileName.startsWith('local-assets/')) {
            continue
          }
          for (const original of output.originalFileNames) {
            for (const file of [resolve(root, 'src/renderer', original), resolve(root, original)]) {
              const id = localId(root, file)
              if (id && isUrlAsset(id) && existsSync(file)) {
                const entry = modules.get(id)
                modules.set(
                  id,
                  entry
                    ? { ...entry, chunk: output.fileName }
                    : installedEntry(root, id, 'asset', [], ['default'], output.fileName)
                )
                break
              }
            }
          }
        }
        for (const [rawId, source] of transformed) {
          if (!included.has(rawId)) {
            continue
          }
          const imports = modules.get(source.id).imports
          for (const { edge, target } of source.imports) {
            if (modules.has(edge.key)) {
              imports.push(edge)
              continue
            }
            if (target && localId(root, target.id)) {
              const worker = modules.get(filePart(edge.key))
              if (
                !modules.has(edge.key) &&
                edge.key.includes('?worker') &&
                worker?.kind === 'root'
              ) {
                modules.set(edge.key, { ...worker, id: edge.key, exports: ['default'] })
              }
              if (modules.has(edge.key)) {
                imports.push(edge)
              }
              continue
            }
            if (!target || target.external || !included.has(target.id)) {
              continue
            }
            imports.push(edge)
            let names = packages.get(edge.key)
            if (!names) {
              names = new Set()
              packages.set(edge.key, names)
            }
            for (const name of edge.names) {
              names.add(name)
            }
            if (edge.lazy || edge.names.includes('*') || fullPackageProvider(edge.key)) {
              for (const name of await readExports(target.id)) {
                names.add(name)
              }
            }
          }
        }
        for (const id of backendWorkers) {
          modules.set(id, installedEntry(root, id, 'worker', [], ['run']))
        }
        const graph = LocalModuleGraphSchema.parse({
          abi: LOCAL_MODULE_ABI,
          modules: Object.fromEntries([...modules].sort(([a], [b]) => a.localeCompare(b))),
          packages: Object.fromEntries(
            [...packages]
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([id, names]) => [id, sortedNames(names)])
          )
        })
        this.emitFile({ type: 'asset', fileName: 'graph.json', source: JSON.stringify(graph) })
        this.emitFile({ type: 'asset', fileName: 'styles.json', source: JSON.stringify(styles) })
      }
    }
  }

  return {
    plugins: [
      graphPlugin,
      {
        name: 'quirky-local-module-json-provider',
        enforce: 'post',
        transform(source, rawId) {
          const id = localId(root, rawId)
          if (id?.endsWith('.json')) {
            const quoted = JSON.stringify(id)
            return `${source}\nimport * as __quirkyData from ${JSON.stringify(rawId)};
globalThis.__quirkyLocalModules.provide(${quoted}, () => __quirkyData);
globalThis.__quirkyLocalModules.loaded(${quoted});`
          }
        }
      },
      createInstalledStylePlugin({
        root,
        onEntry: (entry) => styleEntries.set(entry.id, entry),
        onStyles: (manifest) => {
          styles = manifest
        }
      })
    ],
    workerPlugin
  }
}

const companion = createLocalModulePlugins(projectRoot, {
  entryPreamble: rendererEntryPreamble,
  backendWorkers: [LOCAL_MODULE_FONT_WORKER_ID]
})
const { index, popout, space } = renderer.build.rollupOptions.input
const stockPlugins = renderer.plugins
  .flat()
  .filter(
    (plugin) =>
      !plugin.name?.startsWith('vite:react') &&
      !plugin.name?.startsWith('@vitejs/plugin-react') &&
      !plugin.name?.startsWith('@tailwindcss/vite')
  )

export default {
  ...renderer,
  root: resolve(projectRoot, 'src/renderer'),
  envDir: projectRoot,
  envPrefix: ['RENDERER_VITE_', 'VITE_'],
  base: './',
  publicDir: false,
  resolve: { ...renderer.resolve, dedupe: ['react', 'react-dom'] },
  plugins: [...companion.plugins, tailwindcss({ optimize: false }), ...stockPlugins],
  worker: { ...renderer.worker, plugins: () => [companion.workerPlugin()] },
  build: {
    ...renderer.build,
    target: 'es2022',
    outDir: resolve(projectRoot, 'out/renderer'),
    write: false,
    emptyOutDir: false,
    manifest: false,
    assetsDir: 'local-assets',
    assetsInlineLimit: 0,
    minify: false,
    cssMinify: false,
    rolldownOptions: {
      ...renderer.build.rollupOptions,
      input: { index, popout, space },
      output: { strictExecutionOrder: true }
    },
    rollupOptions: undefined
  }
}
