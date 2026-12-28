import { definePlugin, type Context } from '@quirky/plugin-sdk'
import { forPairedDevice } from '@quirky/plugin-sdk/paired-text'
import { z } from 'zod'
import { PipelineRunStore } from './engine/run-store'
import { stageCatalogReader } from './engine/stage-catalog'
import { createRequestWorkerObservationPort } from './engine/worker-observation-port'
import { clearStageSessionMonitorEntries } from './engine/stage-session-monitor'
import { LegacyHistoryStore } from './history/legacy-history-store'
import { recheckProjectUsage } from './history/usage-recheck'
import { syncProjectUsage } from './history/usage-sync'
import { DefinitionLibrary } from './library/definition-library'
import { readPanelProjects } from './panel-projects'
import { PipelinesDb } from './store/pipelines-db'
import {
  buildRuntimeCoordinators,
  registerProviderCommands,
  type OpenedPluginContext
} from './worker-providers'
import { readCopyChoices } from './worker-frozen-inputs'
import { reportRunChanges } from './worker-live-runs'
import { handlePanelAction } from './worker-panel-actions'
import { readRunRecovery, RunRecoveryMemory } from './worker-run-recovery'
import { dispatchPipelineTools } from './worker-tools'
import { readReplayPanel } from './worker-replay-settings'
import { readRunDetailPanel } from './worker-run-detail'
import { readTestCommandPreview } from './worker-test-commands'
import { syncScopeEvents } from './worker-scope-events'
import { withinScopeSyncDeadline } from './scope-sync-deadline'
import { resumeWaitingStages } from './engine/waiting-stage-resume'
import { readWaitingDiffs } from './replay/diff-capture'

let disposed = false
let recovery = new RunRecoveryMemory()

async function openContextDb(context: Context): Promise<OpenedPluginContext> {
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
    },
    onRunChanges: (changes) => reportRunChanges(context, changes)
  })
  const runs = new PipelineRunStore(db)
  return {
    db,
    library: new DefinitionLibrary(db),
    history: runs.history,
    runs,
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

async function handlePanelRead(context: Context, rawInput: unknown) {
  const input = z
    .strictObject({
      projectKey: z.string().min(1),
      view: z.enum([
        'overview',
        'agent-catalog',
        'legacy-runs',
        'legacy-run',
        'definition',
        'revisions',
        'diff',
        'external-edit',
        'runs',
        'run-detail',
        'run-recovery',
        'settings',
        'test-commands',
        'exact-copies'
      ]),
      id: z.string().optional(),
      scopeId: z.string().optional(),
      workspaceId: z.string().optional(),
      runId: z.string().optional(),
      fromRevision: z.number().int().positive().optional(),
      toRevision: z.number().int().positive().optional(),
      status: z.enum(['running', 'completed', 'stopped']).optional(),
      oneOffOnly: z.boolean().optional(),
      cursor: z.string().optional(),
      limit: z.number().int().positive().max(100).optional(),
      legacyCursor: z.string().optional(),
      legacyLimit: z.number().int().positive().optional(),
      ownerHostId: z.string().optional(),
      workstreamId: z.string().optional(),
      legacyDigest: z.string().optional(),
      legacyStageCursor: z.string().optional(),
      legacyStageLimit: z.number().int().positive().optional()
    })
    .parse(rawInput)
  const opened = await openContextDb(context)
  const { db, library, history, runs, approved } = opened
  try {
    const projectKey = requireProject(approved, input.projectKey)
    if (input.view === 'agent-catalog') {
      if (context.invocation?.kind !== 'desktop') {
        throw new Error('scope_denied')
      }
      return await stageCatalogReader(context)(projectKey, input.workspaceId)
    }
    if (input.view === 'legacy-runs') {
      return new LegacyHistoryStore(db.db).listLegacyRuns(projectKey, {
        cursor: input.legacyCursor,
        limit: input.legacyLimit,
        status: input.status
      })
    }
    if (input.view === 'legacy-run') {
      return new LegacyHistoryStore(db.db).getLegacyRunDetail(
        projectKey,
        {
          ownerHostId: z.string().parse(input.ownerHostId),
          workstreamId: z.string().parse(input.workstreamId),
          runId: z.string().parse(input.runId)
        },
        {
          expectedDigest: input.legacyDigest,
          stageCursor: input.legacyStageCursor,
          stageLimit: input.legacyStageLimit
        }
      )
    }
    if (input.view === 'test-commands') {
      return await readTestCommandPreview(context, opened, projectKey, {
        pipelineId: z.string().parse(input.id),
        scopeId: input.scopeId,
        workspaceId: input.workspaceId
      })
    }
    if (input.view === 'exact-copies') {
      return await readCopyChoices(context, projectKey)
    }
    if (input.view === 'overview') {
      const workstreams = await checkWorkstreamsAvailable(context, projectKey)
      const scopes = workstreams.available
        ? await context.requests
            .send({
              pluginKey: 'quirky.workstreams',
              name: 'scope.list',
              version: 1,
              projectKey,
              input: {}
            })
            .catch(() => null)
        : null
      return {
        scopes: scopes?.available
          ? z
              .object({ items: z.array(z.object({ scopeId: z.string(), name: z.string() })) })
              .parse(scopes.result).items
          : [],
        definitions: library.list(projectKey, { includeArchived: true }),
        paired: context.invocation?.kind === 'paired-device',
        catalogAvailable: context.contracts?.['sessions.catalog'] === 1 && workstreams.available,
        runs: history.listRuns(projectKey, { limit: 25, workspaceId: input.workspaceId }),
        tierOverrides: library.getTierOverrides(projectKey),
        replayContent: readReplayPanel(opened, projectKey),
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
    if (input.view === 'external-edit') {
      return { edit: library.readExternalEdit(projectKey, z.string().parse(input.id)) }
    }
    if (input.view === 'runs') {
      await syncProjectUsage(context, history, projectKey)
      return history.listRuns(projectKey, {
        status: input.status,
        oneOffOnly: input.oneOffOnly,
        workspaceId: input.workspaceId,
        limit: input.limit,
        cursor: input.cursor
      })
    }
    if (input.view === 'run-recovery') {
      const runId = z.string().parse(input.runId)
      const read = await readRunRecovery(context, runs, projectKey, runId, recovery, 'panel')
      return { recovery: read.recovery }
    }
    if (input.view === 'run-detail') {
      if (!input.runId) {
        throw new Error('invalid_request')
      }
      await syncProjectUsage(context, history, projectKey)
      return await readRunDetailPanel(context, opened, projectKey, input.runId, recovery)
    }
    return { tierOverrides: library.getTierOverrides(projectKey) }
  } finally {
    db.close()
  }
}

const contextDeps = { openContextDb, requireProject }

async function handleTools(context: Context, rawInput: unknown) {
  return dispatchPipelineTools(context, rawInput, { ...contextDeps, syncProjectUsage, recovery })
}

/** Check output, member keys and workspace IDs can name a path on the host. */
function forCaller(handle: (context: Context, input: unknown) => Promise<unknown>) {
  return async (context: Context, input: unknown) => {
    const answer = await handle(context, input)
    return context.invocation?.kind === 'paired-device' ? forPairedDevice(answer) : answer
  }
}

export default definePlugin({
  prepare(registry) {
    disposed = false
    recovery = new RunRecoveryMemory()
    registry.command('open', async () => ({ panelId: 'pipelines' }))
    registry.command('slot.run', async () => ({ panelId: 'pipelines', tab: 'run' }))
    registry.command('slot.history', async () => ({ panelId: 'pipelines', tab: 'history' }))
    registry.command('slot.badge', async () => ({ panelId: 'pipelines' }))
    registry.command('panel.projects', readPanelProjects)
    registry.command('panel.read', forCaller(handlePanelRead))
    registry.command(
      'panel.action',
      forCaller((context, input) => handlePanelAction(context, input, { ...contextDeps, recovery }))
    )
    registry.command('tools.dispatch', forCaller(handleTools))
    // when this worker last finished trying the running stages again.
    let resumedAt: number | null = null
    registry.command('job.tick', async (context, rawInput) => {
      const parsed = z
        .object({ lease: z.object({ jobId: z.string(), token: z.string() }) })
        .safeParse(rawInput)
      if (!parsed.success || disposed) {
        return { ok: true }
      }
      recovery.clock.noteTick(Date.now())
      // scope work ends early so usage always has the rest of the 20 s tick.
      const deadline = Date.now() + 15_000
      await context.jobs.checkpoint({
        lease: parsed.data.lease,
        checkpoint: { lastTickAt: Date.now() },
        status: 'queued',
        dueAt: Date.now() + 60_000
      })
      const syncContext: Context = {
        ...context,
        requests: {
          ...context.requests,
          send: (input) => withinScopeSyncDeadline(deadline, () => context.requests.send(input))
        }
      }
      const catalog = await withinScopeSyncDeadline(deadline, () =>
        context.projects.catalog()
      ).catch(() => null)
      if (catalog) {
        const { path, generation } = await withinScopeSyncDeadline(deadline, () =>
          context.profile.directory()
        )
        if (generation && !disposed) {
          const db = new PipelinesDb(path, {
            checkFence: () => {
              if (disposed) {
                throw new Error('stale_generation')
              }
            },
            onRunChanges: (changes) => reportRunChanges(context, changes)
          })
          try {
            const runs = new PipelineRunStore(db)
            const opened = {
              db,
              runs,
              history: runs.history,
              library: new DefinitionLibrary(db),
              approved: new Set(catalog.approved)
            }
            const { engine, scope, gates, oneOff } = buildRuntimeCoordinators(syncContext, opened)
            const workerObservation = createRequestWorkerObservationPort(syncContext)
            runs.replay.artifacts.purgeExpired()
            for (let index = 0; index < catalog.approved.length; index += 2) {
              if (Date.now() >= deadline) {
                break
              }
              await Promise.all(
                catalog.approved.slice(index, index + 2).map(async (projectKey) => {
                  try {
                    await syncScopeEvents(
                      projectKey,
                      { runs, engine, scope, gates, workerObservation, tickMonitors: true },
                      deadline
                    )
                  } catch (error) {
                    console.error('Could not sync pipeline scope events', projectKey, error)
                  }
                  try {
                    const { guard } = recovery
                    await resumeWaitingStages(projectKey, { runs, engine, scope, guard }, deadline)
                  } catch (error) {
                    console.error('Could not resume waiting pipeline stages', projectKey, error)
                  }
                  await oneOff.refuseExpiredStarts(projectKey, deadline)
                })
              )
            }
            resumedAt = Date.now()
            // timed from here, so a slow workstream provider can't use up usage's share.
            const usageDeadline = Date.now() + 5_000
            const usageContext: Context = {
              ...context,
              agentUsage: context.agentUsage
                ? {
                    ...context.agentUsage,
                    changes: (input) =>
                      withinScopeSyncDeadline(usageDeadline, () =>
                        context.agentUsage.changes(input)
                      )
                  }
                : context.agentUsage
            }
            for (const projectKey of catalog.approved) {
              if (Date.now() >= usageDeadline) {
                break
              }
              await syncProjectUsage(usageContext, runs.history, projectKey, usageDeadline)
              await recheckProjectUsage(usageContext, db, runs.history, projectKey)
            }
            // Last, so slow repositories can't hold up any project's answers or costs.
            for (const projectKey of catalog.approved) {
              await readWaitingDiffs(projectKey, { runs, gates }, deadline)
            }
          } finally {
            db.close()
          }
        }
      }
      return { ok: true }
    })
    registerProviderCommands(registry, {
      openContextDb,
      requireProject,
      syncProjectUsage,
      resumedAt: () => resumedAt
    })
  },
  dispose() {
    disposed = true
    clearStageSessionMonitorEntries()
  }
})
