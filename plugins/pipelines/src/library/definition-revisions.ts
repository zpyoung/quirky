import { diffYamlRevisions, parsePipelineYaml } from '../domain/pipeline-yaml'
import { sha256Hex, type PipelinesDb } from '../store/pipelines-db'
import { validateLibraryDefaults } from '../domain/pipeline-schema'
import {
  isEditedOutside,
  readDefinitionYamlFile,
  writeDefinitionYamlAtomic
} from './definition-yaml-files'

export type DefinitionRevisionEntry = {
  id: string
  revision: number
  digest: string
  rawYaml: string
  action: 'seed' | 'create' | 'edit' | 'archive' | 'restore'
  actor: string
  summary: string
  createdAt: number
}

type RevisionRow = {
  id: string
  revision: number
  digest: string
  raw_yaml: string
  action: DefinitionRevisionEntry['action']
  actor: string
  summary: string
  created_at: number
}

export function insertDefinitionRevision(
  store: PipelinesDb,
  projectKey: string,
  entry: DefinitionRevisionEntry
): void {
  store.db
    .prepare(
      `INSERT INTO definition_revisions(
         project_key, id, revision, digest, raw_yaml, action, actor, summary, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      projectKey,
      entry.id,
      entry.revision,
      entry.digest,
      entry.rawYaml,
      entry.action,
      entry.actor,
      entry.summary,
      entry.createdAt
    )
}

export function listDefinitionRevisions(
  store: PipelinesDb,
  projectKey: string,
  id: string
): DefinitionRevisionEntry[] {
  const rows = store.db
    .prepare(
      `SELECT id, revision, digest, raw_yaml, action, actor, summary, created_at
       FROM definition_revisions
       WHERE project_key = ? AND id = ?
       ORDER BY revision DESC`
    )
    .all(projectKey, id) as RevisionRow[]
  return rows.map((row) => ({
    id: row.id,
    revision: row.revision,
    digest: row.digest,
    rawYaml: row.raw_yaml,
    action: row.action,
    actor: row.actor,
    summary: row.summary,
    createdAt: row.created_at
  }))
}

export function diffDefinitionRevisions(
  store: PipelinesDb,
  projectKey: string,
  id: string,
  fromRevision: number,
  toRevision: number
): { fromRevision: number; toRevision: number; diff: string } | null {
  const revisions = listDefinitionRevisions(store, projectKey, id)
  const from = revisions.find((r) => r.revision === fromRevision)
  const to = revisions.find((r) => r.revision === toRevision)
  if (!from || !to) {
    return null
  }
  return {
    fromRevision,
    toRevision,
    diff: diffYamlRevisions(from.rawYaml, to.rawYaml)
  }
}

export function restoreDefinitionRevision(
  store: PipelinesDb,
  projectKey: string,
  input: {
    id: string
    targetRevision: number
    expectedRevision: number
    actor: string
    persistFiles: boolean
    nowMs: number
  }
):
  | { ok: true }
  | {
      ok: false
      code: 'not_found' | 'revision_conflict' | 'external_edit_conflict' | 'invalid_definition'
      message: string
      details?: Record<string, unknown>
    } {
  return store.transaction(() => {
    const current = store.db
      .prepare('SELECT revision, file_sha256 FROM definitions WHERE project_key = ? AND id = ?')
      .get(projectKey, input.id) as { revision: number; file_sha256: string } | undefined
    if (!current) {
      return { ok: false, code: 'not_found', message: `Pipeline "${input.id}" not found.` }
    }
    if (current.revision !== input.expectedRevision) {
      return {
        ok: false,
        code: 'revision_conflict',
        message: `Expected revision ${input.expectedRevision}, found ${current.revision}.`
      }
    }
    if (
      input.persistFiles &&
      isEditedOutside(
        readDefinitionYamlFile(store.profileDir, projectKey, input.id),
        current.file_sha256
      )
    ) {
      return {
        ok: false,
        code: 'external_edit_conflict',
        message: 'Pipeline file changed on disk since last load.'
      }
    }
    const target = store.db
      .prepare(
        'SELECT raw_yaml FROM definition_revisions WHERE project_key = ? AND id = ? AND revision = ?'
      )
      .get(projectKey, input.id, input.targetRevision) as { raw_yaml: string } | undefined
    if (!target) {
      return {
        ok: false,
        code: 'not_found',
        message: `Revision ${input.targetRevision} not found.`
      }
    }
    const { definition, issues } = parsePipelineYaml(input.id, target.raw_yaml)
    if (!definition || issues.length > 0) {
      return {
        ok: false,
        code: 'invalid_definition',
        message: issues[0]?.message ?? 'Target revision fails current schema validation.',
        details: { issues }
      }
    }
    const others = store.db
      .prepare(
        'SELECT id, raw_yaml FROM definitions WHERE project_key = ? AND id <> ? AND archived_at IS NULL'
      )
      .all(projectKey, input.id)
      .map((row) => ({ id: String(row.id), rawYaml: String(row.raw_yaml) }))
    const defaultIssues = validateLibraryDefaults([
      { id: input.id, definition },
      ...others.map((row) => ({
        id: row.id,
        definition: parsePipelineYaml(row.id, row.rawYaml).definition
      }))
    ]).get(input.id)
    if (defaultIssues?.length) {
      return {
        ok: false,
        code: 'invalid_definition',
        message: defaultIssues[0]!.message,
        details: { issues: defaultIssues }
      }
    }
    const nextRevision = current.revision + 1
    const digest = sha256Hex(target.raw_yaml)
    if (input.persistFiles) {
      writeDefinitionYamlAtomic(
        store.profileDir,
        projectKey,
        input.id,
        target.raw_yaml,
        input.nowMs
      )
    }
    store.db
      .prepare(
        `UPDATE definitions
         SET revision = ?, digest = ?, name = ?, description = ?, default_for_json = ?,
             raw_yaml = ?, file_sha256 = ?, valid = 1, issues_json = '[]',
             archived_at = NULL, updated_at = ?
         WHERE project_key = ? AND id = ?`
      )
      .run(
        nextRevision,
        digest,
        definition.name,
        definition.description,
        JSON.stringify(definition.defaultFor),
        target.raw_yaml,
        digest,
        input.nowMs,
        projectKey,
        input.id
      )
    insertDefinitionRevision(store, projectKey, {
      id: input.id,
      revision: nextRevision,
      digest,
      rawYaml: target.raw_yaml,
      action: 'restore',
      actor: input.actor,
      summary: `Restored revision ${input.targetRevision}`,
      createdAt: input.nowMs
    })
    return { ok: true }
  })
}
