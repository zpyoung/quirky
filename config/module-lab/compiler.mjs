import { parentPort, workerData } from 'node:worker_threads'
import ts from 'typescript-api'
import { hasBinaryFileExtension } from '../../src/shared/binary-file-extensions.ts'
import {
  LOCAL_MODULE_ABI,
  LocalModuleBuildInputSchema,
  LocalModuleCompiledEntrySchema
} from '../../src/shared/local-modules/artifacts.ts'
import { LOCAL_MODULE_SERVICE_MODULE_IDS } from '../../src/shared/local-modules/services.ts'
import {
  compile,
  digest,
  factoryLinkArguments,
  factorySource,
  isUrlAsset,
  rendererEntryPreamble
} from './transform.mjs'
import { nameAllocator } from './factory.mjs'
import { compileStyle, compileStyleModule, compileUtilities } from './styles.mjs'

const SCRIPT = /\.(?:[cm]?[jt]s|[jt]sx)$/
const NON_RUNTIME = /(?:\.d\.[cm]?ts|\.(?:test|spec)\.[cm]?[jt]sx?)$/
const SOURCE_TREE =
  /^(?:(?:src\/(?:renderer\/src|shared|main|preload|cli)|mobile\/(?:app|src|modules)|native|resources)\/|(?:package\.json|pnpm-lock\.yaml)$)/
const BASE64 = /^[a-z0-9+/]*={0,2}$/i
const RENDERER_DATA = /^src\/(?:renderer\/src|shared)\//
const DATA_SOURCE_ID = 'src/renderer/src/local-module-data.ts'
// matches the installed build, which exports only the default for JSON above this size
const MAX_NAMED_JSON_BYTES = 10 * 1000
const RESERVED_NAMES = new Set(
  'arguments await break case catch class const continue debugger default delete do else enum eval export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield undefined NaN Infinity __proto__ __esModule localModuleLifecycle localModuleRequires'.split(
    ' '
  )
)
const MIME_TYPES = {
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  bmp: 'image/bmp',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  mp4: 'video/mp4',
  webm: 'video/webm',
  pdf: 'application/pdf',
  txt: 'text/plain'
}
const MAX_SOURCE_FILES = 4096
const MAX_SOURCE_BYTES = 16 * 1024 * 1024
const MAX_BUILD_SOURCE_BYTES = 64 * 1024 * 1024
const MAX_BUILD_ARTIFACT_BYTES = 128 * 1024 * 1024
const MAX_CACHE_ENTRIES = 512
const MAX_CACHE_BYTES = 32 * 1024 * 1024

function sourceBytes(source, binary) {
  if (!binary) {
    if (!source.isWellFormed() || source.includes('\0')) {
      throw new Error('Expected UTF-8 source without NUL bytes.')
    }
    return Buffer.byteLength(source)
  }
  const end = source.length
  const padding = source.endsWith('==') ? 2 : source.endsWith('=') ? 1 : 0
  if (
    end % 4 !== 0 ||
    !BASE64.test(source) ||
    (padding === 2 && !'AQgw'.includes(source[end - 3])) ||
    (padding === 1 && !'AEIMQUYcgkosw048'.includes(source[end - 2]))
  ) {
    throw new Error('Expected canonical base64 for binary source.')
  }
  return (end / 4) * 3 - padding
}

function workerRuntimeImport(node) {
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause
    return (
      !clause?.isTypeOnly &&
      !(
        clause &&
        !clause.name &&
        clause.namedBindings &&
        ts.isNamedImports(clause.namedBindings) &&
        clause.namedBindings.elements.length > 0 &&
        clause.namedBindings.elements.every((item) => item.isTypeOnly)
      )
    )
  }
  return (
    (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly) ||
    (ts.isExportDeclaration(node) &&
      !node.isTypeOnly &&
      node.moduleSpecifier &&
      !(
        node.exportClause &&
        ts.isNamedExports(node.exportClause) &&
        node.exportClause.elements.length > 0 &&
        node.exportClause.elements.every((item) => item.isTypeOnly)
      ))
  )
}

function workerSourceError(file) {
  function check(node, inFunction) {
    if (ts.isTypeNode(node)) {
      return undefined
    }
    if (
      workerRuntimeImport(node) ||
      node.kind === ts.SyntaxKind.ImportKeyword ||
      ts.isMetaProperty(node) ||
      (ts.isIdentifier(node) && /^(?:require|module|exports|getBuiltinModule)$/.test(node.text))
    ) {
      return 'Routable workers must be standalone and cannot load runtime dependencies.'
    }
    if (
      !inFunction &&
      (ts.isAwaitExpression(node) || (ts.isForOfStatement(node) && node.awaitModifier))
    ) {
      return 'Routable CommonJS workers cannot use top-level await.'
    }
    return ts.forEachChild(node, (child) => check(child, inFunction || ts.isFunctionLike(node)))
  }

  const dependencyError = check(file, false)
  if (dependencyError) {
    return dependencyError
  }
  const names = new Set()
  for (const statement of file.statements) {
    if (ts.isExportDeclaration(statement)) {
      if (
        !statement.isTypeOnly &&
        statement.exportClause &&
        ts.isNamedExports(statement.exportClause)
      ) {
        for (const item of statement.exportClause.elements) {
          if (!item.isTypeOnly) {
            names.add(item.name.text)
          }
        }
      }
    } else if (ts.isExportAssignment(statement)) {
      names.add('default')
    } else if (!ts.isInterfaceDeclaration(statement) && !ts.isTypeAliasDeclaration(statement)) {
      const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined
      if (
        modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) &&
        !modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword)
      ) {
        if (modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)) {
          names.add('default')
        } else if (ts.isVariableStatement(statement)) {
          for (const { name } of statement.declarationList.declarations) {
            names.add(ts.isIdentifier(name) ? name.text : '')
          }
        } else if (ts.isFunctionDeclaration(statement)) {
          if (statement.body) {
            names.add(statement.name?.text ?? '')
          }
        } else {
          names.add('')
        }
      }
    }
  }
  if (names.size !== 1 || !names.has('run')) {
    return 'Routable workers must export only run.'
  }
  return undefined
}

function workerBody(id, source) {
  let sourceError
  const { outputText, diagnostics } = ts.transpileModule(source, {
    fileName: id,
    reportDiagnostics: true,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      strict: true
    },
    transformers: {
      before: [
        () => (file) => {
          sourceError = workerSourceError(file)
          return file
        }
      ]
    }
  })
  const diagnostic = diagnostics?.find(({ category }) => category === ts.DiagnosticCategory.Error)
  if (diagnostic) {
    throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
  }
  if (sourceError) {
    throw new Error(sourceError)
  }
  return outputText
}

/** The host process a source belongs to, or undefined for renderer-loadable sources. */
function hostTarget(id) {
  if (SCRIPT.test(id) && /\.worker\.[^.]+$/.test(id)) {
    return 'worker'
  }
  if (id.startsWith('src/preload/')) {
    return 'preload'
  }
  if (id.startsWith('src/main/')) {
    return 'main'
  }
  if (id.startsWith('src/cli/')) {
    return 'cli'
  }
  if (id.startsWith('mobile/')) {
    return 'mobile'
  }
  if (id.startsWith('native/') || /\.(?:node|dylib)$/.test(id)) {
    return 'native'
  }
  return id === 'package.json' || id === 'pnpm-lock.yaml' ? 'dependencies' : undefined
}

/**
 * The loader a renderer-side source id selects. Only the id and its query decide; a file's
 * content never changes how it is loaded.
 */
function loaderFor(id) {
  const split = id.indexOf('?')
  const path = split === -1 ? id : id.slice(0, split)
  if (split !== -1) {
    const query = id.slice(split + 1)
    if (query === 'raw' && !hasBinaryFileExtension(path)) {
      return 'raw'
    }
    if (query === 'inline' && isUrlAsset(path)) {
      return 'inline'
    }
    return query === 'url' && isUrlAsset(path) ? 'asset' : 'isolated-build'
  }
  if (path.endsWith('.wasm')) {
    return 'isolated-build'
  }
  if (RENDERER_DATA.test(path)) {
    if (path.endsWith('.json')) {
      return 'json'
    }
    if (path.endsWith('.module.css')) {
      return 'style-module'
    }
  }
  return undefined
}

function targetFor(id, installed, boot) {
  if (LOCAL_MODULE_SERVICE_MODULE_IDS.has(id)) {
    return 'worker'
  }
  if (hostTarget(id.split('?')[0])) {
    return 'host'
  }
  const loader = loaderFor(id)
  if (loader) {
    return loader
  }
  const bootable = boot && installed?.kind === 'root' && installed.bootFactory === true
  if ((installed?.kind === 'root' && !bootable) || installed?.kind === 'worker') {
    throw new Error(
      boot && installed?.kind === 'root'
        ? 'Reload required: this module runs at startup and a window boot cannot evaluate it; it needs an isolated build.'
        : 'Reload required: this module is an installed initialization or loader boundary.'
    )
  }
  if (isUrlAsset(id)) {
    return 'asset'
  }
  if (id.startsWith('resources/')) {
    throw new Error('Only ordinary URL assets can be replaced under resources/.')
  }
  if (id.endsWith('.css')) {
    return 'style'
  }
  if (SCRIPT.test(id)) {
    return 'renderer'
  }
  throw new Error('Unsupported local module source type.')
}

/** A JS literal for parsed JSON; `__proto__` keys are computed so they stay own data properties. */
function dataLiteral(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('JSON number is out of range.')
    }
    return Object.is(value, -0) ? '-0' : String(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(dataLiteral).join(',')}]`
  }
  if (value !== null && typeof value === 'object') {
    const members = Object.keys(value).map(
      (key) =>
        `${key === '__proto__' ? '[' : ''}${JSON.stringify(key)}${key === '__proto__' ? ']' : ''}:${dataLiteral(value[key])}`
    )
    return `{${members.join(',')}}`
  }
  return JSON.stringify(value)
}

function identifierNames(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return []
  }
  return Object.keys(value).filter(
    (name) => /^[A-Za-z_$][\w$]*$/.test(name) && !RESERVED_NAMES.has(name)
  )
}

/** A helper module whose exports are plain data, built from literals only so file content never runs. */
function dataEntry({ id, digestOfSource, value, names, style, transformOptions }) {
  const fresh = nameAllocator(names.join('\n'))
  const data = fresh('data')
  const compiled = compile(
    DATA_SOURCE_ID,
    [
      `const ${data} = ${value};`,
      `export default ${data};`,
      ...names.map((name) => `export const ${name} = ${data}[${JSON.stringify(name)}];`)
    ].join('\n'),
    transformOptions
  )
  if (compiled.kind !== 'helper' || compiled.imports.length) {
    throw new Error(
      `Data module did not compile to a plain helper: ${compiled.rootReason ?? compiled.kind}`
    )
  }
  const imports = style?.imports ?? []
  const body = `globalThis.__quirkyLocalModules.define(${JSON.stringify(id)},${JSON.stringify(imports)},${factorySource(id, compiled)}${factoryLinkArguments(compiled)});\n`
  return {
    id,
    digest: digestOfSource,
    kind: 'helper',
    imports,
    exports: compiled.exports,
    annotated: false,
    compilerOutput: false,
    ...(compiled.localBindings && { localBindings: compiled.localBindings }),
    ...(style && { style: { body: style.body, hash: digest(style.body) } }),
    body,
    hash: digest(body)
  }
}

function assetBase64(source, binary) {
  return binary ? source : Buffer.from(source).toString('base64')
}

function isolatedBuildEntry({ id, digestOfSource }, installed, why) {
  return {
    id,
    digest: digestOfSource,
    kind: 'root',
    imports: [],
    exports: installed?.exports ?? [],
    body: '',
    hash: digest(''),
    reason: `requires an isolated build: ${why}`
  }
}

async function buildEntry(
  { id, source, digestOfSource, target, binary, bootRoot, installed },
  designCss,
  transformOptions
) {
  if (target === 'isolated-build') {
    const query = id.includes('?') ? `${id.slice(id.indexOf('?'))} variant` : 'this loader'
    return isolatedBuildEntry({ id, digestOfSource }, installed, `${query} is not evaluated live`)
  }
  if (target === 'json') {
    const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch (error) {
      throw new Error(`Invalid JSON: ${errorMessage(error)}`)
    }
    return dataEntry({
      id,
      digestOfSource,
      value: dataLiteral(parsed),
      names: Buffer.byteLength(text) > MAX_NAMED_JSON_BYTES ? [] : identifierNames(parsed),
      transformOptions
    })
  }
  if (target === 'raw') {
    return dataEntry({
      id,
      digestOfSource,
      value: JSON.stringify(source),
      names: [],
      transformOptions
    })
  }
  if (target === 'inline') {
    const extension = id.slice(id.lastIndexOf('.') + 1, id.indexOf('?')).toLowerCase()
    const mime = MIME_TYPES[extension] ?? 'application/octet-stream'
    return dataEntry({
      id,
      digestOfSource,
      value: JSON.stringify(`data:${mime};base64,${assetBase64(source, binary)}`),
      names: [],
      transformOptions
    })
  }
  if (target === 'style-module') {
    const compiled = await compileStyleModule(id, source, designCss)
    if (compiled.unsupported) {
      return isolatedBuildEntry(
        { id, digestOfSource },
        installed,
        `CSS Modules ${compiled.unsupported} is not scoped live`
      )
    }
    const classes = Object.fromEntries(compiled.classes)
    return dataEntry({
      id,
      digestOfSource,
      value: dataLiteral(classes),
      names: identifierNames(classes),
      style: compiled,
      transformOptions
    })
  }
  if (target === 'host') {
    return {
      id,
      digest: digestOfSource,
      kind: 'root',
      imports: [],
      exports: [],
      body: '',
      hash: digest(''),
      reason: `host target ${hostTarget(id.split('?')[0])}: requires an isolated build`
    }
  }
  if (target === 'asset') {
    const body = assetBase64(source, binary)
    return {
      id,
      digest: digestOfSource,
      kind: 'asset',
      imports: [],
      exports: ['default'],
      body,
      hash: digestOfSource
    }
  }
  if (target === 'worker') {
    const body = workerBody(id, source)
    return {
      id,
      digest: digestOfSource,
      kind: 'worker',
      imports: [],
      exports: ['run'],
      body,
      hash: digest(body)
    }
  }
  if (target === 'style') {
    const { body, imports } = await compileStyle(id, source, designCss)
    return {
      id,
      digest: digestOfSource,
      kind: 'style',
      imports,
      exports: [],
      body,
      hash: digest(body)
    }
  }
  const compiled = compile(
    id,
    (bootRoot ? rendererEntryPreamble(id) : '') + source,
    transformOptions
  )
  if (bootRoot && !compiled.bootable) {
    throw new Error(
      `Reload required: ${compiled.rootReason ?? 'the module cannot be evaluated by a window boot'}; it needs an isolated build.`
    )
  }
  if (compiled.kind === 'root' && !bootRoot) {
    throw new Error(
      `Reload required: ${compiled.rootReason ?? 'the module is not a safe factory boundary.'}`
    )
  }
  const kind = bootRoot ? 'root' : compiled.kind
  const utility = await compileUtilities(id, source, designCss)
  const imports = utility.imports.length
    ? compiled.imports.concat(utility.imports)
    : compiled.imports
  const body = `globalThis.__quirkyLocalModules.define(${JSON.stringify(id)},${JSON.stringify(imports)},${factorySource(id, compiled, { boot: bootRoot })}${factoryLinkArguments(compiled)});\n`
  return {
    id,
    digest: digestOfSource,
    kind,
    imports,
    exports: compiled.exports,
    annotated: compiled.annotated,
    compilerOutput: compiled.imports.some(({ spec }) => spec === 'react/compiler-runtime'),
    ...(compiled.localBindings && { localBindings: compiled.localBindings }),
    ...(compiled.requires && { requires: compiled.requires }),
    ...(compiled.families && { families: compiled.families }),
    ...(utility.body && { style: { body: utility.body, hash: digest(utility.body) } }),
    body,
    hash: digest(body)
  }
}

function artifactCache() {
  const bySource = new Map()
  const byEdges = new Map()
  let bytes = 0
  return {
    get(sourceKey) {
      const key = bySource.get(sourceKey)
      if (key === undefined) {
        return undefined
      }
      const artifact = byEdges.get(key)
      byEdges.delete(key)
      byEdges.set(key, artifact)
      return artifact
    },
    put(importFingerprint, artifact) {
      if (artifact.bytes > MAX_CACHE_BYTES) {
        return
      }
      while (bytes + artifact.bytes > MAX_CACHE_BYTES || byEdges.size >= MAX_CACHE_ENTRIES) {
        const [key, oldest] = byEdges.entries().next().value
        bySource.delete(oldest.sourceKey)
        byEdges.delete(key)
        bytes -= oldest.bytes
      }
      // Initial edges are derived from the source. The active graph is linked separately in main.
      const key = `${artifact.sourceKey}:${importFingerprint}`
      bySource.set(artifact.sourceKey, key)
      byEdges.set(key, artifact)
      bytes += artifact.bytes
    }
  }
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

export function createLocalModuleCompiler(graph, { designCss, env, define }) {
  if (graph?.abi !== LOCAL_MODULE_ABI) {
    throw new Error(`The installed compiler requires local module ABI ${LOCAL_MODULE_ABI}.`)
  }
  const transformOptions = { env, define }
  const variants = new Map()
  for (const id in graph.modules) {
    const query = id.indexOf('?')
    if (query !== -1) {
      const physicalId = id.slice(0, query)
      const entries = variants.get(physicalId)
      if (entries) {
        entries.push(graph.modules[id])
      } else {
        variants.set(physicalId, [graph.modules[id]])
      }
    }
  }
  const boot = graph.boot === true
  const cache = artifactCache()
  return async (message) => {
    const parsed = LocalModuleBuildInputSchema.safeParse(message)
    if (!parsed.success) {
      const { path, message: problem } = parsed.error.issues[0]
      return {
        ok: false,
        error: `Invalid local module build (${path.join('.') || 'input'}): ${problem}`
      }
    }
    const { sources, ...version } = parsed.data
    let count = 0
    let sourceSize = 0
    let artifactSize = 0
    const modules = []
    try {
      for (const id in sources) {
        try {
          if (++count > MAX_SOURCE_FILES) {
            throw new Error('Local module build exceeds the source file limit.')
          }
          if (
            !SOURCE_TREE.test(id) ||
            id.includes('?') ||
            /(?:^|\/)(?:\.git|node_modules)(?:\/|$)/i.test(id)
          ) {
            throw new Error('Expected an approved first-party source file ID.')
          }
          const source = sources[id]
          const binary = hasBinaryFileExtension(id)
          const size = sourceBytes(source, binary)
          sourceSize += size
          if (size > MAX_SOURCE_BYTES || sourceSize > MAX_BUILD_SOURCE_BYTES) {
            throw new Error('Local module build exceeds the source byte limit.')
          }
          const base = graph.modules[id]
          const queried = hostTarget(id) ? [] : (variants.get(id) ?? [])
          if (!base && !queried.length && NON_RUNTIME.test(id)) {
            continue
          }
          const sourceHash = digest(binary ? Buffer.from(source, 'base64') : source)
          // each installed query variant is its own module identity
          const outputs =
            base || !queried.length
              ? [
                  { outId: id, installed: base },
                  ...queried.map((entry) => ({ outId: entry.id, installed: entry }))
                ]
              : queried.map((entry) => ({ outId: entry.id, installed: entry }))
          for (const { outId, installed } of outputs) {
            if (installed?.digest === sourceHash) {
              continue
            }
            const target = targetFor(outId, installed, boot)
            const bootRoot = target === 'renderer' && installed?.kind === 'root'
            const sourceKey = `${graph.abi}:${target}${bootRoot ? ':boot' : ''}:${outId}:${sourceHash}`
            let artifact = cache.get(sourceKey)
            if (!artifact) {
              const entry = LocalModuleCompiledEntrySchema.parse(
                await buildEntry(
                  {
                    id: outId,
                    source,
                    digestOfSource: sourceHash,
                    target,
                    binary,
                    bootRoot,
                    installed
                  },
                  designCss,
                  transformOptions
                )
              )
              const edges = JSON.stringify(entry.imports)
              const bytes =
                Buffer.byteLength(entry.body) +
                Buffer.byteLength(edges) +
                (entry.style ? Buffer.byteLength(entry.style.body) : 0)
              artifact = { sourceKey, entry, bytes }
              cache.put(digest(edges), artifact)
            }
            artifactSize += artifact.bytes
            if (artifactSize > MAX_BUILD_ARTIFACT_BYTES) {
              throw new Error('Local module build exceeds the artifact byte limit.')
            }
            modules.push(artifact.entry)
          }
        } catch (error) {
          throw new Error(`${id}: ${errorMessage(error)}`)
        }
      }
      return { ok: true, build: { ...version, modules } }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  }
}

export function startLocalModuleCompiler(options) {
  const port = parentPort
  if (!port) {
    throw new Error('The local module compiler must run in a worker thread.')
  }
  const build = createLocalModuleCompiler(workerData.graph, options)
  port.on('message', async (message) => port.postMessage(await build(message)))
}
