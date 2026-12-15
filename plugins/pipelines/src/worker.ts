import { definePlugin, type Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { runsListParams } from './contracts/pipelines-exports-v1'
import { pipelineDefinitionSchema } from './domain/pipeline-schema'
import { RunHistoryStore } from './history/run-history'
import { DefinitionLibrary } from './library/definition-library'
import { PipelinesDb } from './store/pipelines-db'
import { registerProviderCommands } from './worker-providers'

let disposed = false

async function openContextDb(context: Context): Promise<{
  db: PipelinesDb
  library: DefinitionLibrary
  history: RunHistoryStore
  approved: Set<string>
}> {
  if (disposed) {
    throw new Error('stale_generation')
  }
  const caller = context.invocation
  if (!caller || !caller.projectKeys.length) {
    throw new Error('scope_denied')
  }
  const catalog = await context.projects.catalog()
  const approved = new Set(catalog.approved.filter((key) => caller.projectKeys.includes(key)))
  if (!approved.size) {
    throw new Error('scope_denied')
  }
  const { path, generation } = await context.profile.directory()
  if (!generation || disposed) {
    throw new Error('stale_generation')
  }
  const db = new PipelinesDb(path, {
    checkFence: () => {
      if (disposed) {
        throw new Error('stale_generation')
      }
    }
  })
  return {
    db,
    library: new DefinitionLibrary(db),
    history: new RunHistoryStore(db),
    approved
  }
}

function requireProject(approved: Set<string>, projectKey: string): string {
  if (!approved.has(projectKey)) {
    throw new Error('scope_denied')
  }
  return projectKey
}

async function checkWorkstreamsAvailable(
  context: Context,
  projectKey: string
): Promise<{ available: boolean; reason?: string }> {
  try {
    const res = await context.availability.check({
      pluginKey: 'quirky.workstreams',
      projectKey,
      name: 'scope.acquire',
      version: 1
    })
    return res.available ? { available: true } : { available: false, reason: res.reason }
  } catch {
    return { available: false, reason: 'not_enabled' }
  }
}

async function syncProjectUsage(
  context: Context,
  history: RunHistoryStore,
  projectKey: string
): Promise<void> {
  if (!context.agentUsage) {
    return
  }
  let cursor = history.getUsageCursor(projectKey) ?? undefined
  for (let pageCount = 0; pageCount < 10; pageCount++) {
    let page
    try {
      page = await context.agentUsage.changes({ projectKey, cursor, limit: 100 })
    } catch {
      break
    }
    if (page.items.length > 0) {
      history.ingestUsageSamples(projectKey, page.items)
      const last = page.items.at(-1)?.cursor
      if (last) {
        history.setUsageCursor(projectKey, last)
      }
    }
    if (!page.cursor) {
      break
    }
    cursor = page.cursor
  }
}

async function handlePanelRead(context: Context, rawInput: unknown) {
  const input = z
    .strictObject({
      projectKey: z.string().min(1),
      view: z.enum([
        'overview',
        'definition',
        'revisions',
        'diff',
        'runs',
        'run-detail',
        'settings'
      ]),
      id: z.string().optional(),
      runId: z.string().optional(),
      fromRevision: z.number().int().positive().optional(),
      toRevision: z.number().int().positive().optional(),
      status: z.enum(['running', 'completed', 'stopped']).optional(),
      oneOffOnly: z.boolean().optional(),
      cursor: z.string().optional()
    })
    .parse(rawInput)
  const { db, library, history, approved } = await openContextDb(context)
  try {
    const projectKey = requireProject(approved, input.projectKey)
    if (input.view === 'overview') {
      const workstreams = await checkWorkstreamsAvailable(context, projectKey)
      return {
        definitions: library.list(projectKey, { includeArchived: true }),
        runs: history.listRuns(projectKey, { limit: 25 }),
        tierOverrides: library.getTierOverrides(projectKey),
        workstreams
      }
    }
    if (input.view === 'definition') {
      return { definition: input.id ? library.get(projectKey, input.id) : null }
    }
    if (input.view === 'revisions') {
      return { revisions: input.id ? library.listRevisions(projectKey, input.id) : [] }
    }
    if (input.view === 'diff') {
      if (!input.id || !input.fromRevision || !input.toRevision) {
        throw new Error('invalid_request')
      }
      return library.diffRevisions(projectKey, input.id, input.fromRevision, input.toRevision)
    }
    if (input.view === 'runs') {
      await syncProjectUsage(context, history, projectKey)
      return history.listRuns(projectKey, {
        status: input.status,
        oneOffOnly: input.oneOffOnly,
        cursor: input.cursor
      })
    }
    if (input.view === 'run-detail') {
      if (!input.runId) {
        throw new Error('invalid_request')
      }
      await syncProjectUsage(context, history, projectKey)
      return history.getRunDetail(projectKey, input.runId)
    }
    return { tierOverrides: library.getTierOverrides(projectKey) }
  } finally {
    db.close()
  }
}

async function handlePanelAction(context: Context, rawInput: unknown) {
  const input = z
    .strictObject({
      projectKey: z.string().min(1),
      action: z.enum([
        'definition.create',
        'definition.saveYaml',
        'definition.saveDefinition',
        'definition.archive',
        'definition.restore',
        'definition.validateImport',
        'settings.saveTiers'
      ]),
      payload: z.record(z.string(), z.unknown())
    })
    .parse(rawInput)
  const caller = context.invocation
  if (!caller || caller.kind !== 'desktop') {
    throw new Error('scope_denied')
  }
  const { db, library, approved } = await openContextDb(context)
  try {
    const projectKey = requireProject(approved, input.projectKey)
    const p = input.payload
    switch (input.action) {
      case 'definition.create':
        return library.create(projectKey, {
          id: z.string().parse(p.id),
          name: z.string().optional().parse(p.name),
          starter: z.enum(['feature', 'bug-fix', 'blank']).parse(p.starter),
          actor: caller.subject
        })
      case 'definition.saveYaml':
        return library.saveYaml(projectKey, {
          id: z.string().parse(p.id),
          rawYaml: z.string().parse(p.rawYaml),
          expectedRevision: z.number().int().positive().parse(p.expectedRevision),
          actor: caller.subject,
          summary: z.string().optional().parse(p.summary),
          forceOverwriteExternal: z.boolean().optional().parse(p.forceOverwriteExternal)
        })
      case 'definition.saveDefinition':
        return library.saveDefinition(projectKey, {
          definition: pipelineDefinitionSchema.parse(p.definition),
          expectedRevision: z.number().int().positive().parse(p.expectedRevision),
          actor: caller.subject,
          summary: z.string().optional().parse(p.summary)
        })
      case 'definition.archive':
        return library.archive(projectKey, {
          id: z.string().parse(p.id),
          expectedRevision: z.number().int().positive().parse(p.expectedRevision),
          actor: caller.subject
        })
      case 'definition.restore':
        return library.restoreRevision(projectKey, {
          id: z.string().parse(p.id),
          targetRevision: z.number().int().positive().parse(p.targetRevision),
          expectedRevision: z.number().int().positive().parse(p.expectedRevision),
          actor: caller.subject
        })
      case 'definition.validateImport':
        return library.validateImportYaml(z.string().parse(p.id), z.string().parse(p.rawYaml))
      case 'settings.saveTiers':
        return library.setTierOverrides(projectKey, p.overrides as Record<string, never>)
    }
  } finally {
    db.close()
  }
}

async function handleTools(context: Context, rawInput: unknown) {
  const req = z
    .strictObject({
      method: z.enum(['list', 'call']),
      projectKey: z.string().min(1),
      name: z.string().optional(),
      input: z.unknown().optional()
    })
    .parse(rawInput)
  if (req.method === 'list') {
    return {
      skill: {
        name: 'quirky-pipelines',
        instructions:
          'Manage pipeline definitions, inspect revision history, and query pipeline runs and costs.'
      },
      tools: [
        {
          name: 'definitions_list',
          description: 'List pipeline definitions in the approved project.',
          inputSchema: { type: 'object', properties: {} }
        },
        {
          name: 'definitions_get',
          description: 'Get a pipeline definition and validation diagnostics.',
          inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } }
        },
        {
          name: 'definitions_revisions',
          description: 'List immutable revisions of a pipeline definition.',
          inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } }
        },
        {
          name: 'runs_list',
          description: 'List pipeline runs and cost summaries.',
          inputSchema: {
            type: 'object',
            properties: {
              status: { type: 'string', enum: ['running', 'completed', 'stopped'] },
              oneOffOnly: { type: 'boolean' }
            }
          }
        },
        {
          name: 'runs_get',
          description: 'Inspect stage timing, gate checks, decisions and cost breakdown of a run.',
          inputSchema: {
            type: 'object',
            required: ['runId'],
            properties: { runId: { type: 'string' } }
          }
        }
      ]
    }
  }
  const { db, library, history, approved } = await openContextDb(context)
  try {
    const projectKey = requireProject(approved, req.projectKey)
    const args = (req.input ?? {}) as Record<string, unknown>
    switch (req.name) {
      case 'definitions_list':
        return { ok: true, value: library.list(projectKey) }
      case 'definitions_get':
        return { ok: true, value: library.get(projectKey, z.string().parse(args.id)) }
      case 'definitions_revisions':
        return { ok: true, value: library.listRevisions(projectKey, z.string().parse(args.id)) }
      case 'runs_list':
        await syncProjectUsage(context, history, projectKey)
        return { ok: true, value: history.listRuns(projectKey, runsListParams.parse(args)) }
      case 'runs_get':
        await syncProjectUsage(context, history, projectKey)
        return { ok: true, value: history.getRunDetail(projectKey, z.string().parse(args.runId)) }
      default:
        return { ok: false, code: 'unknown_tool', message: `Unknown tool: ${String(req.name)}` }
    }
  } finally {
    db.close()
  }
}

export default definePlugin({
  prepare(registry) {
    disposed = false
    registry.command('open', async () => ({ panelId: 'pipelines' }))
    registry.command('slot.run', async () => ({ panelId: 'pipelines', tab: 'run' }))
    registry.command('slot.history', async () => ({ panelId: 'pipelines', tab: 'history' }))
    registry.command('slot.badge', async () => ({ panelId: 'pipelines' }))
    registry.command('panel.projects', async (context) => {
      const caller = context.invocation
      if (!caller) {
        throw new Error('scope_denied')
      }
      const catalog = await context.projects.catalog()
      const allowed = new Set(caller.projectKeys)
      return {
        projects: [
          ...catalog.projects
            .filter((p) => allowed.has(`project:${p.id}`))
            .map((p) => ({ key: `project:${p.id}`, label: p.displayName, kind: 'project' })),
          ...catalog.folders
            .filter((f) => allowed.has(`folder:${f.id}`))
            .map((f) => ({ key: `folder:${f.id}`, label: f.name, kind: 'folder' }))
        ]
      }
    })
    registry.command('panel.read', handlePanelRead)
    registry.command('panel.action', handlePanelAction)
    registry.command('tools.dispatch', handleTools)
    registry.command('job.tick', async (context, rawInput) => {
      const parsed = z
        .object({ lease: z.object({ jobId: z.string(), token: z.string() }) })
        .safeParse(rawInput)
      if (!parsed.success || disposed) {
        return { ok: true }
      }
      const catalog = await context.projects.catalog().catch(() => null)
      if (catalog && context.agentUsage) {
        const { path, generation } = await context.profile.directory()
        if (generation && !disposed) {
          const db = new PipelinesDb(path)
          try {
            const history = new RunHistoryStore(db)
            for (const projectKey of catalog.approved) {
              await syncProjectUsage(context, history, projectKey)
            }
          } finally {
            db.close()
          }
        }
      }
      await context.jobs.checkpoint({
        lease: parsed.data.lease,
        checkpoint: { lastTickAt: Date.now() },
        status: 'queued',
        dueAt: Date.now() + 60_000
      })
      return { ok: true }
    })
    registerProviderCommands(registry, {
      openContextDb,
      requireProject,
      syncProjectUsage
    })
  },
  dispose() {
    disposed = true
  }
})
