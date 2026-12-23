import { join } from 'node:path'
import { definePlugin, type Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { WorkstreamClose } from './domain/workstream-close'
import { WorkstreamCoordination } from './domain/workstream-coordination'
import { reconcileWorkstreamCompletion } from './domain/workstream-completion'
import { WorkstreamDecisions } from './domain/workstream-decisions'
import { WorkstreamLifecycle } from './domain/workstream-lifecycle'
import { recoverInterruptedOrchestratorRestarts } from './domain/workstream-orchestrator-restart'
import { publishWorkstreamUpdates } from './domain/workstream-updates'
import { WorkstreamsScopeProvider } from './providers/scope-provider'
import {
  WorkstreamsWorkStartProvider,
  type PendingWorkStarts
} from './providers/work-start-provider'
import { WorkstreamsDb } from './store/workstreams-db'
import { handlePanelAction, handlePanelRead } from './worker-panel'
import { dispatchWorkstreamTool, type WorkstreamServices } from './worker-tools'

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

async function openServices(context: Context): Promise<WorkstreamServices> {
  const dir = await context.profile.directory()
  const db = new WorkstreamsDb(join(dir.path, 'workstreams.db'))
  recoverInterruptedOrchestratorRestarts(db, context.invocation?.projectKeys ?? [])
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
    ownerApprovals: context.ownerApprovals,
    sessions: context.sessions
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
  const caller = context.invocation
  if (!caller || caller.kind !== 'plugin' || !caller.authority || caller.projectKeys.length !== 1) {
    throw new Error('scope_denied')
  }
  const projectKey = caller.projectKeys[0]!
  await requireProject(context, projectKey)
  const verified = await context.requests.verify({
    consumer: caller.subject,
    projectKey,
    name,
    version,
    authority: caller.authority
  })
  if (!verified) {
    throw new Error('scope_denied')
  }
  return { consumer: caller.subject, projectKey, input: raw }
}

let generation = 0
const serviceClosers = new Set<() => void>()
const pendingWorkStarts: PendingWorkStarts = new Map()

export default definePlugin({
  prepare(registry) {
    const activation = ++generation

    const withServices = async <T>(
      context: Context,
      fn: (services: WorkstreamServices) => Promise<T> | T
    ): Promise<T> => {
      if (activation !== generation) {
        throw new Error('stale_generation')
      }
      const services = await openServices(context)
      if (activation !== generation) {
        services.db.close()
        throw new Error('stale_generation')
      }
      let foregroundSettled = false
      let closed = false
      const close = () => {
        if (closed) {
          return
        }
        try {
          services.lifecycle.dispose()
        } finally {
          if (foregroundSettled) {
            closed = true
            serviceClosers.delete(close)
            services.db.close()
          }
        }
      }
      serviceClosers.add(close)
      try {
        return await fn(services)
      } finally {
        foregroundSettled = true
        if (activation !== generation) {
          close()
        } else {
          void services.lifecycle
            .whenIdle()
            .then(close)
            .catch((error: unknown) => console.error('Could not close Workstreams services', error))
        }
      }
    }

    // Panel commands
    registry.command('panel.projects', async (context) => {
      const caller = context.invocation
      if (!caller) {
        throw new Error('scope_denied')
      }
      const catalog = await context.projects.catalog()
      const allowed = new Set(caller.projectKeys)
      const entries = [
        ...catalog.projects
          .filter((p) => allowed.has(`project:${p.id}`))
          .map((p) => ({ key: `project:${p.id}`, label: p.displayName, kind: 'project' })),
        ...catalog.folders
          .filter((f) => allowed.has(`folder:${f.id}`))
          .map((f) => ({ key: `folder:${f.id}`, label: f.name, kind: 'folder' }))
      ]
      const listed = new Set(entries.map((entry) => entry.key))
      for (const key of catalog.approved) {
        if (allowed.has(key) && !listed.has(key)) {
          entries.push({ key, label: key, kind: key.startsWith('folder:') ? 'folder' : 'project' })
        }
      }
      return { projects: entries }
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
    registry.command('slot.open', async () => ({ panelId: 'workstreams' }))
    registry.command('slot.workspace', async () => ({ panelId: 'workstreams' }))

    // Background job reconciling resolved owner approvals back into pending workstream decisions
    registry.command('job.tick', async (context, rawInput) => {
      if (activation !== generation) {
        throw new Error('stale_generation')
      }
      const claim = z
        .object({ lease: z.object({ jobId: z.string(), token: z.string() }) })
        .safeParse(rawInput)
      if (!claim.success) {
        return { ok: true }
      }
      const catalog = await context.projects.catalog().catch(() => null)
      if (catalog) {
        await withServices(context, async (services) => {
          for (const projectKey of catalog.approved) {
            await publishWorkstreamUpdates(context, services.db, projectKey)
            let cursor: string | undefined
            while (true) {
              const page = await context.ownerApprovals
                ?.changes({ projectKey, cursor, limit: 50 })
                .catch(() => null)
              if (!page || page.items.length === 0) {
                break
              }
              for (const item of page.items) {
                if (item.state !== 'answered') {
                  continue
                }
                const ownerWs = services.db
                  .listWorkstreams(projectKey, { includeRestricted: true })
                  .find((ws) =>
                    ws.decisions.some((d) => d.id === item.correlationId && d.state !== 'settled')
                  )
                if (ownerWs) {
                  await services.decisions.settleDecision({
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
              if (!page.cursor || page.cursor === cursor) {
                break
              }
              cursor = page.cursor
            }
            await services.decisions.deliverSettlements(projectKey)
            for (const ws of services.db.listWorkstreams(projectKey)) {
              if (ws.status === 'active' && !ws.restricted) {
                await reconcileWorkstreamCompletion(context, services.db, ws)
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

    const workHandlers: [
      string,
      1 | 2,
      (
        provider: WorkstreamsWorkStartProvider,
        projectKey: string,
        input: unknown,
        context: Context
      ) => unknown
    ][] = [
      ['work.create', 1, (p, pk, input) => p.workCreate(pk, input)],
      ['work.create', 2, (p, pk, input) => p.workCreate(pk, input, 2)],
      ['operations.get', 1, (p, pk, input) => p.operationsGet(pk, input)],
      ['workflows.catalog', 1, (p, pk, input, ctx) => p.workflowsCatalog(pk, input, ctx.projects)],
      ['workflows.find', 1, (p, pk, input) => p.workflowsFind(pk, input)],
      ['workflows.launch', 1, (p, pk, input) => p.workflowsLaunch(pk, input)],
      ['workflows.resume', 1, (p, pk, input) => p.workflowsResume(pk, input)],
      ['workflows.status', 1, (p, pk, input) => p.workflowsStatus(pk, input)]
    ]
    for (const [name, version, fn] of workHandlers) {
      const handler = `provide.${name}${version === 2 ? '.v2' : ''}`
      registry.command(handler, async (context, raw) => {
        const req = await verifyConsumerRequest(context, name, version, raw)
        return withServices(context, (services) => {
          const provider = new WorkstreamsWorkStartProvider(
            services.db,
            services.lifecycle,
            services.coordination,
            undefined,
            pendingWorkStarts
          )
          return fn(provider, req.projectKey, req.input, context)
        })
      })
    }
  },
  dispose() {
    generation += 1
    for (const close of serviceClosers) {
      try {
        close()
      } catch (error) {
        console.error('Could not dispose Workstreams services', error)
      }
    }
  }
})
