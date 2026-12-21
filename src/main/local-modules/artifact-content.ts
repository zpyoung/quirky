import { createHash, randomBytes } from 'node:crypto'
import { extname } from 'node:path'
import { z } from 'zod'
import { assembleStyle, styleReferences } from '../../../config/module-lab/style-assets.mjs'
import { FONT_FILE_MIME_TYPES } from '../../shared/font-file-extensions'
import { IMAGE_FILE_MIME_TYPES } from '../../shared/image-file-extensions'
import {
  LOCAL_MODULE_ORIGIN,
  LocalModuleBindingIdSchema,
  LocalModuleCompiledEntrySchema,
  LocalModuleIdSchema,
  type LocalModuleBuild,
  type LocalModuleCompiledEntry,
  type LocalModuleSnapshot,
  type LocalModuleSnapshotModule
} from '../../shared/local-modules/artifacts'
import { isLocalModuleResourceAsset } from './selection'

const MAX_MODULES = 32_768
const MAX_ARTIFACT_BYTES = 32 * 1024 * 1024
const MAX_REVISION_BYTES = 128 * 1024 * 1024
const ASSET_MIME_TYPES: Readonly<Record<string, string>> = {
  ...IMAGE_FILE_MIME_TYPES,
  ...FONT_FILE_MIME_TYPES,
  '.avif': 'image/avif'
}
const CSS_MIME_TYPE = 'text/css; charset=utf-8'
const SCRIPT_MIME_TYPE = 'text/javascript; charset=utf-8'
const STYLE_REFERENCE = 'quirky-local-ref:'
const emittedPath = LocalModuleIdSchema.refine(
  (path) => path.startsWith('local-assets/') && !path.includes('?')
)
const installedCss = z.string().max(MAX_ARTIFACT_BYTES)
const styleMetadataSchema = z.strictObject({
  sheets: z.record(
    emittedPath.refine((path) => path.endsWith('.css')),
    installedCss
  ),
  styles: z.record(LocalModuleIdSchema, installedCss),
  assets: z.record(LocalModuleIdSchema, emittedPath)
})

export type Artifact = {
  key: string
  url: string
  bytes: Uint8Array<ArrayBuffer>
  mimeType: string
  references: number
}

function sha256(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function repositoryPath(id: string): string {
  const query = id.indexOf('?')
  return query === -1 ? id : id.slice(0, query)
}

function checkKind(
  module: LocalModuleCompiledEntry,
  bootRoots?: ReadonlyMap<string, string>
): void {
  if (module.kind === 'worker') {
    return
  }
  if (module.kind === 'asset' && isLocalModuleResourceAsset(module.id)) {
    return
  }
  const { id } = module
  const path = repositoryPath(id)
  if (
    (module.kind === 'root' &&
      (bootRoots?.get(id) !== module.digest ||
        !/^src\/renderer\/src\/(?!web\/).+\.[cm]?[jt]sx?$/.test(id) ||
        !module.body)) ||
    !(path.startsWith('src/renderer/src/') || path.startsWith('src/shared/')) ||
    /\.worker\.[cm]?[jt]sx?$/i.test(path)
  ) {
    throw new Error(`Host-only module cannot be served: ${id}`)
  }
}

function replaceStyleReferences(
  body: string,
  id: string,
  resolve: (target: string) => Artifact
): string {
  if (!body.includes(STYLE_REFERENCE)) {
    return body
  }
  let bytes = Buffer.byteLength(body, 'utf8')
  const rewritten = body.replace(
    /url\("quirky-local-ref:([^"#]+)(#[A-Za-z0-9_.~!$&'()*+,;=:/?@%#-]*)?"\)/g,
    (original: string, encoded: string, fragment: string | undefined) => {
      const target = decodeURIComponent(encoded)
      if (encodeURIComponent(target) !== encoded) {
        throw new Error(`Invalid stylesheet reference in ${id}`)
      }
      const url = `url("${resolve(target).url}${fragment ?? ''}")`
      bytes += Buffer.byteLength(url, 'utf8') - Buffer.byteLength(original, 'utf8')
      if (bytes > MAX_ARTIFACT_BYTES) {
        throw new Error(`Local module artifact is too large: ${id}`)
      }
      return url
    }
  )
  if (rewritten.includes(STYLE_REFERENCE)) {
    throw new Error(`Invalid stylesheet reference in ${id}`)
  }
  return rewritten
}

function freezeModule(module: LocalModuleSnapshotModule): LocalModuleSnapshotModule {
  for (const edge of module.imports ?? []) {
    Object.freeze(edge.names)
    Object.freeze(edge)
  }
  Object.freeze(module.imports)
  Object.freeze(module.requires)
  Object.freeze(module)
  return module
}

export function createArtifactContent(
  pool: ReadonlyMap<string, Artifact>,
  readInstalledArtifact?: (id: string) => LocalModuleCompiledEntry | undefined,
  readStylesMetadata?: () => unknown
) {
  let styles: z.infer<typeof styleMetadataSchema> | undefined

  function installedStyles(): z.infer<typeof styleMetadataSchema> | undefined {
    if (!styles && readStylesMetadata) {
      const metadata = readStylesMetadata()
      if (metadata !== undefined) {
        styles = styleMetadataSchema.parse(metadata)
      }
    }
    return styles
  }

  function stage(
    revision: number,
    modules: LocalModuleBuild['modules'],
    owners: ReadonlyMap<string, string>,
    chatOverride: boolean,
    bootRoots?: ReadonlyMap<string, string>
  ): { snapshot: LocalModuleSnapshot; artifacts: ReadonlySet<Artifact> } {
    if (modules.length > MAX_MODULES) {
      throw new Error('Too many local modules in revision')
    }

    const selected = new Map<string, { module: LocalModuleCompiledEntry; bindingId: string }>()
    const staged = new Set<Artifact>()
    const newArtifacts = new Map<string, Artifact>()
    const assetArtifacts = new Map<string, Artifact>()
    const importedStyles = new Map<string, string>()
    let inputBytes = 0
    let stagedBytes = 0
    let hasSourceChanges = false

    function checkBody(body: string, id: string, encoding: BufferEncoding = 'utf8'): void {
      const bytes = Buffer.byteLength(body, encoding)
      inputBytes += bytes
      if (bytes > MAX_ARTIFACT_BYTES || inputBytes > MAX_REVISION_BYTES) {
        throw new Error(`Local module artifact is too large: ${id}`)
      }
    }

    function intern(
      extension: string,
      mimeType: string,
      hash: string,
      body: string | Uint8Array<ArrayBuffer>
    ): Artifact {
      const key = `${hash}${extension}`
      let artifact = pool.get(key) ?? newArtifacts.get(key)
      if (!artifact) {
        artifact = {
          key,
          url: `${LOCAL_MODULE_ORIGIN}/${randomBytes(32).toString('hex')}/${key}`,
          mimeType,
          bytes: typeof body === 'string' ? Buffer.from(body, 'utf8') : body,
          references: 0
        }
        newArtifacts.set(key, artifact)
      }
      if (!staged.has(artifact)) {
        stagedBytes += artifact.bytes.byteLength
        if (stagedBytes > MAX_REVISION_BYTES) {
          throw new Error('Local module revision exceeds its artifact byte limit')
        }
        staged.add(artifact)
      }
      return artifact
    }

    function verifyText(
      { body, hash }: { body: string; hash: string },
      id: string,
      cssImports?: LocalModuleCompiledEntry['imports']
    ): void {
      checkBody(body, id)
      if (sha256(body) !== hash) {
        throw new Error(`Local module artifact hash mismatch: ${id}`)
      }
      if (cssImports && body.includes('quirky-local-')) {
        const { styles: css, assets }: { styles: Set<string>; assets: Set<string> } =
          styleReferences(body)
        const allowed = new Set(cssImports.map((edge) => edge.key))
        for (const asset of assets) {
          css.add(asset)
        }
        for (const target of css) {
          if (!allowed.has(target)) {
            throw new Error(`Undeclared stylesheet dependency: ${id} → ${target}`)
          }
        }
      }
    }

    function binaryAsset(module: LocalModuleCompiledEntry): Artifact {
      const extension = extname(repositoryPath(module.id)).toLowerCase()
      const mimeType = ASSET_MIME_TYPES[extension]
      if (!mimeType) {
        throw new Error(`Unsupported local module asset type: ${module.id}`)
      }
      checkBody(module.body, module.id, 'base64')
      const bytes = Buffer.from(module.body, 'base64')
      if (sha256(bytes) !== module.hash) {
        throw new Error(`Local module artifact hash mismatch: ${module.id}`)
      }
      return intern(extension, mimeType, module.hash, bytes)
    }

    function assetResource(id: string): Artifact {
      const existing = assetArtifacts.get(id)
      if (existing) {
        return existing
      }
      let module = selected.get(id)?.module
      if (!module) {
        const installed = LocalModuleCompiledEntrySchema.safeParse(readInstalledArtifact?.(id))
        if (!installed.success || installed.data.id !== id) {
          throw new Error(`Missing installed stylesheet asset: ${id}`)
        }
        module = installed.data
      }
      if (module.kind !== 'asset') {
        throw new Error(`Invalid stylesheet asset: ${id}`)
      }
      const artifact = binaryAsset(module)
      assetArtifacts.set(id, artifact)
      return artifact
    }

    for (const input of modules) {
      const module = LocalModuleCompiledEntrySchema.parse(input)
      if (selected.has(module.id)) {
        throw new Error(`Duplicate local module: ${module.id}`)
      }
      checkKind(module, bootRoots)
      const bindingId = LocalModuleBindingIdSchema.safeParse(owners.get(module.id))
      if (!bindingId.success) {
        throw new Error(`Missing authorized binding for local module: ${module.id}`)
      }
      selected.set(module.id, { module, bindingId: bindingId.data })
      switch (module.kind) {
        case 'worker':
          continue
        case 'asset':
          hasSourceChanges = true
          break
        case 'style':
          hasSourceChanges = true
          verifyText(module, module.id, module.imports)
          break
        default:
          verifyText(module, module.id)
          for (const { key } of module.imports) {
            if (!importedStyles.has(key)) {
              importedStyles.set(key, bindingId.data)
            }
          }
      }
      if (module.style) {
        verifyText(module.style, module.id, module.imports)
      }
    }

    const installed = hasSourceChanges || importedStyles.size ? installedStyles() : undefined
    const graph: {
      style(id: string): string | undefined
      asset(id: string): string
      changed(id: string): boolean
    } = {
      style(id) {
        const module = selected.get(id)?.module
        if (module?.kind === 'style') {
          return module.body
        }
        const originals = installedStyles()?.styles
        return originals && Object.hasOwn(originals, id) ? originals[id] : undefined
      },
      asset(id) {
        return `${STYLE_REFERENCE}${encodeURIComponent(id)}`
      },
      changed(id) {
        const kind = selected.get(id)?.module.kind
        return kind === 'style' || kind === 'asset'
      }
    }

    function stylesheet(body: string, id: string): Artifact {
      const css: string = body.includes('quirky-local-')
        ? assembleStyle(body, graph, MAX_ARTIFACT_BYTES).body
        : body
      return assembledStylesheet(css, id)
    }

    function assembledStylesheet(body: string, id: string): Artifact {
      const output = replaceStyleReferences(body, id, assetResource)
      if (Buffer.byteLength(output, 'utf8') > MAX_ARTIFACT_BYTES) {
        throw new Error(`Local module artifact is too large: ${id}`)
      }
      return intern('.css', CSS_MIME_TYPE, sha256(output), output)
    }

    const snapshot: LocalModuleSnapshot = { revision, modules: [], chatOverride }
    const sheets = hasSourceChanges ? installed?.sheets : undefined
    for (const [id, body] of Object.entries(sheets ?? {})) {
      const {
        body: assembled,
        active,
        sources
      }: {
        body: string
        active: Set<string>
        sources: Set<string>
      } = assembleStyle(body, graph, MAX_ARTIFACT_BYTES)
      if (active.size === 0) {
        continue
      }
      const owner = selected.get(active.values().next().value ?? '')
      if (!owner) {
        throw new Error(`Missing binding for installed stylesheet replacement: ${id}`)
      }
      if (sources.size > MAX_MODULES) {
        throw new Error(`Too many sources in installed stylesheet replacement: ${id}`)
      }
      const artifact = assembledStylesheet(assembled, id)
      snapshot.modules.push(
        freezeModule({
          id,
          bindingId: owner.bindingId,
          digest: artifact.key.slice(0, 64),
          kind: 'style',
          url: artifact.url,
          imports: Array.from(sources, (source) => ({
            spec: source,
            key: LocalModuleIdSchema.parse(source),
            names: []
          }))
        })
      )
    }

    for (const [id, { module, bindingId }] of selected) {
      if (module.kind === 'worker') {
        continue
      }
      let artifact: Artifact
      if (module.kind === 'asset') {
        artifact = assetResource(id)
      } else if (module.kind === 'style') {
        artifact = stylesheet(module.body, id)
      } else {
        artifact = intern('.js', SCRIPT_MIME_TYPE, module.hash, module.body)
      }
      const entry: LocalModuleSnapshotModule = {
        id,
        bindingId,
        digest: module.digest,
        kind: module.kind,
        url: artifact.url,
        imports: module.imports,
        requires: module.requires
      }
      if (module.style) {
        entry.styleUrl = stylesheet(module.style.body, id).url
      } else if (module.kind === 'style' && importedStyles.has(id)) {
        entry.styleUrl = artifact.url
      }
      snapshot.modules.push(freezeModule(entry))
    }
    if (installed) {
      for (const [id, bindingId] of importedStyles) {
        if (selected.has(id) || !Object.hasOwn(installed.styles, id)) {
          continue
        }
        const artifact = stylesheet(installed.styles[id], id)
        snapshot.modules.push(
          freezeModule({
            id,
            bindingId,
            digest: artifact.key.slice(0, 64),
            kind: 'style',
            url: artifact.url,
            styleUrl: artifact.url
          })
        )
      }
    }
    if (snapshot.modules.length > MAX_MODULES) {
      throw new Error('Too many local modules and stylesheets in revision')
    }
    Object.freeze(snapshot.modules)
    Object.freeze(snapshot)
    return { snapshot, artifacts: staged }
  }

  return {
    stage,
    clearInstalledStyles() {
      styles = undefined
    }
  }
}
