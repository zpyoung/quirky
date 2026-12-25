import type { Context, Registry } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { definitionsListParams } from './contracts/pipelines-exports-v1'
import type { OpenedPluginContext } from './worker-providers'

export function registerDefinitionProviders(
  registry: Registry,
  openContextDb: (context: Context) => Promise<OpenedPluginContext>,
  singleProject: (context: Context, approved: Set<string>) => string
): void {
  registry.command('provide.definitions.list', async (context, rawInput) => {
    const { cursor, limit } = definitionsListParams.parse(rawInput ?? {})
    const opened = await openContextDb(context)
    try {
      const projectKey = singleProject(context, opened.approved)
      const all = opened.library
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
      opened.db.close()
    }
  })

  registry.command('provide.definitions.get', async (context, rawInput) => {
    const { id } = z.strictObject({ id: z.string().min(1) }).parse(rawInput)
    const opened = await openContextDb(context)
    try {
      return { definition: opened.library.get(singleProject(context, opened.approved), id) }
    } finally {
      opened.db.close()
    }
  })

  registry.command('provide.definitions.revisions', async (context, rawInput) => {
    const { id } = z.strictObject({ id: z.string().min(1) }).parse(rawInput)
    const opened = await openContextDb(context)
    try {
      return {
        revisions: opened.library.listRevisions(singleProject(context, opened.approved), id)
      }
    } finally {
      opened.db.close()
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
    const opened = await openContextDb(context)
    try {
      const projectKey = singleProject(context, opened.approved)
      const current = opened.library.get(projectKey, id)
      if (!current) {
        return { ok: false, code: 'not_found' }
      }
      if (current.revision !== expectedRevision) {
        return { ok: false, code: 'revision_conflict', currentRevision: current.revision }
      }
      const validated = opened.library.validateImportYaml(id, rawYaml)
      return {
        ok: validated.definition !== null && validated.issues.length === 0,
        issues: validated.issues,
        currentRevision: current.revision
      }
    } finally {
      opened.db.close()
    }
  })
}
