import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { pipelineDefinitionSchema, stageHandoffPolicySchema } from './domain/pipeline-schema'
import { applyPipelinePatchToYaml } from './domain/pipeline-yaml'
import { LibraryError } from './library/definition-library'
import { LegacyHistoryStore } from './history/legacy-history-store'
import { presentOneOffStart } from './one-off/one-off-launch-state'
import { advanceStageFromRequest } from './stage-advance-request'
import { saveStageCopies } from './worker-frozen-inputs'
import { buildRuntimeCoordinators, type OpenedPluginContext } from './worker-providers'
import { changeReplayContent } from './worker-replay-settings'
import { recoverRunFromRequest, type RunRecoveryMemory } from './worker-run-recovery'
import { syncScopeEventsBeforeAnswer } from './worker-scope-events'
import { saveTestCommand } from './worker-test-commands'

const runRevision = z.number().int().positive().optional()
const agentPick = z.strictObject({
  agent: z.string().trim().min(1).max(64),
  model: z.string().trim().min(1).max(256).optional(),
  effort: z.string().trim().min(1).max(64).optional()
})
const tier = z.array(agentPick).max(32).optional()

/** Changes the library, its settings or a run for the desktop, and the few a paired device may make. */
export async function handlePanelAction(
  context: Context,
  rawInput: unknown,
  {
    openContextDb,
    requireProject,
    recovery
  }: {
    openContextDb: (context: Context) => Promise<OpenedPluginContext>
    requireProject: (approved: Set<string>, projectKey: string) => string
    recovery: RunRecoveryMemory
  }
) {
  const input = z
    .strictObject({
      projectKey: z.string().min(1),
      action: z.enum([
        'definition.create',
        'definition.import',
        'definition.previewYaml',
        'legacyHistory.import',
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
        'run.stop',
        'run.recover'
      ]),
      payload: z.record(z.string(), z.unknown())
    })
    .parse(rawInput)
  const caller = context.invocation
  const pairedScopedActions: Record<string, true> = {
    'oneOff.preflight': true,
    'run.advance': true,
    'run.recover': true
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
      case 'legacyHistory.import': {
        const catalog = await context.projects.catalog()
        const project = catalog.projects.find(({ id }) => `project:${id}` === projectKey)
        return new LegacyHistoryStore(db.db).importLegacyExport(
          projectKey,
          z.string().parse(p.exportText),
          {
            optIn: p.confirmed === true,
            sourceRepoIds: project?.sourceRepoIds,
            importedBy: caller.subject,
            now: new Date().toISOString()
          }
        )
      }
      case 'definition.import':
        return library.importYaml(
          projectKey,
          z.string().parse(p.id),
          z.string().parse(p.rawYaml),
          caller.subject
        )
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
      case 'definition.previewYaml': {
        const definition = pipelineDefinitionSchema.parse(p.definition)
        if (p.id !== definition.id) {
          throw new LibraryError('invalid_id', 'The pipeline ID cannot be changed.')
        }
        return { rawYaml: applyPipelinePatchToYaml(z.string().parse(p.rawYaml), definition) }
      }
      case 'definition.saveDefinition':
        return library.saveDefinition(projectKey, {
          definition: pipelineDefinitionSchema.parse(p.definition),
          baseYaml: z.string().optional().parse(p.baseYaml),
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
        return library.setTierOverrides(
          projectKey,
          z.strictObject({ cheap: tier, strong: tier }).parse(p.overrides)
        )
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
          startStageId: z.string().min(1).optional().parse(p.startStageId),
          defaultAgent: agentPick.optional().parse(p.defaultAgent),
          goal: z.string().parse(p.goal),
          startedBy: 'user'
        })
        return presentOneOffStart(opened.runs, started)
      }
      case 'oneOff.stop': {
        const { oneOff } = buildRuntimeCoordinators(context, opened)
        return await oneOff.stop(
          projectKey,
          z.string().parse(p.runId),
          runRevision.parse(p.expectedRevision)
        )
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
          startStageId: z.string().optional().parse(p.startStageId),
          runId: z.string().min(1).parse(p.runId),
          expectedRevision: z.number().int().positive().parse(p.expectedRevision),
          requireCoordinator: true
        })
      }
      case 'run.advance': {
        await syncScopeEventsBeforeAnswer(context, opened, projectKey)
        const coordinators = buildRuntimeCoordinators(context, opened)
        return await advanceStageFromRequest(opened.runs, coordinators, projectKey, p, true)
      }
      case 'run.stop': {
        const { engine } = buildRuntimeCoordinators(context, opened)
        return await engine.stopRun(
          projectKey,
          z.string().parse(p.runId),
          'stopped',
          runRevision.parse(p.expectedRevision)
        )
      }
      case 'run.recover':
        return await recoverRunFromRequest(context, opened, projectKey, p, recovery, 'panel')
    }
  } catch (error) {
    // Only an error's message reaches the panel.
    throw error instanceof LibraryError ? new Error(`${error.code}: ${error.message}`) : error
  } finally {
    db.close()
  }
}
