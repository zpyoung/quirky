import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import { parseAst } from 'vite'
import { renderChatHostModulesSource } from '../build-plugins/chat-host-modules.ts'
import { scanChatHostImports } from '../build-plugins/chat-module-boundary.ts'
import { hasBinaryFileExtension } from '../../src/shared/binary-file-extensions.ts'
import { electronViteConfig } from '../../electron.vite.config.ts'
import { ModuleExportResolver } from '../../src/main/local-modules/module-resolution.ts'
import {
  isSafeLocalModuleId,
  LOCAL_MODULE_ABI,
  LOCAL_MODULE_ORIGIN,
  LocalModuleGraphSchema
} from '../../src/shared/local-modules/artifacts.ts'
import { LOCAL_MODULE_SERVICE_MODULE_IDS } from '../../src/shared/local-modules/services.ts'
import { createModuleCompilePool } from './module-compile-pool.mjs'
import { compileStyleModule, createInstalledStylePlugin } from './styles.mjs'
import {
  BOOT_FACTORIES_FILE,
  BOOT_PROVIDERS_SPECIFIER,
  bootNativeRegistration,
  bootProviderRequests,
  analyzeBoot,
  bootRegistration,
  compile,
  digest,
  instrument,
  isRendererModule,
  isUrlAsset,
  normalizeAssetKey,
  rendererEntryPreamble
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
const bootModuleId = `\0${BOOT_PROVIDERS_SPECIFIER}`
const chatHostId = 'virtual:quirky-chat-host-modules'
const bootWaveSize = 64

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

const rendererData = /^src\/(?:renderer\/src|shared)\//
// matches the compiler, which exports only the default for JSON above this size
const maxNamedJsonBytes = 10 * 1000
const reservedNames = new Set(
  'arguments await break case catch class const continue debugger default delete do else enum eval export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield undefined NaN Infinity __proto__ __esModule localModuleLifecycle localModuleRequires'.split(
    ' '
  )
)

function identifierNames(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return []
  }
  return Object.keys(value).filter(
    (name) => /^[A-Za-z_$][\w$]*$/.test(name) && !reservedNames.has(name)
  )
}

/**
 * The exports the live compiler gives an overlay of a JSON, CSS Modules, ?raw or ?inline module,
 * so the installed graph records the same helper shape and an unchanged overlay stays a no-op.
 * Returns undefined for sources the compiler routes to a window boot instead.
 */
async function loaderExports(root, id) {
  const split = id.indexOf('?')
  const path = split === -1 ? id : id.slice(0, split)
  const query = split === -1 ? undefined : id.slice(split + 1)
  const file = resolve(root, path)
  if (query !== undefined) {
    const loadable =
      (query === 'raw' && !hasBinaryFileExtension(path)) || (query === 'inline' && isUrlAsset(path))
    return loadable && existsSync(file) ? ['default'] : undefined
  }
  if (!rendererData.test(path) || !existsSync(file)) {
    return undefined
  }
  try {
    if (path.endsWith('.json')) {
      const raw = readFileSync(file, 'utf8')
      const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
      const names =
        Buffer.byteLength(text) > maxNamedJsonBytes ? [] : identifierNames(JSON.parse(text))
      return sortedNames(['default', ...names])
    }
    if (path.endsWith('.module.css')) {
      // an empty design is enough because only the scoped class names matter
      const compiled = await compileStyleModule(id, readFileSync(file, 'utf8'), '')
      return compiled.unsupported
        ? undefined
        : sortedNames(['default', ...identifierNames(Object.fromEntries(compiled.classes))])
    }
  } catch {
    return undefined
  }
  return undefined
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

function explicitExports(info, chunk) {
  // Rolldown lists a bare '*' for a star declaration and escapes literal names starting with '*'.
  const names = []
  for (const name of info.exports) {
    if (name !== '*') {
      names.push(name.startsWith('**') ? name.slice(1) : name)
    }
  }
  if (info.inputFormat === 'cjs') {
    names.push('default', ...(chunk?.modules[info.id]?.renderedExports ?? []))
    if (chunk?.facadeModuleId === info.id) {
      names.push(...chunk.exports)
    }
  }
  return names
}

function exportLinks(code) {
  const imports = new Map()
  const forwards = new Map()
  const localBindings = []
  const body = parseAst(code).body
  const name = (node) => node.name ?? node.value
  const forward = (spec, binding) => {
    if (!forwards.has(spec)) {
      forwards.set(spec, { star: false, bindings: [] })
    }
    const link = forwards.get(spec)
    if (binding) {
      link.bindings.push(binding)
    } else {
      link.star = true
    }
  }
  for (const statement of body) {
    if (statement.type !== 'ImportDeclaration') {
      continue
    }
    for (const item of statement.specifiers) {
      imports.set(item.local.name, {
        spec: statement.source.value,
        imported:
          item.type === 'ImportSpecifier'
            ? name(item.imported)
            : item.type === 'ImportDefaultSpecifier'
              ? 'default'
              : '*'
      })
    }
  }
  for (const statement of body) {
    if (statement.type === 'ExportAllDeclaration') {
      forward(
        statement.source.value,
        statement.exported && { imported: '*', exported: name(statement.exported) }
      )
    } else if (statement.type === 'ExportNamedDeclaration') {
      for (const item of statement.specifiers) {
        const local = name(item.local)
        const exported = name(item.exported)
        const input = statement.source
          ? { spec: statement.source.value, imported: local }
          : imports.get(local)
        if (input) {
          forward(input.spec, { imported: input.imported, exported })
        } else if (local !== exported) {
          localBindings.push({ local, exported })
        }
      }
    } else if (
      statement.type === 'ExportDefaultDeclaration' &&
      (statement.declaration.type === 'FunctionDeclaration' ||
        statement.declaration.type === 'ClassDeclaration') &&
      statement.declaration.id
    ) {
      localBindings.push({ local: statement.declaration.id.name, exported: 'default' })
    }
  }
  return { forwards, localBindings }
}

async function namespaceExports(context, included, rawId) {
  const info = context.getModuleInfo(rawId)
  if (!info) {
    return []
  }
  const names = explicitExports(info, included.get(rawId))
  if (!info.exports.includes('*')) {
    return sortedNames(names)
  }

  // Follow exports in the resolved input graph: neither a barrel nor its forwarding edges
  // need rendered code. Resolve bindings so ambiguous star exports do not become capabilities.
  const entries = new Map()
  const pending = new Set([rawId])
  const candidates = new Set(names)
  for (const id of pending) {
    const module = id === rawId ? info : context.getModuleInfo(id)
    if (!module) {
      continue
    }
    const exports = id === rawId ? names : explicitExports(module, included.get(id))
    for (const name of exports) {
      if (name !== 'default') {
        candidates.add(name)
      }
    }
    const imports = []
    let localBindings
    const code = module.inputFormat === 'cjs' ? undefined : module.code
    if (code) {
      const links = exportLinks(code)
      localBindings = links.localBindings
      for (const [spec, { star, bindings }] of links.forwards) {
        const target = await context.resolve(spec, id)
        if (!target || target.external) {
          continue
        }
        pending.add(target.id)
        if (star) {
          imports.push({ key: target.id, reexport: true, names: ['*'] })
        }
        if (bindings.length) {
          imports.push({ key: target.id, reexport: true, bindings })
        }
      }
    }
    entries.set(id, { exports, imports, localBindings })
  }
  const resolver = new ModuleExportResolver(
    (id) => entries.get(id),
    () => undefined
  )
  return sortedNames(
    [...candidates].filter((name) => {
      const resolved = resolver.find({ key: rawId, name })
      return resolved && !('ambiguous' in resolved)
    })
  )
}

export function createLocalModulePlugins(
  sourceRoot,
  { entryPreamble = () => '', backendWorkers = [], bootEntries = [], compileOnThreads = false } = {}
) {
  // Vite resolves build inputs to real paths, including sources beneath a symlinked root.
  const root = realpathSync.native(sourceRoot)
  const transformed = new Map()
  const compiledModules = new Map()
  const providerTokens = new Map()
  const styleEntries = new Map()
  const workerEntries = new Map()
  const bootEntryIds = new Set(bootEntries)
  let styles
  let environment
  let compilePool
  let bootGraph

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

  // The boot walk and the module transform compile the same source, so the result is shared.
  function compileModule(id, source) {
    const preamble = entryPreamble(id)
    const text = preamble + source
    const cached = compiledModules.get(id)
    if (cached?.text === text) {
      return cached.compiled
    }
    const compiled = compileText(id, text).then((result) => {
      if (preamble || id === capabilityBridge || id === chatBridge) {
        result.kind = 'root'
        result.rootReason ??= 'protected host entry requires a renderer reload'
      }
      return result
    })
    compiledModules.set(id, { text, compiled })
    return compiled
  }

  async function compileText(id, text) {
    if (!compileOnThreads) {
      return compile(id, text, environment)
    }
    compilePool ??= createModuleCompilePool(environment)
    return compilePool.compile(id, text)
  }

  async function resolveEdges(context, rawId, compiled) {
    const resolutions = new Map()
    const pending = []
    for (const { spec } of compiled.imports) {
      if (!resolutions.has(spec)) {
        resolutions.set(spec, undefined)
        pending.push(
          context
            .resolve(
              rawId === chatHostId && spec.startsWith('src/') ? resolve(root, spec) : spec,
              rawId
            )
            .then((target) => {
              if (target && !target.external) {
                resolutions.set(spec, { id: target.id, local: localId(root, target.id) })
              }
            })
        )
      }
    }
    await Promise.all(pending)
    const imports = compiled.imports.map((edge) => {
      const key = resolutions.get(edge.spec)?.local
      return key && key !== edge.key ? { ...edge, key } : edge
    })
    return { imports, resolutions }
  }

  async function crawlModule(context, id) {
    const file = id === chatHostId ? id : resolve(root, filePart(id))
    let compiled
    try {
      if (id === chatHostId) {
        // The installed Chat table imports the native store. Link the same table to boot factories instead.
        const imports = await scanChatHostImports(
          root,
          async (spec, importer) => (await context.resolve(spec, importer))?.id ?? null
        )
        compiled = compile(
          'src/renderer/src/chat-host-modules.js',
          renderChatHostModulesSource(imports, ''),
          environment
        )
      } else {
        compiled = await compileModule(id, readFileSync(file, 'utf8'))
      }
    } catch (error) {
      if (id === chatHostId) {
        throw error
      }
      return { bootable: false, targets: [] }
    }
    const { imports, resolutions } = await resolveEdges(context, file, compiled)
    const targets = []
    const staticTargets = []
    const lazy = new Map()
    for (const edge of imports) {
      const { spec, key } = edge
      const target = resolutions.get(spec)
      if (key === chatHostId || (target?.local && isRendererModule(key))) {
        targets.push(key)
        if (!edge.lazy) {
          staticTargets.push(key)
        }
      } else if (edge.lazy && target) {
        lazy.set(key, target.local ? target.id : spec)
      }
    }
    const record = {
      file,
      lazy,
      bootable: false,
      targets,
      staticTargets,
      registration: bootNativeRegistration(id, imports)
    }
    if (!compiled.bootable) {
      return record
    }
    const requests = new Map()
    for (const [key, { spec, names }] of bootProviderRequests(compiled, imports)) {
      if (key === chatHostId) {
        continue
      }
      const target = resolutions.get(spec)
      // a relative specifier only resolves from the importing file, so the boot module needs the path
      const specifier = /^[./]/.test(spec) ? target?.id : spec
      if (!specifier || specifier.startsWith('\0')) {
        return record
      }
      requests.set(key, { specifier, names })
    }
    try {
      return {
        ...record,
        bootable: true,
        requests,
        registration: bootRegistration(id, compiled, imports)
      }
    } catch {
      return record
    }
  }

  async function crawlBoot(context) {
    const modules = new Map()
    const seen = new Set(bootEntries)
    const queue = [...bootEntries]
    while (queue.length) {
      await Promise.all(
        queue.splice(0, bootWaveSize).map(async (id) => {
          const record = await crawlModule(context, id)
          modules.set(id, record)
          for (const target of record.targets) {
            if (!seen.has(target)) {
              seen.add(target)
              queue.push(target)
            }
          }
        })
      )
    }
    return analyzeBoot(modules)
  }

  const graphPlugin = {
    name: 'quirky-local-module-graph',
    enforce: 'pre',
    configResolved(config) {
      environment = { env: config.env, define: config.define }
    },
    resolveId(source) {
      return source === BOOT_PROVIDERS_SPECIFIER ? bootModuleId : undefined
    },
    async load(id) {
      if (id === bootModuleId) {
        bootGraph ??= crawlBoot(this)
        return (await bootGraph).providers
      }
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
      const compiled = await compileModule(id, source)
      const { imports, resolutions } = await resolveEdges(this, rawId, compiled)
      const providers = []
      const code = instrument(
        id,
        { ...compiled, imports },
        ({ spec, key, names }) => {
          const target = resolutions.get(spec)
          if (target && !target.local) {
            providers.push({ key, names, targetId: target.id })
          }
        },
        (spec) => {
          const target = resolutions.get(spec)
          if (!target) {
            return
          }
          let token = providerTokens.get(target.id)
          if (token === undefined) {
            // Keep identity exact without baking absolute build-machine paths into the bundle.
            const identity = isAbsolute(target.id)
              ? `file:${relative(root, target.id)}`
              : `plugin:${target.id}`
            token = digest(identity)
            providerTokens.set(target.id, token)
          }
          return token
        }
      )
      transformed.set(rawId, {
        entry: {
          id,
          digest: digest(source),
          exports: compiled.exports,
          kind: compiled.kind,
          annotated: compiled.annotated,
          compilerOutput: Boolean(
            compiled.annotated && compiled.code.includes('react/compiler-runtime')
          ),
          requires: compiled.requires,
          localBindings: compiled.localBindings,
          ...(compiled.kind === 'root' && compiled.rootReason
            ? { reason: compiled.rootReason, line: compiled.line }
            : {}),
          families: compiled.families
        },
        imports,
        resolutions,
        providers
      })
      // keeps the boot module in the graph without evaluating it on the installed path
      return bootEntryIds.has(id)
        ? `${code}\n;globalThis.__quirkyLocalModules.provideBoot(()=>import(${JSON.stringify(BOOT_PROVIDERS_SPECIFIER)}));`
        : code
    },
    async buildEnd() {
      await compilePool?.close()
      compilePool = undefined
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
        const linkedPackages = new Map()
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
          if (!id) {
            continue
          }
          const loaded = await loaderExports(root, id)
          if (loaded) {
            modules.set(id, installedEntry(root, id, 'helper', [], loaded, chunk.fileName))
            continue
          }
          if (modules.get(id)?.kind === 'style') {
            continue
          }
          const source = transformed.get(rawId)
          if (source) {
            modules.set(id, { ...source.entry, imports: [], chunk: chunk.fileName })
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
          const imports = modules.get(source.entry.id).imports
          for (const edge of source.imports) {
            const target = source.resolutions.get(edge.spec)
            if (modules.has(edge.key)) {
              imports.push(edge)
              continue
            }
            if (target?.local) {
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
            if (target) {
              if (!linkedPackages.has(target.id)) {
                linkedPackages.set(target.id, Boolean(this.getModuleInfo(target.id)))
              }
              if (linkedPackages.get(target.id)) {
                imports.push(edge)
              }
            }
          }
          // The registration is emitted in the importer, not in the resolved package entry.
          // A pure barrel can disappear from every chunk while its live member bindings survive.
          for (const { key, names: provided, targetId } of source.providers) {
            let names = packages.get(key)
            if (!names) {
              names = new Set()
              packages.set(key, names)
            }
            for (const name of provided ?? (await readExports(targetId))) {
              names.add(name)
            }
          }
        }
        for (const id of backendWorkers) {
          modules.set(id, installedEntry(root, id, 'worker', [], ['run']))
        }
        const boot = included.has(bootModuleId) ? await bootGraph : undefined
        if (boot) {
          this.emitFile({ type: 'asset', fileName: BOOT_FACTORIES_FILE, source: boot.factories })
          for (const [id, entry] of modules) {
            if (boot.bootFactories.has(id)) {
              modules.set(id, { ...entry, bootFactory: true })
            }
          }
        }
        compiledModules.clear()
        const graph = LocalModuleGraphSchema.parse({
          abi: LOCAL_MODULE_ABI,
          ...(boot ? { boot: true } : {}),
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
  backendWorkers: [...LOCAL_MODULE_SERVICE_MODULE_IDS],
  compileOnThreads: true,
  bootEntries: [
    'src/renderer/src/main.tsx',
    'src/renderer/src/popout.tsx',
    'src/renderer/src/space.tsx'
  ]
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
    minify: 'oxc',
    cssMinify: false,
    rolldownOptions: {
      ...renderer.build.rollupOptions,
      input: { index, popout, space },
      output: { strictExecutionOrder: true }
    },
    rollupOptions: undefined
  }
}
