import { definePlugin, type Context } from '@quirky/plugin-sdk'
import { forPairedDevice } from '@quirky/plugin-sdk/paired-text'
import { z } from 'zod'
import { deliverPipelineHandoffs } from './domain/pipeline-handoff-delivery'
import { reportUnfinishedCloses, runApprovedCloses } from './domain/approved-close-runs'
import { reconcileWorkstreamCompletion } from './domain/workstream-completion'
import { applyOwnerResolutions } from './domain/workstream-approval-sync'
import { retryRefusedAsks } from './domain/workstream-decision-dispatch'
import { withinSyncDeadline } from './domain/workstream-sync-deadline'
import { publishWorkstreamUpdates } from './domain/workstream-updates'
import { WorkstreamsConsultationProvider } from './providers/consultation-provider'
import { WorkstreamsScopeProvider } from './providers/scope-provider'
import { nextScopeWorkerChecks, recordEndedScopeWorkers } from './providers/scope-worker-endings'
import { recordResourceChange } from './providers/linked-resource-changes'
import {
  ResourceStartProvider,
  type PendingResourceStarts
} from './providers/resource-start-provider'
import { retryOwedWorkerStops } from './providers/scope-worker-stop'
import { listWorkstreamSummaries, resolveWorkstreamCapture } from './providers/workstream-directory'
import { readScopeDecisionStatus } from './providers/decision-status-provider'
import { readScopeAgentCatalog } from './providers/scope-agent-catalog'
import { ScopeWorkerObservationProvider } from './providers/scope-worker-observation'
import { readScopeTestMetadata } from './providers/test-metadata-provider'
import {
  WorkstreamsWorkStartProvider,
  type PendingWorkStarts
} from './providers/work-start-provider'
import { openCloser, openServices } from './open-workstream-services'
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
const pendingResourceStarts: PendingResourceStarts = new Map()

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
      withServices(context, async (services) => {
        const answer = await dispatchWorkstreamTool(context, rawInput, services, requireProject)
        // A refusal can name a workspace by its path.
        return context.invocation?.kind === 'paired-device' ? forPairedDevice(answer) : answer
      })
    )

    // UI slot commands
    registry.command('slot.open', async () => ({ panelId: 'workstreams' }))
    registry.command('slot.workspace', async () => ({ panelId: 'workstreams' }))

    // Background job reconciling resolved owner approvals back into pending workstream decisions
    registry.command('job.tick', async (context, rawInput) => {
      if (activation !== generation) {
        throw new Error('stale_generation')
      }
      const deadline = Date.now() + 20_000
      const claim = z
        .object({
          lease: z.object({ jobId: z.string(), token: z.string() }),
          job: z.object({ checkpoint: z.unknown() }).optional()
        })
        .safeParse(rawInput)
      if (!claim.success) {
        return { ok: true }
      }
      const saved = z
        .object({
          reconciledId: z.string().nullable().optional(),
          checkedWorkerId: z.string().nullable().optional(),
          approvalCursors: z.record(z.string(), z.string().nullable()).optional(),
          approvalSettlements: z.record(z.string(), z.number()).optional()
        })
        .safeParse(claim.data.job?.checkpoint)
      const approvalCursors = saved.success ? (saved.data.approvalCursors ?? {}) : {}
      const approvalSettlements = saved.success ? (saved.data.approvalSettlements ?? {}) : {}
      let pagesRemain = false
      const approvalDeadline = Math.min(deadline, Date.now() + 10_000)
      // sends give up first, so one silent coordinator leaves time to ask the owner
      const sendDeadline = approvalDeadline - 4_000
      const syncContext: Context = {
        ...context,
        ownerApprovals: {
          ...context.ownerApprovals,
          changes: (input) =>
            withinSyncDeadline(approvalDeadline, () => context.ownerApprovals.changes(input)),
          acknowledge: (input) =>
            withinSyncDeadline(approvalDeadline, async () => {
              if (!context.ownerApprovals.acknowledge) {
                throw new Error('owner_approvals_unavailable')
              }
              return context.ownerApprovals.acknowledge(input)
            }),
          submit: (input) =>
            withinSyncDeadline(approvalDeadline, () => context.ownerApprovals.submit(input)),
          withdraw: (input) =>
            withinSyncDeadline(approvalDeadline, () => context.ownerApprovals.withdraw(input))
        },
        sessions: {
          ...context.sessions,
          send: (input) => withinSyncDeadline(sendDeadline, () => context.sessions.send(input))
        }
      }
      const catalog = await withinSyncDeadline(approvalDeadline, () =>
        context.projects.catalog()
      ).catch(() => null)
      if (catalog) {
        retryRefusedAsks(catalog.approved)
      }
      await withServices(syncContext, async (services) => {
        const projects = catalog?.approved ?? []
        await Promise.all(
          projects.map(async (projectKey) => {
            try {
              if (syncContext.ownerApprovals) {
                const applied = await applyOwnerResolutions({
                  db: services.db,
                  decisions: services.decisions,
                  ownerApprovals: syncContext.ownerApprovals,
                  ...(context.contracts?.['ownerApprovals.acknowledge'] === 1
                    ? { acknowledge: syncContext.ownerApprovals.acknowledge }
                    : {}),
                  projectKey,
                  cursor: approvalCursors[projectKey] ?? undefined,
                  shouldStop: () => activation !== generation || Date.now() >= approvalDeadline
                })
                approvalCursors[projectKey] = applied.cursor
                pagesRemain ||= applied.remaining
                if (applied.settled > 0) {
                  approvalSettlements[projectKey] =
                    (approvalSettlements[projectKey] ?? 0) + applied.settled
                  console.log(
                    'Applied Workstream owner answers',
                    projectKey,
                    applied.settled,
                    applied.cursor
                  )
                }
              }
              await services.decisions.deliverSettlements(projectKey)
              await deliverPipelineHandoffs(services.db, syncContext.sessions, projectKey, () =>
                Date.now()
              )
              await services.decisions.dispatchOpenQuestions(projectKey)
            } catch (error) {
              console.error('Could not sync Workstream answers', projectKey, error)
            }
          })
        )
        const candidates = projects
          .flatMap((projectKey) =>
            services.db
              .listWorkstreams(projectKey)
              .filter((ws) => ws.status === 'active' && !ws.restricted)
          )
          .sort((a, b) => a.id.localeCompare(b.id))
        const lastId = saved.success ? (saved.data.reconciledId ?? null) : null
        const next =
          candidates.find((ws) => lastId === null || ws.id.localeCompare(lastId) > 0) ??
          candidates[0]
        const checks = nextScopeWorkerChecks(
          services.db,
          projects,
          saved.success ? (saved.data.checkedWorkerId ?? null) : null
        )
        await context.jobs.checkpoint({
          lease: claim.data.lease,
          checkpoint: {
            lastSyncAt: Date.now(),
            reconciledId: next?.id ?? null,
            checkedWorkerId: checks.lastSessionId,
            approvalCursors,
            approvalSettlements
          },
          status: 'queued',
          dueAt: Date.now() + (pagesRemain ? 1_000 : 60_000)
        })
        // syncContext gives up on the owner's inbox after ten seconds, which a close must not
        const closer = openCloser(context, services.db)
        await runApprovedCloses(context, services.db, closer, projects, deadline).catch(
          (error: unknown) => console.error('Could not run approved closes', error)
        )
        const stopDeadline = Math.min(deadline, Date.now() + 5_000)
        await Promise.all(
          projects.map((projectKey) =>
            retryOwedWorkerStops(services.db, context.sessions, projectKey, stopDeadline).catch(
              (error: unknown) => console.error('Could not stop owed agents', projectKey, error)
            )
          )
        )
        await recordEndedScopeWorkers(
          services.db,
          context.sessions,
          checks.workers,
          Math.min(deadline, Date.now() + 5_000)
        ).catch((error: unknown) => console.error('Could not check scope workers', error))
        if (next) {
          await reconcileWorkstreamCompletion(context, services.db, next, deadline)
        }
        for (const projectKey of projects) {
          await publishWorkstreamUpdates(context, services.db, projectKey, deadline)
          await reportUnfinishedCloses(context, services.db, projectKey, deadline)
        }
      })
      return { ok: true }
    })

    for (const [name, method] of [
      ['scope.observeWorker', 'observe'],
      ['scope.interruptWorker', 'interrupt'],
      ['scope.answerWorker', 'answer']
    ] as const) {
      registry.command(`provide.${name}`, async (context, raw) => {
        const req = await verifyConsumerRequest(context, name, 1, raw)
        return withServices(context, async ({ db }) => {
          const provider = new ScopeWorkerObservationProvider(db, {
            sessions: context.sessions,
            contracts: context.contracts
          })
          return provider[method](req.projectKey, req.input)
        })
      })
    }

    registry.command('provide.scope.agentCatalog', async (context, raw) => {
      const req = await verifyConsumerRequest(context, 'scope.agentCatalog', 1, raw)
      return readScopeAgentCatalog(context, req.projectKey, req.input)
    })

    registry.command('provide.scope.list', async (context, raw) => {
      const req = await verifyConsumerRequest(context, 'scope.list', 1, raw)
      return withServices(context, ({ db }) => ({
        items: db
          .listWorkstreams(req.projectKey)
          .filter((ws) => ws.status === 'active' && !ws.restricted)
          .map((ws) => ({ scopeId: ws.id, name: ws.name }))
      }))
    })

    for (const [name, answer] of [
      ['workstreams.list', listWorkstreamSummaries],
      ['captures.resolve', resolveWorkstreamCapture],
      ['resources.changed', recordResourceChange]
    ] as const) {
      registry.command(`provide.${name}`, async (context, raw) => {
        const req = await verifyConsumerRequest(context, name, 1, raw)
        return withServices(context, ({ db }) => answer(db, req.projectKey, req.input))
      })
    }

    registry.command('provide.scope.testMetadata', async (context, raw) => {
      const req = await verifyConsumerRequest(context, 'scope.testMetadata', 1, raw)
      return withServices(context, ({ db }) =>
        readScopeTestMetadata(context, db, req.projectKey, req.input)
      )
    })

    registry.command('provide.scope.decisionStatus', async (context, raw) => {
      const req = await verifyConsumerRequest(context, 'scope.decisionStatus', 1, raw)
      return withServices(context, ({ db }) =>
        readScopeDecisionStatus(db, req.projectKey, req.consumer, req.input)
      )
    })

    type ScopeRequest = { projectKey: string; consumer: string; input: unknown }
    type ScopeHandler = [
      string,
      1 | 2,
      (services: WorkstreamServices, request: ScopeRequest, context: Context) => unknown
    ]
    const scopeHandler = (
      name: string,
      answer: (
        provider: WorkstreamsScopeProvider,
        projectKey: string,
        consumer: string,
        input: unknown
      ) => unknown
    ): ScopeHandler => [
      name,
      1,
      (services, { projectKey, consumer, input }, context) =>
        answer(
          new WorkstreamsScopeProvider(
            services.db,
            services.lifecycle,
            services.coordination,
            services.decisions,
            { sessions: context.sessions, executionLeases: context.executionLeases }
          ),
          projectKey,
          consumer,
          input
        )
    ]
    const consultationHandler = (
      name: string,
      answer: (
        provider: WorkstreamsConsultationProvider,
        projectKey: string,
        consumer: string,
        input: unknown
      ) => unknown
    ): ScopeHandler => [
      name,
      2,
      ({ db, decisions }, { projectKey, consumer, input }) =>
        answer(new WorkstreamsConsultationProvider(db, decisions), projectKey, consumer, input)
    ]
    // One table, so the code index can still tell which registration a scope request reaches.
    const scopeHandlers = [
      scopeHandler('scope.get', (p, pk, _c, input) => p.get(pk, input)),
      scopeHandler('scope.changes', (p, pk, _c, input) => p.changes(pk, input)),
      scopeHandler('scope.acquire', (p, pk, c, input) => p.acquire(pk, c, input)),
      scopeHandler('scope.renew', (p, pk, c, input) => p.renew(pk, c, input)),
      scopeHandler('scope.release', (p, pk, _c, input) => p.release(pk, input)),
      scopeHandler('scope.startWorker', (p, pk, _c, input) => p.startWorker(pk, input)),
      scopeHandler('scope.report', async (p, pk, _c, input) => {
        const result = p.report(pk, input)
        // a slow coordinator must not fail the report; the job retries what was not sent.
        await withinSyncDeadline(Date.now() + 5_000, () => p.deliverPipelineHandoffs(pk)).catch(
          () => undefined
        )
        return result
      }),
      scopeHandler('scope.requestDecision', (p, pk, _c, input) => p.requestDecision(pk, input)),
      consultationHandler('scope.consult', (p, pk, c, input) => p.consult(pk, c, input)),
      consultationHandler('scope.consultations', (p, pk, c, input) => p.read(pk, c, input)),
      consultationHandler('scope.answerConsultation', (p, pk, c, input) => p.answer(pk, c, input)),
      consultationHandler('scope.escalateConsultation', (p, pk, c, input) =>
        p.escalate(pk, c, input)
      ),
      consultationHandler('scope.withdrawConsultation', (p, pk, c, input) =>
        p.withdraw(pk, c, input)
      )
    ]
    for (const [name, version, answer] of scopeHandlers) {
      registry.command(`provide.${name}`, async (context, raw) => {
        const req = await verifyConsumerRequest(context, name, version, raw)
        return withServices(context, (services) => answer(services, req, context))
      })
    }

    const workHandlers: [
      string,
      1 | 2,
      (
        provider: WorkstreamsWorkStartProvider,
        projectKey: string,
        input: unknown,
        context: Context,
        resourceStarts: ResourceStartProvider
      ) => unknown
    ][] = [
      ['work.create', 1, (p, pk, input) => p.workCreate(pk, input)],
      ['work.create', 2, (p, pk, input) => p.workCreate(pk, input, 2)],
      ['operations.get', 1, (p, pk, input) => p.operationsGet(pk, input)],
      ['work.createFromResources', 1, (_p, pk, input, _ctx, starts) => starts.create(pk, input)],
      ['operations.get', 2, (_p, pk, input, _ctx, starts) => starts.operationsGet(pk, input)],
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
          const resourceStarts = new ResourceStartProvider(
            services.db,
            services.lifecycle,
            pendingResourceStarts
          )
          return fn(provider, req.projectKey, req.input, context, resourceStarts)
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
