import type { Context, Registry } from '@quirky/plugin-sdk'
import { z } from 'zod'
import {
  definitionsListParams,
  operationsGetParams,
  runsChangesParams,
  runsGetParams,
  runsListParams
} from './contracts/pipelines-exports-v1'
import type { RunHistoryStore } from './history/run-history'
import type { DefinitionLibrary } from './library/definition-library'
import type { PipelinesDb } from './store/pipelines-db'

export type OpenedPluginContext = {
  db: PipelinesDb
  library: DefinitionLibrary
  history: RunHistoryStore
  approved: Set<string>
}

export function registerProviderCommands(
  registry: Registry,
  deps: {
    openContextDb: (context: Context) => Promise<OpenedPluginContext>
    requireProject: (approved: Set<string>, projectKey: string) => string
    syncProjectUsage: (
      context: Context,
      history: RunHistoryStore,
      projectKey: string
    ) => Promise<void>
  }
): void {
  const singleProject = (context: Context, approved: Set<string>): string => {
    const caller = context.invocation
    if (!caller || caller.kind !== 'plugin' || caller.projectKeys.length !== 1) {
      throw new Error('scope_denied')
    }
    return deps.requireProject(approved, caller.projectKeys[0]!)
  }

  registry.command('provide.definitions.list', async (context, rawInput) => {
    const { cursor, limit } = definitionsListParams.parse(rawInput ?? {})
    const { db, library, approved } = await deps.openContextDb(context)
    try {
      const projectKey = singleProject(context, approved)
      const all = library
        .list(projectKey)
        .filter((d) => d.valid && d.definition)
        .map((d) => ({ id: d.id, revision: d.revision, digest: d.digest, title: d.name }))
      const offset = cursor ? all.findIndex((i) => i.id === cursor) + 1 : 0
      const items = all.slice(offset, offset + limit)
      return {
        items,
        cursor: offset + items.length < all.length ? (items.at(-1)?.id ?? null) : null
      }
    } finally {
      db.close()
    }
  })

  registry.command('provide.definitions.get', async (context, rawInput) => {
    const { id } = z.strictObject({ id: z.string().min(1) }).parse(rawInput)
    const { db, library, approved } = await deps.openContextDb(context)
    try {
      return { definition: library.get(singleProject(context, approved), id) }
    } finally {
      db.close()
    }
  })

  registry.command('provide.definitions.revisions', async (context, rawInput) => {
    const { id } = z.strictObject({ id: z.string().min(1) }).parse(rawInput)
    const { db, library, approved } = await deps.openContextDb(context)
    try {
      return { revisions: library.listRevisions(singleProject(context, approved), id) }
    } finally {
      db.close()
    }
  })

  registry.command('provide.definitions.proposeEdit', async (context, rawInput) => {
    const { id, rawYaml, expectedRevision } = z
      .strictObject({
        id: z.string().min(1),
        rawYaml: z.string().min(1),
        expectedRevision: z.number().int().positive()
      })
      .parse(rawInput)
    const { db, library, approved } = await deps.openContextDb(context)
    try {
      const projectKey = singleProject(context, approved)
      const current = library.get(projectKey, id)
      if (!current) {
        return { ok: false, code: 'not_found' }
      }
      if (current.revision !== expectedRevision) {
        return { ok: false, code: 'revision_conflict', currentRevision: current.revision }
      }
      const validated = library.validateImportYaml(id, rawYaml)
      return {
        ok: validated.definition !== null && validated.issues.length === 0,
        issues: validated.issues,
        currentRevision: current.revision
      }
    } finally {
      db.close()
    }
  })

  registry.command('provide.workflows.catalog', async (context) => {
    const { db, library, approved } = await deps.openContextDb(context)
    try {
      const projectKey = singleProject(context, approved)
      return {
        items: library.list(projectKey).map((d) => ({
          id: d.id,
          valid: d.valid,
          definition: d.definition
        }))
      }
    } finally {
      db.close()
    }
  })

  registry.command('provide.runs.list', async (context, rawInput) => {
    const query = runsListParams.parse(rawInput ?? {})
    const { db, history, approved } = await deps.openContextDb(context)
    try {
      const projectKey = singleProject(context, approved)
      await deps.syncProjectUsage(context, history, projectKey)
      return history.listRuns(projectKey, query)
    } finally {
      db.close()
    }
  })

  registry.command('provide.runs.get', async (context, rawInput) => {
    const { runId } = runsGetParams.parse(rawInput)
    const { db, history, approved } = await deps.openContextDb(context)
    try {
      const projectKey = singleProject(context, approved)
      await deps.syncProjectUsage(context, history, projectKey)
      const detail = history.getRunDetail(projectKey, runId)
      if (!detail) {
        throw new Error('not_found')
      }
      return detail
    } finally {
      db.close()
    }
  })

  registry.command('provide.runs.changes', async (context, rawInput) => {
    const query = runsChangesParams.parse(rawInput ?? {})
    const { db, history, approved } = await deps.openContextDb(context)
    try {
      return history.listRunChanges(singleProject(context, approved), query)
    } finally {
      db.close()
    }
  })

  registry.command('provide.operations.get', async (_ctx, rawInput) => {
    const { operationId } = operationsGetParams.parse(rawInput)
    return { status: 'missing', operationId }
  })
  registry.command('provide.runs.start', async (_ctx, rawInput) => {
    const op = z.object({ operationId: z.string() }).parse(rawInput)
    return { status: 'refused', operationId: op.operationId, reason: 'execution_unavailable' }
  })
  registry.command('provide.runs.preflight', async () => ({
    available: false,
    reason: 'execution_unavailable'
  }))
  registry.command('provide.runs.stop', async () => ({
    stopped: false,
    reason: 'execution_unavailable'
  }))
  registry.command('provide.workflows.find', async () => ({ state: 'none' }))
  registry.command('provide.workflows.launch', async () => ({
    status: 'refused',
    code: 'execution_unavailable',
    reason: 'Pipeline execution engine is not enabled yet'
  }))
  registry.command('provide.workflows.resume', async () => ({
    status: 'refused',
    code: 'execution_unavailable',
    reason: 'Pipeline execution engine is not enabled yet'
  }))
  registry.command('provide.workflows.status', async () => ({ state: 'gone' }))
}
