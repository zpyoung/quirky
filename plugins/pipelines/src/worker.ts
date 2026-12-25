import { definePlugin, type Context } from '@quirky/plugin-sdk'
import { forPairedDevice } from '@quirky/plugin-sdk/paired-text'
import { z } from 'zod'
import { pipelineDefinitionSchema, stageHandoffPolicySchema } from './domain/pipeline-schema'
import { PipelineRunStore } from './engine/run-store'
import { stageAdviceSummary } from './engine/stage-referee'
import { runOutputs } from './history/captured-records'
import { withStageCompletions } from './history/stage-completion'
import { createRequestScopePort } from './engine/scope-port'
import { readStageWait } from './engine/stage-wait-status'
import { recheckProjectUsage } from './history/usage-recheck'
import { syncProjectUsage } from './history/usage-sync'
import { DefinitionLibrary, LibraryError } from './library/definition-library'
import { readPanelProjects } from './panel-projects'
import { PipelinesDb } from './store/pipelines-db'
import {
  buildRuntimeCoordinators,
  registerProviderCommands,
  type OpenedPluginContext
} from './worker-providers'
import { readCopyChoices, saveStageCopies } from './worker-frozen-inputs'
import { reportRunChanges } from './worker-live-runs'
import { dispatchPipelineTools } from './worker-tools'
import { changeReplayContent, readReplayPanel } from './worker-replay-settings'
import { readTestCommandPreview, saveTestCommand } from './worker-test-commands'
import { syncScopeEvents, syncScopeEventsBeforeAnswer } from './worker-scope-events'
import { withinScopeSyncDeadline } from './scope-sync-deadline'
import { resumeWaitingStages } from './engine/waiting-stage-resume'
import { oneOffLaunchState, presentOneOffStart } from './one-off/one-off-launch-state'
import { advanceStageFromRequest } from './stage-advance-request'
import { readWaitingDiffs } from './replay/diff-capture'

let disposed = false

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
        'definition',
        'revisions',
        'diff',
        'external-edit',
        'runs',
        'run-detail',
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
      cursor: z.string().optional()
    })
    .parse(rawInput)
  const opened = await openContextDb(context)
  const { db, library, history, runs, approved } = opened
  try {
    const projectKey = requireProject(approved, input.projectKey)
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
        runs: history.listRuns(projectKey, { limit: 25 }),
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
        cursor: input.cursor
      })
    }
    if (input.view === 'run-detail') {
      if (!input.runId) {
        throw new Error('invalid_request')
      }
      await syncProjectUsage(context, history, projectKey)
      const run = runs.getRun(projectKey, input.runId)
      const detail = withStageCompletions(history.getRunDetail(projectKey, input.runId), run)
      return (
        detail && {
          ...detail,
          launch: oneOffLaunchState(runs, run),
          handoffs: runs.replay.handoffs(projectKey, input.runId),
          ...(run ? { outputs: runOutputs(run) } : {}),
          wait: await readStageWait(createRequestScopePort(context), run),
          stages: detail.stages.map((stage) => ({
            ...stage,
            advice: stageAdviceSummary(run, stage.stageId)
          }))
        }
      )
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
        'definition.setHandoff',
        'definition.setHandoffCopies',
        'definition.archive',
        'definition.restore',
        'definition.validateImport',
        'settings.saveTiers',
        'settings.saveTestCommand',
        'settings.changeReplayContent',
        'oneOff.preflight',
        'oneOff.start',
        'oneOff.stop',
        'run.apply',
        'run.switch',
        'run.advance',
        'run.stop'
      ]),
      payload: z.record(z.string(), z.unknown())
    })
    .parse(rawInput)
  const caller = context.invocation
  const pairedScopedActions: Record<string, true> = {
    'oneOff.preflight': true,
    'run.advance': true
  }
  if (
    !caller ||
    (caller.kind !== 'desktop' &&
      !(caller.kind === 'paired-device' && Object.hasOwn(pairedScopedActions, input.action)))
  ) {
    throw new Error('scope_denied')
  }
  const opened = await openContextDb(context)
  const { db, library, approved } = opened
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
          reviewedFileDigest: z.string().optional().parse(p.reviewedFileDigest)
        })
      case 'definition.saveDefinition':
        return library.saveDefinition(projectKey, {
          definition: pipelineDefinitionSchema.parse(p.definition),
          expectedRevision: z.number().int().positive().parse(p.expectedRevision),
          actor: caller.subject,
          summary: z.string().optional().parse(p.summary)
        })
      case 'definition.setHandoff':
        return library.saveStageHandoff(projectKey, {
          id: z.string().parse(p.id),
          stageId: z.string().parse(p.stageId),
          side: z.enum(['stage', 'agent', 'check', 'fix']).parse(p.side),
          change: { policy: stageHandoffPolicySchema.nullable().parse(p.policy) },
          expectedRevision: z.number().int().positive().parse(p.expectedRevision),
          actor: caller.subject
        })
      case 'definition.setHandoffCopies':
        return saveStageCopies(library, projectKey, p, caller.subject)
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
      case 'settings.saveTestCommand':
        return saveTestCommand(opened, projectKey, p)
      case 'settings.changeReplayContent':
        return changeReplayContent(opened, projectKey, p)
      case 'oneOff.preflight': {
        const { oneOff } = buildRuntimeCoordinators(context, opened)
        return await oneOff.preflight(projectKey, {
          workspaceId: z.string().parse(p.workspaceId),
          hostId: z.string().optional().parse(p.hostId)
        })
      }
      case 'oneOff.start': {
        const { oneOff } = buildRuntimeCoordinators(context, opened)
        const started = await oneOff.start(projectKey, {
          operationId: z.string().parse(p.operationId),
          workspaceId: z.string().parse(p.workspaceId),
          hostId: z.string().optional().parse(p.hostId),
          workspaceLabel: z.string().parse(p.workspaceLabel ?? p.workspaceId),
          pipelineId: z.string().parse(p.pipelineId),
          goal: z.string().parse(p.goal),
          startedBy: 'user'
        })
        return presentOneOffStart(opened.runs, started)
      }
      case 'oneOff.stop': {
        const { oneOff } = buildRuntimeCoordinators(context, opened)
        return await oneOff.stop(projectKey, z.string().parse(p.runId))
      }
      case 'run.apply': {
        const { engine } = buildRuntimeCoordinators(context, opened)
        return await engine.apply(projectKey, {
          scopeId: z.string().parse(p.scopeId),
          pipelineId: z.string().parse(p.pipelineId),
          operationId: z.string().parse(p.operationId),
          startStageId: z.string().optional().parse(p.startStageId),
          goal: z.string().max(1500).optional().parse(p.goal),
          requireCoordinator: true
        })
      }
      case 'run.switch': {
        const { engine } = buildRuntimeCoordinators(context, opened)
        return await engine.switchPipeline(projectKey, {
          scopeId: z.string().parse(p.scopeId),
          pipelineId: z.string().parse(p.pipelineId),
          operationId: z.string().parse(p.operationId),
          startStageId: z.string().optional().parse(p.startStageId)
        })
      }
      case 'run.advance': {
        await syncScopeEventsBeforeAnswer(context, opened, projectKey)
        const coordinators = buildRuntimeCoordinators(context, opened)
        return await advanceStageFromRequest(opened.runs, coordinators, projectKey, p)
      }
      case 'run.stop': {
        const { engine } = buildRuntimeCoordinators(context, opened)
        return await engine.stopRun(projectKey, z.string().parse(p.runId), 'stopped')
      }
    }
  } catch (error) {
    // Only an error's message reaches the panel.
    throw error instanceof LibraryError ? new Error(`${error.code}: ${error.message}`) : error
  } finally {
    db.close()
  }
}

async function handleTools(context: Context, rawInput: unknown) {
  return dispatchPipelineTools(context, rawInput, {
    openContextDb,
    requireProject,
    syncProjectUsage
  })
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
    registry.command('open', async () => ({ panelId: 'pipelines' }))
    registry.command('slot.run', async () => ({ panelId: 'pipelines', tab: 'run' }))
    registry.command('slot.history', async () => ({ panelId: 'pipelines', tab: 'history' }))
    registry.command('slot.badge', async () => ({ panelId: 'pipelines' }))
    registry.command('panel.projects', readPanelProjects)
    registry.command('panel.read', forCaller(handlePanelRead))
    registry.command('panel.action', forCaller(handlePanelAction))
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
            runs.replay.artifacts.purgeExpired()
            for (let index = 0; index < catalog.approved.length; index += 2) {
              if (Date.now() >= deadline) {
                break
              }
              await Promise.all(
                catalog.approved.slice(index, index + 2).map(async (projectKey) => {
                  try {
                    await syncScopeEvents(projectKey, { runs, engine, scope }, deadline)
                  } catch (error) {
                    console.error('Could not sync pipeline scope events', projectKey, error)
                  }
                  try {
                    await resumeWaitingStages(projectKey, { runs, engine, scope }, deadline)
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
  }
})
