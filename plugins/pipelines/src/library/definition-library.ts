import {
  PIPELINE_ID_REGEX,
  validateLibraryDefaults,
  type PipelineDefinition,
  type PipelineValidationIssue
} from '../domain/pipeline-schema'
import {
  definitionYamlPath,
  isEditedOutside,
  projectYamlDir,
  readDefinitionYamlFile,
  writeDefinitionYamlAtomic,
  type DefinitionYamlFile
} from './definition-yaml-files'
import { INITIAL_STARTERS } from '../domain/pipeline-starters'
import {
  applyPipelinePatchToYaml,
  diffYamlRevisions,
  parsePipelineYaml,
  withStageHandoffChange,
  type StageHandoffChange,
  type StageHandoffPlace
} from '../domain/pipeline-yaml'
import type { TierOverrides } from '../domain/model-families'
import { sha256Hex, type PipelinesDb } from '../store/pipelines-db'
import {
  diffDefinitionRevisions,
  insertDefinitionRevision,
  listDefinitionRevisions,
  restoreDefinitionRevision,
  type DefinitionRevisionEntry
} from './definition-revisions'
import { LibraryError } from './library-error'
import { validated } from './definition-change'
import { newDefinitionYaml, type NewDefinition } from './new-definition-yaml'
import { TestCommandOverrides } from './test-command-overrides'
import { readTierOverrides, saveTierOverrides } from './tier-overrides'

export type { DefinitionRevisionEntry } from './definition-revisions'
export { LibraryError } from './library-error'

export type StoredDefinition = {
  id: string
  revision: number
  digest: string
  name: string
  description: string
  defaultFor: string[]
  rawYaml: string
  valid: boolean
  issues: PipelineValidationIssue[]
  definition: PipelineDefinition | null
  archivedAt: number | null
  updatedAt: number
  externalEditDetected: boolean
}

type DefinitionRow = {
  project_key: string
  id: string
  revision: number
  digest: string
  name: string
  description: string
  default_for_json: string
  raw_yaml: string
  file_sha256: string
  valid: number
  issues_json: string
  archived_at: number | null
  updated_at: number
}

export class DefinitionLibrary {
  readonly testCommands: TestCommandOverrides
  private readonly persistFiles: boolean
  private readonly nowMs: () => number

  constructor(
    private readonly store: PipelinesDb,
    options?: { persistFiles?: boolean; nowMs?: () => number }
  ) {
    this.persistFiles = options?.persistFiles ?? true
    this.nowMs = options?.nowMs ?? Date.now
    this.testCommands = new TestCommandOverrides(store)
  }

  yamlDir(projectKey: string): string {
    return projectYamlDir(this.store.profileDir, projectKey)
  }

  yamlPath(projectKey: string, id: string): string {
    if (!PIPELINE_ID_REGEX.test(id)) {
      throw new LibraryError('invalid_id', `Invalid pipeline id "${id}".`)
    }
    return definitionYamlPath(this.store.profileDir, projectKey, id)
  }

  /** Seeds built-in starters once per project. Deleted/archived starters are never recreated. */
  ensureSeeded(projectKey: string): void {
    const flagKey = `starters_seeded:${projectKey}`
    if (this.store.getMeta(flagKey) === '1') {
      return
    }
    this.store.transaction(() => {
      if (this.store.getMeta(flagKey) === '1') {
        return
      }
      const now = this.nowMs()
      for (const starter of INITIAL_STARTERS) {
        this.insertInitialDefinition(projectKey, starter.id, starter.yaml, 'seed', 'system', now)
      }
      this.store.setMeta(flagKey, '1')
    })
  }

  list(projectKey: string, options?: { includeArchived?: boolean }): StoredDefinition[] {
    this.ensureSeeded(projectKey)
    const rows = this.store.db
      .prepare(
        options?.includeArchived
          ? 'SELECT * FROM definitions WHERE project_key = ? ORDER BY id ASC'
          : 'SELECT * FROM definitions WHERE project_key = ? AND archived_at IS NULL ORDER BY id ASC'
      )
      .all(projectKey) as DefinitionRow[]
    const mapped = rows.map((row) => this.hydrateRow(projectKey, row))
    const crossIssues = validateLibraryDefaults(
      mapped
        .filter((m) => m.archivedAt === null)
        .map((m) => ({ id: m.id, definition: m.definition }))
    )
    return mapped.map((entry) => {
      const extra = crossIssues.get(entry.id)
      if (!extra?.length) {
        return entry
      }
      return {
        ...entry,
        valid: false,
        issues: [...entry.issues, ...extra]
      }
    })
  }

  get(projectKey: string, id: string): StoredDefinition | null {
    this.ensureSeeded(projectKey)
    const row = this.store.db
      .prepare('SELECT * FROM definitions WHERE project_key = ? AND id = ?')
      .get(projectKey, id) as DefinitionRow | undefined
    if (!row) {
      return null
    }
    return this.hydrateRow(projectKey, row)
  }

  create(projectKey: string, input: NewDefinition & { actor: string }): StoredDefinition {
    this.ensureSeeded(projectKey)
    if (!PIPELINE_ID_REGEX.test(input.id)) {
      throw new LibraryError('invalid_id', `Invalid pipeline id "${input.id}".`)
    }
    return this.createFromYaml(projectKey, input.id, newDefinitionYaml(input), input.actor)
  }

  importYaml(projectKey: string, id: string, rawYaml: string, actor: string): StoredDefinition {
    this.ensureSeeded(projectKey)
    validated(this, projectKey, id, rawYaml)
    return this.createFromYaml(projectKey, id, rawYaml, actor)
  }

  private createFromYaml(
    projectKey: string,
    id: string,
    rawYaml: string,
    actor: string
  ): StoredDefinition {
    return this.store.transaction(() => {
      const existing = this.store.db
        .prepare('SELECT id FROM definitions WHERE project_key = ? AND id = ?')
        .get(projectKey, id)
      if (existing) {
        throw new LibraryError('already_exists', `Pipeline "${id}" already exists.`)
      }
      this.requireUnusedFile(projectKey, id)
      const now = this.nowMs()
      this.insertInitialDefinition(projectKey, id, rawYaml, 'create', actor, now)
      return this.get(projectKey, id)!
    })
  }

  /** Refuses an id whose YAML file already exists, since creating it would adopt that file. */
  requireUnusedFile(projectKey: string, id: string): void {
    if (this.readFile(projectKey, id).status !== 'missing') {
      throw new LibraryError(
        'already_exists',
        `A file for "${id}" already exists. Move or rename ${this.yamlPath(projectKey, id)}, or choose another id.`
      )
    }
  }

  /** Saves raw YAML with CAS expectedRevision and external-edit detection (#1014). */
  saveYaml(
    projectKey: string,
    input: {
      id: string
      rawYaml: string
      expectedRevision: number
      actor: string
      summary?: string
      /** Digest of the outside edit the caller reviewed and agreed to replace. */
      reviewedFileDigest?: string
    }
  ): StoredDefinition {
    this.ensureSeeded(projectKey)
    return this.store.transaction(() => {
      const row = this.store.db
        .prepare('SELECT * FROM definitions WHERE project_key = ? AND id = ?')
        .get(projectKey, input.id) as DefinitionRow | undefined
      if (!row) {
        throw new LibraryError('not_found', `Pipeline "${input.id}" not found.`)
      }
      if (row.revision !== input.expectedRevision) {
        throw new LibraryError(
          'revision_conflict',
          `Expected revision ${input.expectedRevision}, found ${row.revision}.`,
          { currentRevision: row.revision }
        )
      }
      const file = this.readFile(projectKey, input.id)
      const reviewed = file.status === 'read' && file.digest === input.reviewedFileDigest
      if (isEditedOutside(file, row.file_sha256) && !reviewed) {
        throw new LibraryError(
          'external_edit_conflict',
          'Pipeline file changed on disk since last load.'
        )
      }
      const { definition, issues } = parsePipelineYaml(input.id, input.rawYaml)
      const valid = definition !== null && issues.length === 0
      const nextRevision = row.revision + 1
      const digest = sha256Hex(input.rawYaml)
      const now = this.nowMs()
      this.writeYamlAtomically(projectKey, input.id, input.rawYaml)
      this.store.db
        .prepare(
          `UPDATE definitions
           SET revision = ?, digest = ?, name = ?, description = ?, default_for_json = ?,
               raw_yaml = ?, file_sha256 = ?, valid = ?, issues_json = ?, updated_at = ?
           WHERE project_key = ? AND id = ?`
        )
        .run(
          nextRevision,
          digest,
          definition?.name ?? row.name,
          definition?.description ?? row.description,
          JSON.stringify(definition?.defaultFor ?? []),
          input.rawYaml,
          digest,
          valid ? 1 : 0,
          JSON.stringify(issues),
          now,
          projectKey,
          input.id
        )
      insertDefinitionRevision(this.store, projectKey, {
        id: input.id,
        revision: nextRevision,
        digest,
        rawYaml: input.rawYaml,
        action: 'edit',
        actor: input.actor,
        summary: input.summary ?? 'Updated pipeline YAML',
        createdAt: now
      })
      return this.get(projectKey, input.id)!
    })
  }

  /** Saves form edits while preserving YAML comments via AST patching. */
  saveDefinition(
    projectKey: string,
    input: {
      definition: PipelineDefinition
      baseYaml?: string
      expectedRevision: number
      actor: string
      summary?: string
    }
  ): StoredDefinition {
    const current = this.get(projectKey, input.definition.id)
    if (!current) {
      throw new LibraryError('not_found', `Pipeline "${input.definition.id}" not found.`)
    }
    const patchedYaml = applyPipelinePatchToYaml(
      input.baseYaml ?? current.rawYaml,
      input.definition
    )
    validated(this, projectKey, input.definition.id, patchedYaml)
    return this.saveYaml(projectKey, {
      id: input.definition.id,
      rawYaml: patchedYaml,
      expectedRevision: input.expectedRevision,
      actor: input.actor,
      summary: input.summary ?? 'Updated pipeline definition'
    })
  }

  saveStageHandoff(
    projectKey: string,
    input: StageHandoffPlace & {
      id: string
      change: StageHandoffChange
      expectedRevision: number
      actor: string
    }
  ): StoredDefinition {
    const current = this.get(projectKey, input.id)
    const rawYaml = current && withStageHandoffChange(current.rawYaml, input, input.change)
    if (!rawYaml) {
      throw new LibraryError('not_found', `Stage "${input.stageId}" not found.`)
    }
    return this.saveYaml(projectKey, {
      id: input.id,
      rawYaml,
      expectedRevision: input.expectedRevision,
      actor: input.actor,
      summary: 'Changed what new agent sessions inherit'
    })
  }

  /** Archives a pipeline definition as a durable revision (#1014). */
  archive(
    projectKey: string,
    input: { id: string; expectedRevision: number; actor: string }
  ): StoredDefinition {
    this.ensureSeeded(projectKey)
    return this.store.transaction(() => {
      const row = this.store.db
        .prepare('SELECT * FROM definitions WHERE project_key = ? AND id = ?')
        .get(projectKey, input.id) as DefinitionRow | undefined
      if (!row) {
        throw new LibraryError('not_found', `Pipeline "${input.id}" not found.`)
      }
      if (row.revision !== input.expectedRevision) {
        throw new LibraryError(
          'revision_conflict',
          `Expected revision ${input.expectedRevision}, found ${row.revision}.`
        )
      }
      const nextRevision = row.revision + 1
      const now = this.nowMs()
      this.store.db
        .prepare(
          'UPDATE definitions SET revision = ?, archived_at = ?, updated_at = ? WHERE project_key = ? AND id = ?'
        )
        .run(nextRevision, now, now, projectKey, input.id)
      insertDefinitionRevision(this.store, projectKey, {
        id: input.id,
        revision: nextRevision,
        digest: row.digest,
        rawYaml: row.raw_yaml,
        action: 'archive',
        actor: input.actor,
        summary: 'Archived pipeline',
        createdAt: now
      })
      return this.get(projectKey, input.id)!
    })
  }

  /** Lists immutable revision history for a pipeline (#1014). */
  listRevisions(projectKey: string, id: string): DefinitionRevisionEntry[] {
    this.ensureSeeded(projectKey)
    return listDefinitionRevisions(this.store, projectKey, id)
  }

  /** Computes a serialized YAML diff between two stored revisions (#1014). */
  diffRevisions(
    projectKey: string,
    id: string,
    fromRevision: number,
    toRevision: number
  ): { fromRevision: number; toRevision: number; diff: string } {
    this.ensureSeeded(projectKey)
    const diff = diffDefinitionRevisions(this.store, projectKey, id, fromRevision, toRevision)
    if (!diff) {
      throw new LibraryError('not_found', 'Requested revision not found.')
    }
    return diff
  }

  /** The file's text and how it differs from Quirky's version, or null when they match. */
  readExternalEdit(
    projectKey: string,
    id: string
  ): { digest: string; rawYaml: string; diff: string } | null {
    const current = this.get(projectKey, id)
    const file = this.readFile(projectKey, id)
    if (!current?.externalEditDetected || file.status === 'missing') {
      return null
    }
    if (file.status === 'unreadable') {
      throw new LibraryError('external_edit_conflict', 'Pipeline file could not be read.')
    }
    return {
      digest: file.digest,
      rawYaml: file.rawYaml,
      diff: diffYamlRevisions(current.rawYaml, file.rawYaml)
    }
  }

  /** Restores a prior revision as a new validated revision, unarchiving if needed (#1014). */
  restoreRevision(
    projectKey: string,
    input: { id: string; targetRevision: number; expectedRevision: number; actor: string }
  ): StoredDefinition {
    this.ensureSeeded(projectKey)
    const outcome = restoreDefinitionRevision(this.store, projectKey, {
      ...input,
      persistFiles: this.persistFiles,
      nowMs: this.nowMs()
    })
    if (!outcome.ok) {
      throw new LibraryError(outcome.code, outcome.message, outcome.details)
    }
    return this.get(projectKey, input.id)!
  }

  /** Validates explicitly opened YAML text without ever auto-running it. */
  validateImportYaml(id: string, rawYaml: string) {
    return parsePipelineYaml(id, rawYaml)
  }

  getTierOverrides(projectKey: string): TierOverrides {
    return readTierOverrides(this.store, projectKey)
  }

  setTierOverrides(projectKey: string, overrides: TierOverrides): TierOverrides {
    return saveTierOverrides(this.store, projectKey, overrides, this.nowMs())
  }

  private insertInitialDefinition(
    projectKey: string,
    id: string,
    starterYaml: string,
    action: 'seed' | 'create',
    actor: string,
    now: number
  ): void {
    const file = this.readFile(projectKey, id)
    const rawYaml = file.status === 'read' ? file.rawYaml : starterYaml
    const { definition, issues } = parsePipelineYaml(id, rawYaml)
    const digest = sha256Hex(rawYaml)
    if (file.status === 'missing') {
      this.writeYamlAtomically(projectKey, id, rawYaml)
    }
    this.store.db
      .prepare(
        `INSERT INTO definitions(
           project_key, id, revision, digest, name, description, default_for_json,
           raw_yaml, file_sha256, valid, issues_json, archived_at, updated_at
         ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`
      )
      .run(
        projectKey,
        id,
        digest,
        definition?.name ?? id,
        definition?.description ?? '',
        JSON.stringify(definition?.defaultFor ?? []),
        rawYaml,
        digest,
        definition && issues.length === 0 ? 1 : 0,
        JSON.stringify(issues),
        now
      )
    insertDefinitionRevision(this.store, projectKey, {
      id,
      revision: 1,
      digest,
      rawYaml,
      action,
      actor,
      summary:
        file.status === 'read'
          ? 'Kept the existing file'
          : action === 'seed'
            ? 'Seeded built-in starter'
            : 'Created pipeline',
      createdAt: now
    })
  }

  private hydrateRow(projectKey: string, row: DefinitionRow): StoredDefinition {
    const externalEditDetected = isEditedOutside(this.readFile(projectKey, row.id), row.file_sha256)
    const parsed = parsePipelineYaml(row.id, row.raw_yaml)
    return {
      id: row.id,
      revision: row.revision,
      digest: row.digest,
      name: row.name,
      description: row.description,
      defaultFor: JSON.parse(row.default_for_json) as string[],
      rawYaml: row.raw_yaml,
      valid: row.valid === 1 && parsed.definition !== null && parsed.issues.length === 0,
      issues: parsed.issues,
      definition: parsed.definition,
      archivedAt: row.archived_at,
      updatedAt: row.updated_at,
      externalEditDetected
    }
  }

  private readFile(projectKey: string, id: string): DefinitionYamlFile {
    return this.persistFiles
      ? readDefinitionYamlFile(this.store.profileDir, projectKey, id)
      : { status: 'missing' }
  }

  private writeYamlAtomically(projectKey: string, id: string, rawYaml: string): void {
    if (this.persistFiles) {
      writeDefinitionYamlAtomic(this.store.profileDir, projectKey, id, rawYaml, this.nowMs())
    }
  }
}
