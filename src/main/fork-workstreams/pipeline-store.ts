import { randomUUID } from 'node:crypto'
import { mkdirSync, statSync, watch, writeFileSync, type Dirent, type FSWatcher } from 'node:fs'
import { link, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { parseDocument } from 'yaml'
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
  PipelineGateOverridesByStage,
  PipelineLibraryEntry,
  PipelineStarterKind,
  RepoGateOverrideCheck
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import { isPlainRecord } from '../../shared/fork-workstreams/pipeline-validation'
import { authorizeRepoGateOverride, verifyRepoGateOverride } from './pipeline-gate-repo-overrides'
import { workstreamError } from './workstream-escalation-port'
import { fileErrorCode } from './workstream-folder'

export function pipelinesRootForWorkspaceDir(workspaceDir: string): string {
  return join(dirname(workspaceDir), 'pipelines')
}
// Why: this file lives with the owner-managed pipeline library, never in a repo, so repo content alone cannot authorize a gate command.
export function pipelineGateOverridesPathForWorkspaceDir(workspaceDir: string): string {
  return join(dirname(workspaceDir), 'pipeline-gate-overrides.yaml')
}
function parseRepoGateOverrides(content: string, repoId: string): PipelineGateOverridesByStage {
  let root: unknown
  try {
    const document = parseDocument(content, {
      keepSourceTokens: false,
      merge: true,
      logLevel: 'silent',
      prettyErrors: false,
      uniqueKeys: true
    })
    if (document.errors.length > 0) {
      return {}
    }
    root = document.toJS()
  } catch {
    return {}
  }
  const rootRecord = isPlainRecord(root) ? root : null
  if (!rootRecord || (rootRecord.version !== undefined && rootRecord.version !== 1)) {
    return {}
  }
  const repos = isPlainRecord(rootRecord.repos) ? rootRecord.repos : null
  const repo = repos && isPlainRecord(repos[repoId]) ? repos[repoId] : null
  const stages = repo && isPlainRecord(repo.stages) ? repo.stages : null
  if (!stages) {
    return {}
  }
  const overrides: PipelineGateOverridesByStage = {}
  for (const [stageId, rawStage] of Object.entries(stages)) {
    if (!isPlainRecord(rawStage) || !stageId.trim()) {
      continue
    }
    const stage = rawStage
    const rawCheck = stage.check
    const check: RepoGateOverrideCheck | undefined =
      rawCheck === 'shell' || rawCheck === 'tests-pass' || rawCheck === 'draft-pr-open'
        ? rawCheck
        : undefined
    if (rawCheck !== undefined && check === undefined) {
      continue
    }
    const rawCommand = stage.command
    const command = typeof rawCommand === 'string' && rawCommand.trim() ? rawCommand : undefined
    if (rawCommand !== undefined && command === undefined) {
      continue
    }
    const rawTimeout = stage.timeoutSeconds
    const timeoutSeconds =
      typeof rawTimeout === 'number' &&
      Number.isInteger(rawTimeout) &&
      rawTimeout >= 1 &&
      !(rawTimeout > 86400)
        ? rawTimeout
        : undefined
    if (rawTimeout !== undefined && timeoutSeconds === undefined) {
      continue
    }
    if (check === undefined && command === undefined) {
      continue
    }
    if ((check === 'shell' || check === 'tests-pass') && command === undefined) {
      continue
    }
    overrides[stageId] = authorizeRepoGateOverride({
      repoId,
      ...(check !== undefined ? { check } : {}),
      ...(command !== undefined ? { command } : {}),
      ...(timeoutSeconds !== undefined ? { timeoutSeconds } : {})
    })
  }
  return overrides
}
export function withRepoGateOverrides(
  definition: PipelineDefinition,
  repoId: string,
  overridesByStage: PipelineGateOverridesByStage
): PipelineDefinition {
  const stages = definition.stages.map((stage) => {
    const override = overridesByStage[stage.id]
    if (!override || override.repoId !== repoId || !verifyRepoGateOverride(override)) {
      return stage
    }
    if (stage.gate.kind !== 'evidence') {
      return stage
    }
    if (stage.gate.check === 'test-fails-now' || stage.gate.check === 'fails-at-base-passes-now') {
      return stage
    }
    const existing = (stage.gate.repoGateOverrides ?? []).filter(
      (candidate) => candidate.repoId !== repoId
    )
    return {
      ...stage,
      gate: { ...stage.gate, repoGateOverrides: [...existing, override] }
    }
  })
  return { ...definition, stages }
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

  gateOverridesForRepo = async (repoId: string) => {
    const empty: PipelineGateOverridesByStage = {}
    if (!repoId.trim()) {
      return empty
    }
    return this.serialize(async () => {
      const path = pipelineGateOverridesPathForWorkspaceDir(this.getWorkspaceDir())
      let content: string
      try {
        content = await readFile(path, 'utf8')
      } catch (error) {
        if (fileErrorCode(error) !== 'ENOENT') {
          console.warn('[pipelines] Could not read pipeline gate overrides:', error)
        }
        return empty
      }
      return parseRepoGateOverrides(content, repoId)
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
