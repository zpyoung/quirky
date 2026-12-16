import { join } from 'node:path'
import { definePlugin, type Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { WorkstreamClose } from './domain/workstream-close'
import { WorkstreamCoordination } from './domain/workstream-coordination'
import { WorkstreamDecisions } from './domain/workstream-decisions'
import { WorkstreamLifecycle } from './domain/workstream-lifecycle'
import { WorkstreamsScopeProvider } from './providers/scope-provider'
import { WorkstreamsWorkStartProvider } from './providers/work-start-provider'
import { WorkstreamsDb } from './store/workstreams-db'
import { handlePanelAction, handlePanelRead } from './worker-panel'
import { dispatchWorkstreamTool, type WorkstreamServices } from './worker-tools'

const providerEnvelopeSchema = z.object({
  consumer: z.string().min(1),
  projectKey: z.string().min(1),
  authority: z.string().min(1),
  input: z.unknown()
})

async function requireProject(context: Context, projectKey: string): Promise<void> {
  const caller = context.invocation
  if (!caller || !caller.projectKeys.includes(projectKey)) {
    throw new Error('scope_denied')
  }
  const catalog = await context.projects.catalog()
  if (!catalog.approved.includes(projectKey)) {
    throw new Error('scope_denied')
  }
}

function createServices(context: Context, db: WorkstreamsDb): WorkstreamServices {
  const lifecycle = new WorkstreamLifecycle(db, {
    workspaces: context.workspaces,
    sessions: context.sessions,
    executionLeases: context.executionLeases
  })
  const coordination = new WorkstreamCoordination(db, {
    workspaces: context.workspaces,
    sessions: context.sessions
  })
  const decisions = new WorkstreamDecisions(db, {
    ownerApprovals: context.ownerApprovals
  })
  const closer = new WorkstreamClose(db, {
    workspaces: context.workspaces,
    sessions: context.sessions,
    ownerApprovals: context.ownerApprovals
  })
  return { db, lifecycle, coordination, decisions, closer }
}

async function verifyConsumerRequest(
  context: Context,
  name: string,
  version: number,
  raw: unknown
): Promise<{ consumer: string; projectKey: string; input: unknown }> {
  const env = providerEnvelopeSchema.parse(raw)
  const verified = await context.requests.verify({
    consumer: env.consumer,
    projectKey: env.projectKey,
    name,
    version,
    authority: env.authority
  })
  if (!verified) {
    throw new Error('scope_denied')
  }
  return { consumer: env.consumer, projectKey: env.projectKey, input: env.input }
}

let disposed = false

export default definePlugin({
  prepare(registry) {
    disposed = false

    const withDb = async <T>(
      context: Context,
      fn: (db: WorkstreamsDb) => Promise<T> | T
    ): Promise<T> => {
      if (disposed) {
        throw new Error('stale_generation')
      }
      const dir = await context.profile.directory()
      const db = new WorkstreamsDb(join(dir.path, 'workstreams.db'))
      try {
        return await fn(db)
      } finally {
        db.close()
      }
    }

    const withServices = <T>(
      context: Context,
      fn: (services: WorkstreamServices) => Promise<T> | T
    ): Promise<T> => withDb(context, (db) => fn(createServices(context, db)))

    // Panel commands
    registry.command('panel.projects', async (context) => {
      const caller = context.invocation
      if (!caller) {
        throw new Error('scope_denied')
      }
      const catalog = await context.projects.catalog()
      const callerKeys = new Set(caller.projectKeys)
      const approved = catalog.approved.filter((key) => callerKeys.has(key))
      const allowed = new Set(approved)
      const entries = [
        ...catalog.projects
          .filter((p) => allowed.has(`project:${p.id}`))
          .map((p) => ({ key: `project:${p.id}`, label: p.displayName, kind: 'project' })),
        ...catalog.folders
          .filter((f) => allowed.has(`folder:${f.id}`))
          .map((f) => ({ key: `folder:${f.id}`, label: f.name, kind: 'folder' }))
      ]
      const listed = new Set(entries.map((entry) => entry.key))
      for (const key of allowed) {
        if (!listed.has(key)) {
          entries.push({ key, label: key, kind: key.startsWith('folder:') ? 'folder' : 'project' })
        }
      }
      if (caller.kind !== 'desktop') {
        return { projects: entries }
      }
      const workspaceRoutes = approved.length
        ? await withDb(context, (db) => db.listWorkspaceRoutes(approved))
        : []
      return { projects: entries, workspaceRoutes }
    })

    registry.command('panel.read', (context, rawInput) =>
      withServices(context, (services) =>
        handlePanelRead(context, rawInput, services, requireProject)
      )
    )

    registry.command('panel.action', (context, rawInput) =>
      withServices(context, (services) =>
        handlePanelAction(context, rawInput, services, requireProject)
      )
    )

    // CLI / MCP tool catalog
    registry.command('tools.dispatch', (context, rawInput) =>
      withServices(context, (services) =>
        dispatchWorkstreamTool(context, rawInput, services, requireProject)
      )
    )

    // UI slot commands
    registry.command('slot.open', async () => ({ opened: true }))
    registry.command('slot.workspace', async () => ({ opened: true }))

    // Background job reconciling resolved owner approvals back into pending workstream decisions
    registry.command('job.tick', async (context, rawInput) => {
      if (disposed) {
        throw new Error('stale_generation')
      }
      const claim = z
        .object({ lease: z.object({ jobId: z.string(), token: z.string() }) })
        .safeParse(rawInput)
      if (!claim.success) {
        return { ok: true }
      }
      const catalog = await context.projects.catalog().catch(() => null)
      if (catalog && context.ownerApprovals) {
        await withServices(context, async (services) => {
          for (const projectKey of catalog.approved) {
            const page = await context.ownerApprovals
              .changes({ projectKey, limit: 50 })
              .catch(() => null)
            if (!page) {
              continue
            }
            const list = services.db.listWorkstreams(projectKey, { includeRestricted: true })
            for (const item of page.items) {
              if (item.state !== 'answered') {
                continue
              }
              const ownerWs = list.find((ws) =>
                ws.decisions.some((d) => d.id === item.correlationId && d.state !== 'settled')
              )
              if (ownerWs) {
                services.decisions.settleDecision({
                  projectKey,
                  workstreamId: ownerWs.id,
                  decisionId: item.correlationId,
                  optionId: item.optionId,
                  text: item.text,
                  actor: item.actor ?? 'owner',
                  role: 'owner'
                })
              }
            }
          }
        })
      }
      await context.jobs.checkpoint({
        lease: claim.data.lease,
        checkpoint: { lastSyncAt: Date.now() },
        status: 'queued',
        dueAt: Date.now() + 60_000
      })
      return { ok: true }
    })

    // 7 frozen scope.* v1 providers for quirky.pipelines (#1058) and generic consumers
    const scopeHandlers: [
      string,
      (
        provider: WorkstreamsScopeProvider,
        projectKey: string,
        consumer: string,
        input: unknown
      ) => unknown
    ][] = [
      ['scope.get', (p, pk, _c, input) => p.get(pk, input)],
      ['scope.changes', (p, pk, _c, input) => p.changes(pk, input)],
      ['scope.acquire', (p, pk, c, input) => p.acquire(pk, c, input)],
      ['scope.release', (p, pk, _c, input) => p.release(pk, input)],
      ['scope.startWorker', (p, pk, _c, input) => p.startWorker(pk, input)],
      ['scope.report', (p, pk, _c, input) => p.report(pk, input)],
      ['scope.requestDecision', (p, pk, _c, input) => p.requestDecision(pk, input)]
    ]
    for (const [name, fn] of scopeHandlers) {
      registry.command(`provide.${name}`, async (context, raw) => {
        const req = await verifyConsumerRequest(context, name, 1, raw)
        return withServices(context, (services) => {
          const provider = new WorkstreamsScopeProvider(
            services.db,
            services.lifecycle,
            services.coordination,
            services.decisions,
            { sessions: context.sessions, executionLeases: context.executionLeases }
          )
          return fn(provider, req.projectKey, req.consumer, req.input)
        })
      })
    }

    // 7 versioned work/workflows.* v1 providers for quirky.issues (#1057)
    const workHandlers: [
      string,
      (
        provider: WorkstreamsWorkStartProvider,
        projectKey: string,
        input: unknown,
        context: Context
      ) => unknown
    ][] = [
      ['work.create', (p, pk, input) => p.workCreate(pk, input)],
      ['operations.get', (p, pk, input) => p.operationsGet(pk, input)],
      ['workflows.catalog', (p, pk, input, ctx) => p.workflowsCatalog(pk, input, ctx.projects)],
      ['workflows.find', (p, pk, input) => p.workflowsFind(pk, input)],
      ['workflows.launch', (p, pk, input) => p.workflowsLaunch(pk, input)],
      ['workflows.resume', (p, pk, input) => p.workflowsResume(pk, input)],
      ['workflows.status', (p, pk, input) => p.workflowsStatus(pk, input)]
    ]
    for (const [name, fn] of workHandlers) {
      registry.command(`provide.${name}`, async (context, raw) => {
        const req = await verifyConsumerRequest(context, name, 1, raw)
        return withServices(context, (services) => {
          const provider = new WorkstreamsWorkStartProvider(
            services.db,
            services.lifecycle,
            services.coordination
          )
          return fn(provider, req.projectKey, req.input, context)
        })
      })
    }
  },
  dispose() {
    disposed = true
  }
})
