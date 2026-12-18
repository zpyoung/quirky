import { isUtf8 } from 'node:buffer'
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { hasBinaryFileExtension } from '../../shared/binary-file-extensions'
import {
  LocalModuleBuildInputSchema,
  LocalModuleBuildSchema,
  LocalModuleGraphSchema,
  type LocalModuleBuild,
  type LocalModuleBuildInput,
  type LocalModuleCompiledEntry,
  type LocalModuleGraph
} from '../../shared/local-modules/artifacts'
import { createCompilerSession, type LocalModuleCompilerSession } from './compiler-session'
import {
  createSelectionPathMatcher,
  isLocalModuleResourceAsset,
  LocalModuleRootLostError,
  verifyLocalModuleRoot,
  type LocalModuleSelection
} from './selection'
import { watchLocalModuleRoot, type LocalModuleRootWatch } from './watch-root'

export { LocalModuleRootLostError, verifyLocalModuleRoot } from './selection'

const MIB = 1024 * 1024
const MAX_SOURCE_FILES = 4_096
const MAX_SOURCE_BYTES = 16 * MIB
const MAX_BUILD_INPUT_BYTES = 64 * MIB
const MAX_BUILD_ARTIFACT_BYTES = 128 * MIB
const MAX_METADATA_BYTES = 64 * MIB
const LOADER_QUERY =
  /^[a-z0-9_-]+(?:=[a-z0-9_-][a-z0-9_.-]*)?(?:&[a-z0-9_-]+(?:=[a-z0-9_-][a-z0-9_.-]*)?)*$/i
const NOT_RUNTIME_SOURCE = /(?:\.d\.[cm]?ts|\.(?:test|spec)\.[cm]?[jt]sx?)$/u

type Root = Pick<LocalModuleSelection, 'root' | 'rootIdentity'>
type Version = Pick<LocalModuleBuildInput, 'epoch' | 'sequence'>
type PathMatcher = (id: string) => 'selected' | 'ancestor' | undefined

type Binding = {
  match: PathMatcher
  lost(error: Error): void
  unsubscribe(): void
  latest?: Version
}

type RootSession = {
  source: Root
  watch: LocalModuleRootWatch
  bindings: Map<string, Binding>
  compiler?: LocalModuleCompilerSession
}

type InstalledGraph = {
  graph: LocalModuleGraph
  sourceDigests: Map<string, string>
  resourceIds: ReadonlySet<string>
}

export type LocalModuleBuildHost = {
  readonly graph: LocalModuleGraph
  readonly installedResourceIds: ReadonlySet<string>
  build(input: LocalModuleBuildInput, root: string, watchId?: string): Promise<LocalModuleBuild>
  watch(
    root: string,
    watchId: string,
    changed: (selection?: LocalModuleSelection) => void,
    lost: (error: Error) => void,
    selection: LocalModuleSelection
  ): () => void
  readInstalledArtifact(id: string): LocalModuleCompiledEntry | undefined
  readStylesMetadata(): unknown
  dispose(): void
}

function readInstalledFile(path: string, limit: number): Buffer {
  const stat = statSync(path)
  if (!stat.isFile() || stat.size > limit) {
    throw new Error(`Invalid or oversized installed local module payload: ${path}`)
  }
  return readFileSync(path)
}

function readInstalledMetadata(path: string): unknown {
  const bytes = readInstalledFile(path, MAX_METADATA_BYTES)
  if (!isUtf8(bytes)) {
    throw new Error(`Installed local module metadata must be UTF-8: ${path}`)
  }
  return JSON.parse(bytes.toString('utf8'))
}

function freezeData(value: object): void {
  for (const key in value) {
    const child: unknown = Reflect.get(value, key)
    if (typeof child === 'object' && child !== null) {
      freezeData(child)
    }
  }
  Object.freeze(value)
}

function loadGraph(path: string): InstalledGraph {
  const graph = LocalModuleGraphSchema.parse(readInstalledMetadata(path))
  const sourceDigests = new Map<string, string>()
  const resourceIds = new Set<string>()
  for (const entry of Object.values(graph.modules)) {
    if (entry.kind === 'asset' && isLocalModuleResourceAsset(entry.id)) {
      resourceIds.add(entry.id)
    }
    const query = entry.id.indexOf('?')
    const sourceId = query === -1 ? entry.id : entry.id.slice(0, query)
    const previous = sourceDigests.get(sourceId)
    if (previous !== undefined && previous !== entry.digest) {
      throw new Error(`Installed variants disagree on source bytes: ${sourceId}`)
    }
    sourceDigests.set(sourceId, entry.digest)
  }
  freezeData(graph)
  return { graph, sourceDigests, resourceIds }
}

function digest(input: string | Buffer, encoding: 'utf8' | 'base64' = 'utf8'): string {
  const hash = createHash('sha256')
  if (typeof input === 'string') {
    hash.update(input, encoding)
  } else {
    hash.update(input)
  }
  return hash.digest('hex')
}

function readSetFor(input: LocalModuleBuildInput, match: PathMatcher): Map<string, string> {
  const sources = new Map<string, string>()
  let total = 0
  for (const id in input.sources) {
    const source = input.sources[id]
    if (source === undefined || id.includes('?') || match(id) !== 'selected') {
      throw new Error(`Source is outside the approved local module selection: ${id}`)
    }
    const encoding = hasBinaryFileExtension(id) ? 'base64' : 'utf8'
    const bytes = Buffer.byteLength(source, encoding)
    total += bytes
    if (
      sources.size >= MAX_SOURCE_FILES ||
      bytes > MAX_SOURCE_BYTES ||
      total > MAX_BUILD_INPUT_BYTES
    ) {
      throw new Error(`Local module build exceeds its source limits: ${id}`)
    }
    sources.set(id, digest(source, encoding))
  }
  return sources
}

function verifyBuild(
  reply: unknown,
  input: LocalModuleBuildInput,
  sources: Map<string, string>,
  installed: InstalledGraph
): LocalModuleBuild {
  if (typeof reply !== 'object' || reply === null || !('ok' in reply)) {
    throw new Error('Invalid local module compiler response.')
  }
  if (reply.ok === false && 'error' in reply && typeof reply.error === 'string' && reply.error) {
    throw new Error(reply.error.slice(0, 8192))
  }
  if (reply.ok !== true || !('build' in reply)) {
    throw new Error('Invalid local module compiler response.')
  }
  const validated = LocalModuleBuildSchema.safeParse(reply.build)
  if (!validated.success) {
    const issue = validated.error.issues[0]
    throw new Error(`Invalid local module build: ${issue?.message ?? 'Invalid output shape'}`)
  }
  const build = validated.data
  if (
    build.bindingId !== input.bindingId ||
    build.epoch !== input.epoch ||
    build.sequence !== input.sequence ||
    build.baseRevision !== input.baseRevision
  ) {
    throw new Error('Local module compiler returned the wrong build version.')
  }
  let total = 0
  const approved = new Map(sources)
  for (const module of build.modules) {
    const split = module.id.indexOf('?')
    const physical = split === -1 ? module.id : module.id.slice(0, split)
    const expected =
      split === -1 || LOADER_QUERY.test(module.id.slice(split + 1))
        ? approved.get(physical)
        : undefined
    if (expected === undefined) {
      throw new Error(`Local module compiler emitted an unauthorized ID: ${module.id}`)
    }
    if (module.digest !== expected) {
      throw new Error(`Local module source hash mismatch: ${module.id}`)
    }
    total +=
      Buffer.byteLength(module.body) + (module.style ? Buffer.byteLength(module.style.body) : 0)
    if (total > MAX_BUILD_ARTIFACT_BYTES) {
      throw new Error('Local module build exceeds its artifact size limit.')
    }
    const asset = module.kind === 'asset'
    if (
      (asset && module.hash !== expected) ||
      digest(module.body, asset ? 'base64' : 'utf8') !== module.hash
    ) {
      throw new Error(`Local module artifact hash mismatch: ${module.id}`)
    }
    if (module.style && digest(module.style.body) !== module.style.hash) {
      throw new Error(`Local module style hash mismatch: ${module.id}`)
    }
    sources.delete(physical)
  }
  for (const [id, sourceDigest] of sources) {
    const baseline = installed.sourceDigests.get(id)
    if (sourceDigest !== baseline && (baseline !== undefined || !NOT_RUNTIME_SOURCE.test(id))) {
      throw new Error(`Local module compiler omitted a changed source: ${id}`)
    }
  }
  freezeData(build)
  return build
}

export function createBuildHost(): LocalModuleBuildHost {
  const packaged = app.isPackaged
  const out = join(app.getAppPath(), 'out')
  const companion = packaged
    ? join(process.resourcesPath, 'app.asar.unpacked', 'out', 'local-modules')
    : join(out, 'local-modules')
  const roots = new Map<string, RootSession>()
  let installed: InstalledGraph | undefined
  let styles: { data: unknown } | undefined
  let disposed = false

  function installedGraph(): InstalledGraph {
    installed ??= loadGraph(join(companion, 'graph.json'))
    return installed
  }

  function releaseRoot(state: RootSession, error: Error, notify: boolean): void {
    if (roots.get(state.source.root) !== state) {
      return
    }
    roots.delete(state.source.root)
    state.watch.dispose()
    state.compiler?.dispose(error)
    if (notify) {
      for (const binding of state.bindings.values()) {
        binding.lost(error)
      }
    }
    state.bindings.clear()
  }

  async function checkRoot(state: RootSession): Promise<void> {
    try {
      await verifyLocalModuleRoot(state.source)
    } catch (error) {
      if (error instanceof LocalModuleRootLostError) {
        releaseRoot(state, error, true)
      }
      throw error
    }
  }

  return {
    get graph() {
      return installedGraph().graph
    },
    get installedResourceIds() {
      return installedGraph().resourceIds
    },
    async build(input, root, watchId = input.bindingId) {
      const state = roots.get(root)
      const binding = state?.bindings.get(watchId)
      if (!state || !binding) {
        throw new Error(`Local module build has no approved source watch: ${root}`)
      }
      const request = LocalModuleBuildInputSchema.parse(input)
      const stale = new Error(`Local module build was superseded: ${request.bindingId}`)
      const previous = binding.latest
      if (
        previous &&
        (request.epoch < previous.epoch ||
          (request.epoch === previous.epoch && request.sequence <= previous.sequence))
      ) {
        throw stale
      }
      const version = { epoch: request.epoch, sequence: request.sequence }
      binding.latest = version
      state.compiler?.cancel(watchId, stale)
      const ensureCurrent = (): void => {
        if (state.bindings.get(watchId) !== binding || binding.latest !== version) {
          throw stale
        }
      }
      await checkRoot(state)
      ensureCurrent()
      const sources = readSetFor(request, binding.match)
      const baseline = installedGraph()
      state.compiler ??= createCompilerSession(join(companion, 'compiler.cjs'), {
        graph: baseline.graph,
        packaged
      })
      const reply = await state.compiler.request(watchId, request)
      ensureCurrent()
      await checkRoot(state)
      ensureCurrent()
      return verifyBuild(reply, request, sources, baseline)
    },
    watch(root, watchId, changed, lost, selection) {
      if (disposed || root !== selection.root) {
        throw new Error('Cannot watch an inactive or unapproved local module root.')
      }
      let state = roots.get(root)
      if (
        state &&
        (state.source.rootIdentity.dev !== selection.rootIdentity.dev ||
          state.source.rootIdentity.ino !== selection.rootIdentity.ino)
      ) {
        releaseRoot(state, new LocalModuleRootLostError(root), true)
        state = undefined
      }
      if (!state) {
        const source = { root, rootIdentity: selection.rootIdentity }
        const created: RootSession = {
          source,
          watch: watchLocalModuleRoot(source, (error) => releaseRoot(created, error, true)),
          bindings: new Map()
        }
        roots.set(root, created)
        state = created
      }
      const owner = state
      if (owner.bindings.has(watchId)) {
        throw new Error(`Duplicate local module source watch: ${watchId}`)
      }
      const match = createSelectionPathMatcher(selection)
      const unsubscribe = owner.watch.subscribe(selection, match, changed)
      const binding = { match, lost, unsubscribe }
      owner.bindings.set(watchId, binding)
      return () => {
        if (owner.bindings.get(watchId) !== binding) {
          return
        }
        owner.bindings.delete(watchId)
        binding.unsubscribe()
        const error = new Error(`Local module source watch stopped: ${watchId}`)
        if (owner.bindings.size === 0) {
          releaseRoot(owner, error, false)
        } else {
          owner.compiler?.cancel(watchId, error)
        }
      }
    },
    readInstalledArtifact(id) {
      const entry = installedGraph().graph.modules[id]
      if (
        !entry?.chunk?.startsWith('local-assets/') ||
        entry.chunk.includes('?') ||
        (entry.kind !== 'asset' && entry.kind !== 'style')
      ) {
        return undefined
      }
      const bytes = readInstalledFile(join(out, 'renderer', entry.chunk), MAX_SOURCE_BYTES)
      if (digest(bytes) !== entry.digest || (entry.kind === 'style' && !isUtf8(bytes))) {
        throw new Error(`Installed local module artifact hash mismatch: ${id}`)
      }
      return Object.freeze({
        ...entry,
        body: bytes.toString(entry.kind === 'asset' ? 'base64' : 'utf8'),
        hash: entry.digest
      })
    },
    readStylesMetadata() {
      styles ??= { data: readInstalledMetadata(join(companion, 'styles.json')) }
      return styles.data
    },
    dispose() {
      disposed = true
      const error = new Error('Local module build host was disposed.')
      for (const state of roots.values()) {
        releaseRoot(state, error, false)
      }
      installed = undefined
      styles = undefined
    }
  }
}
