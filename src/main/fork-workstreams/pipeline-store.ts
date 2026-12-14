import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, statSync, watch, writeFileSync, type Dirent, type FSWatcher } from 'node:fs'
import { link, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  BUG_FIX_STARTER_YAML,
  FEATURE_STARTER_YAML,
  starterYamlFor
} from '../../shared/fork-workstreams/pipeline-starters'
import {
  applyPipelinePatchToYaml,
  isValidPipelineId,
  parsePipelineYaml,
  validatePipelineLibrary
} from '../../shared/fork-workstreams/pipeline-yaml'
import type {
  PipelineDefinition,
  PipelineLibraryEntry,
  PipelineStarterKind
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import { workstreamError } from './workstream-escalation-port'
import { fileErrorCode } from './workstream-folder'

export function pipelinesRootForWorkspaceDir(workspaceDir: string): string {
  return join(dirname(workspaceDir), 'pipelines')
}

/** Archived pipelines; the leading dot keeps them out of the library listing and the watcher. */
const ARCHIVE_DIR = '.archive'

/** One pipeline's file as it is now. Any write to it, by anyone, moves the revision. */
export type PipelineSnapshot = {
  id: string
  rawYaml: string | null
  archivedYaml: string | null
  revision: string
}

/** A write that checked the revision it was planned against inside the store's queue. */
export type PipelineRevisionWrite =
  | { state: 'written'; revision: string }
  | { state: 'stale'; revision: string }

/** The other pipeline that takes over an archived one's default issue kinds. */
export type PipelineDefaultReplacement = { id: string; revision: string; rawYaml: string }

export function pipelineRevision(snapshot: Pick<PipelineSnapshot, 'rawYaml' | 'archivedYaml'>) {
  const digest = (text: string) => createHash('sha256').update(text).digest('hex')
  if (snapshot.rawYaml !== null) {
    return `rev:${digest(snapshot.rawYaml)}`
  }
  return snapshot.archivedYaml === null ? 'absent' : `archived:${digest(snapshot.archivedYaml)}`
}

function invalidArgument(message: string): PublicRpcError {
  return new PublicRpcError('invalid_argument', 'invalid_argument', [], undefined, message)
}

async function writeFileAtomic(targetPath: string, content: string): Promise<void> {
  const dir = dirname(targetPath)
  await mkdir(dir, { recursive: true })
  const tmpPath = join(dir, `.pipeline-${randomUUID()}.tmp`)
  try {
    await writeFile(tmpPath, content, 'utf8')
    await rename(tmpPath, targetPath)
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined)
    throw error
  }
}

async function writeFileIfMissing(targetPath: string, content: string): Promise<void> {
  const dir = dirname(targetPath)
  await mkdir(dir, { recursive: true })
  const tmpPath = join(dir, `.pipeline-${randomUUID()}.tmp`)
  try {
    await writeFile(tmpPath, content, 'utf8')
    await link(tmpPath, targetPath)
  } catch (error) {
    if (fileErrorCode(error) !== 'EEXIST') {
      throw error
    }
  } finally {
    await rm(tmpPath, { force: true }).catch(() => undefined)
  }
}

function writeFileIfMissingSync(targetPath: string, content: string): void {
  try {
    writeFileSync(targetPath, content, { encoding: 'utf8', flag: 'wx' })
  } catch (error) {
    if (fileErrorCode(error) !== 'EEXIST') {
      throw error
    }
  }
}

export class PipelineStore {
  private readonly getWorkspaceDir: () => string
  private readonly listeners = new Set<() => void>()
  private watcher: FSWatcher | null = null
  private queue: Promise<void> = Promise.resolve()

  constructor(
    workspaceDir: string | (() => string),
    private readonly now: () => Date = () => new Date()
  ) {
    this.getWorkspaceDir = typeof workspaceDir === 'function' ? workspaceDir : () => workspaceDir
  }

  pipelinesDir(): string {
    return pipelinesRootForWorkspaceDir(this.getWorkspaceDir())
  }

  async list(): Promise<PipelineLibraryEntry[]> {
    return this.serialize(async () => {
      await this.ensureDirectoryAndSeedIfMissing()
      return this.readAllEntries()
    })
  }

  async get(id: string): Promise<PipelineLibraryEntry> {
    if (!isValidPipelineId(id)) {
      throw invalidArgument(`Invalid pipeline id "${id}".`)
    }
    return this.serialize(async () => {
      const targetPath = this.pathFor(id)
      try {
        await stat(targetPath)
      } catch (error) {
        if (fileErrorCode(error) === 'ENOENT') {
          throw workstreamError('pipeline_not_found', `Pipeline "${id}" does not exist.`, { id })
        }
        throw error
      }
      const entries = await this.readAllEntries()
      const found = entries.find((entry) => entry.id === id)
      if (!found) {
        throw workstreamError('pipeline_not_found', `Pipeline "${id}" does not exist.`, { id })
      }
      return found
    })
  }

  async saveYaml(id: string, rawYaml: string): Promise<PipelineLibraryEntry> {
    return this.serialize(() => this.writeValidatedYaml(id, rawYaml))
  }

  async saveDefinition(id: string, def: PipelineDefinition): Promise<PipelineLibraryEntry> {
    return this.serialize(async () => {
      if (!isValidPipelineId(id)) {
        const parsed = parsePipelineYaml(id, '')
        throw workstreamError('pipeline_invalid', `Pipeline "${id}" is invalid.`, {
          issues: parsed.issues
        })
      }
      let existingRaw = ''
      try {
        existingRaw = await readFile(this.pathFor(id), 'utf8')
      } catch (error) {
        if (fileErrorCode(error) !== 'ENOENT') {
          throw error
        }
      }
      const patchedYaml = applyPipelinePatchToYaml(existingRaw, def)
      return this.writeValidatedYaml(id, patchedYaml)
    })
  }

  async createFromStarter(args: {
    id: string
    name: string
    starter: PipelineStarterKind
  }): Promise<PipelineLibraryEntry> {
    if (!isValidPipelineId(args.id)) {
      throw invalidArgument(`Invalid pipeline id "${args.id}".`)
    }
    if (!args.name.trim()) {
      throw invalidArgument('Pipeline name must not be empty.')
    }
    return this.serialize(async () => {
      const targetPath = this.pathFor(args.id)
      let exists = false
      try {
        await stat(targetPath)
        exists = true
      } catch (error) {
        if (fileErrorCode(error) !== 'ENOENT') {
          throw error
        }
      }
      if (exists) {
        throw workstreamError('pipeline_already_exists', `Pipeline "${args.id}" already exists.`, {
          id: args.id
        })
      }
      const rawYaml = starterYamlFor(args.starter, args.id, args.name)
      return this.writeValidatedYaml(args.id, rawYaml)
    })
  }

  /** The pipeline's live and archived text with its revision, read in the store's queue. */
  async snapshot(id: string): Promise<PipelineSnapshot> {
    this.requireId(id)
    return this.serialize(() => this.readSnapshot(id))
  }

  /** Ids of archived pipelines, sorted. */
  async archived(): Promise<string[]> {
    return this.serialize(async () => {
      const names = await readdir(join(this.pipelinesDir(), ARCHIVE_DIR)).catch(() => [])
      return names
        .filter((name) => name.endsWith('.yaml') && !name.startsWith('.'))
        .map((name) => name.slice(0, -'.yaml'.length))
        .sort()
    })
  }

  /** Writes validated YAML only while the pipeline is still at `expected`. */
  async writeAt(id: string, expected: string, rawYaml: string): Promise<PipelineRevisionWrite> {
    this.requireId(id)
    return this.serialize(async () => {
      const current = await this.readSnapshot(id)
      if (current.revision !== expected) {
        return { state: 'stale', revision: current.revision }
      }
      await this.writeValidatedYaml(id, rawYaml)
      if (current.rawYaml === null && current.archivedYaml !== null) {
        await rm(this.archivePathFor(id), { force: true })
      }
      return { state: 'written', revision: (await this.readSnapshot(id)).revision }
    })
  }

  /**
   * Moves a live pipeline to the archive while it is still at `expected`. A replacement that takes
   * over its default issue kinds is written in the same step, after the archive frees them.
   */
  async archiveAt(
    id: string,
    expected: string,
    replacement: PipelineDefaultReplacement | null = null
  ): Promise<PipelineRevisionWrite> {
    this.requireId(id)
    return this.serialize(async () => {
      const current = await this.readSnapshot(id)
      if (current.revision !== expected || current.rawYaml === null) {
        return { state: 'stale', revision: current.revision }
      }
      const other = replacement === null ? null : await this.readSnapshot(replacement.id)
      if (replacement !== null && other?.revision !== replacement.revision) {
        return { state: 'stale', revision: current.revision }
      }
      await mkdir(join(this.pipelinesDir(), ARCHIVE_DIR), { recursive: true })
      await rename(this.pathFor(id), this.archivePathFor(id))
      if (replacement !== null) {
        try {
          await this.writeValidatedYaml(replacement.id, replacement.rawYaml)
        } catch (error) {
          await rename(this.archivePathFor(id), this.pathFor(id))
          throw error
        }
      }
      this.notifyChanged()
      return { state: 'written', revision: (await this.readSnapshot(id)).revision }
    })
  }

  /** Brings an archived pipeline back while it is still at `expected`, revalidating it first. */
  async unarchiveAt(
    id: string,
    expected: string,
    replacement: PipelineDefaultReplacement | null = null
  ): Promise<PipelineRevisionWrite> {
    this.requireId(id)
    return this.serialize(async () => {
      const current = await this.readSnapshot(id)
      if (current.revision !== expected || current.archivedYaml === null) {
        return { state: 'stale', revision: current.revision }
      }
      const other = replacement === null ? null : await this.readSnapshot(replacement.id)
      if (replacement !== null && other?.revision !== replacement.revision) {
        return { state: 'stale', revision: current.revision }
      }
      const before = other?.rawYaml ?? null
      if (replacement !== null) {
        await this.writeValidatedYaml(replacement.id, replacement.rawYaml)
      }
      try {
        await this.writeValidatedYaml(id, current.archivedYaml)
      } catch (error) {
        if (replacement !== null && before !== null) {
          await this.writeValidatedYaml(replacement.id, before)
        }
        throw error
      }
      await rm(this.archivePathFor(id), { force: true })
      return { state: 'written', revision: (await this.readSnapshot(id)).revision }
    })
  }

  watch(): void {
    if (this.watcher) {
      return
    }
    const dir = this.pipelinesDir()
    this.ensureDirectoryAndSeedIfMissingSync(dir)
    try {
      const watcher = watch(dir, { persistent: false }, (_event, filename) => {
        const name = filename?.toString() ?? null
        if (name !== null && (name.startsWith('.') || !name.endsWith('.yaml'))) {
          return
        }
        this.notifyChanged()
      })
      watcher.on('error', (error) => {
        if (this.watcher === watcher) {
          this.watcher = null
        }
        watcher.close()
        console.warn('[pipelines] Pipeline directory watch failed:', error)
      })
      this.watcher = watcher
    } catch (error) {
      console.warn('[pipelines] Pipeline directory watch failed:', error)
    }
  }

  stop(): void {
    this.watcher?.close()
    this.watcher = null
  }

  onChanged(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private pathFor(id: string): string {
    return join(this.pipelinesDir(), `${id}.yaml`)
  }

  private archivePathFor(id: string): string {
    return join(this.pipelinesDir(), ARCHIVE_DIR, `${id}.yaml`)
  }

  private requireId(id: string): void {
    if (!isValidPipelineId(id)) {
      throw invalidArgument(`Invalid pipeline id "${id}".`)
    }
  }

  private async readSnapshot(id: string): Promise<PipelineSnapshot> {
    const read = (path: string) =>
      readFile(path, 'utf8').catch((error: unknown) => {
        if (fileErrorCode(error) === 'ENOENT') {
          return null
        }
        throw error
      })
    const [rawYaml, archivedYaml] = await Promise.all([
      read(this.pathFor(id)),
      read(this.archivePathFor(id))
    ])
    return { id, rawYaml, archivedYaml, revision: pipelineRevision({ rawYaml, archivedYaml }) }
  }

  private notifyChanged(): void {
    for (const listener of this.listeners) {
      try {
        listener()
      } catch (error) {
        console.warn('[pipelines] Pipeline change listener failed:', error)
      }
    }
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work)
    this.queue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  private async ensureDirectoryAndSeedIfMissing(): Promise<void> {
    const dir = this.pipelinesDir()
    try {
      await stat(dir)
      return
    } catch (error) {
      if (fileErrorCode(error) !== 'ENOENT') {
        throw error
      }
    }
    await mkdir(dir, { recursive: true })
    await writeFileIfMissing(join(dir, 'feature.yaml'), FEATURE_STARTER_YAML)
    await writeFileIfMissing(join(dir, 'bug-fix.yaml'), BUG_FIX_STARTER_YAML)
  }

  private ensureDirectoryAndSeedIfMissingSync(dir: string): void {
    try {
      statSync(dir)
      return
    } catch (error) {
      if (fileErrorCode(error) !== 'ENOENT') {
        throw error
      }
    }
    mkdirSync(dir, { recursive: true })
    writeFileIfMissingSync(join(dir, 'feature.yaml'), FEATURE_STARTER_YAML)
    writeFileIfMissingSync(join(dir, 'bug-fix.yaml'), BUG_FIX_STARTER_YAML)
  }

  private async readAllEntries(): Promise<PipelineLibraryEntry[]> {
    const dir = this.pipelinesDir()
    let dirents: Dirent[]
    try {
      dirents = await readdir(dir, { withFileTypes: true })
    } catch (error) {
      if (fileErrorCode(error) === 'ENOENT') {
        return []
      }
      throw error
    }

    const entries: PipelineLibraryEntry[] = []
    for (const dirent of dirents) {
      if (!dirent.isFile() || dirent.name.startsWith('.') || !dirent.name.endsWith('.yaml')) {
        continue
      }
      const id = dirent.name.slice(0, -'.yaml'.length)
      const filePath = join(dir, dirent.name)
      try {
        const [rawYaml, fileStat] = await Promise.all([readFile(filePath, 'utf8'), stat(filePath)])
        const parsed = parsePipelineYaml(id, rawYaml)
        entries.push({
          id,
          filePath,
          rawYaml,
          valid: parsed.definition !== null && parsed.issues.length === 0,
          definition: parsed.definition,
          issues: parsed.issues,
          updatedAt: fileStat.mtime.toISOString()
        })
      } catch (error) {
        if (fileErrorCode(error) === 'ENOENT') {
          continue
        }
        throw error
      }
    }

    entries.sort((left, right) => left.id.localeCompare(right.id))
    return validatePipelineLibrary(entries)
  }

  private async writeValidatedYaml(id: string, rawYaml: string): Promise<PipelineLibraryEntry> {
    const parsed = parsePipelineYaml(id, rawYaml)
    if (!parsed.definition || parsed.issues.length > 0) {
      throw workstreamError('pipeline_invalid', `Pipeline "${id}" is invalid.`, {
        issues: parsed.issues
      })
    }

    const existing = await this.readAllEntries()
    const filePath = this.pathFor(id)
    const candidate: PipelineLibraryEntry = {
      id,
      filePath,
      rawYaml,
      valid: true,
      definition: parsed.definition,
      issues: [],
      updatedAt: this.now().toISOString()
    }
    const library = validatePipelineLibrary([
      ...existing.filter((entry) => entry.id !== id),
      candidate
    ])
    const validated = library.find((entry) => entry.id === id)
    if (!validated || !validated.valid || validated.issues.length > 0) {
      throw workstreamError('pipeline_invalid', `Pipeline "${id}" is invalid.`, {
        issues: validated?.issues ?? []
      })
    }

    await writeFileAtomic(filePath, rawYaml)
    const writtenStat = await stat(filePath)
    const result: PipelineLibraryEntry = {
      ...validated,
      updatedAt: writtenStat.mtime.toISOString()
    }
    this.notifyChanged()
    return result
  }
}
