import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { runsListParams } from './contracts/pipelines-exports-v1'
import { rechecksReportParams, runsRechecksParams } from './contracts/pipelines-rechecks-v1'
import type { RunHistoryStore } from './history/run-history'
import { withoutReportIds } from './engine/reviewer-report-id'
import { withStageCompletions } from './history/stage-completion'
import { LibraryError } from './library/library-error'
import {
  admitStageReport,
  launchedSessionId,
  oneOffLaunchState,
  presentOneOffStart
} from './one-off/one-off-launch-state'
import { PIPELINE_TOOL_DEFINITIONS } from './pipeline-tool-definitions'
import { mayUseTool, readDefinition, runDefinitionChangeTool } from './worker-definition-tools'
import { advanceStageFromRequest } from './stage-advance-request'
import { readStageBehavior } from './stage-behavior'
import { buildRuntimeCoordinators, type OpenedPluginContext } from './worker-providers'
import { recheckPage } from './replay/recheck-records'
import { recheckReport } from './replay/recheck-report'
import {
  readRunRecovery,
  recoverRunFromRequest,
  type RunRecoveryMemory
} from './worker-run-recovery'
import { reportedFindingSchema } from './replay/reported-findings'
import { syncScopeEventsBeforeAnswer } from './worker-scope-events'
import {
  StageToolError,
  handoffStageTool,
  launchStageTool,
  showStageTool,
  skipStageTool
} from './stage-tools'

// these act for the owner, who is not held to a launch ID.
const OWNER_CALLERS = new Set(['desktop', 'paired-device', 'avatar'])

export async function dispatchPipelineTools(
  context: Context,
  rawInput: unknown,
  deps: {
    openContextDb: (context: Context) => Promise<OpenedPluginContext>
    requireProject: (approved: Set<string>, projectKey: string) => string
    syncProjectUsage: (
      context: Context,
      history: RunHistoryStore,
      projectKey: string
    ) => Promise<void>
    recovery: RunRecoveryMemory
  }
) {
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
          "Manage pipeline definitions, inspect revision history, run one-off pipelines, advance stages, and query run costs. To change a definition, read it with definitions_get, then call definitions_save, definitions_archive or definitions_restore with that revision: the owner sees the exact change and approves it. If it is refused as stale, read it again and prepare the change from the new version. A saved change is in Pipelines, under Library, by the pipeline's name. To explain a run, read its stages, checks and reasons with runs_get, and never guess what it doesn't say. Its recovery part says why the run is waiting: use runs_recover to check an item again, and leave what needs a person to the owner. When a stage's gate is a review, its reviewer records the verdict with stage_verdict before stage_advance. A reviewer can read cited evidence of what the work changed with stage_behavior; it is optional and decides nothing. When a stage's check is test-fails-now, such as Reproduce in Bug fix, pass the reproduction test to stage_advance as testCommand and testFile. To apply a pipeline to a workstream, use quirky.workstreams workstreams_list or workstreams_show and pass the workstream's id as scopeId to runs_apply, not a workspace id."
      },
      tools: PIPELINE_TOOL_DEFINITIONS.filter((tool) => mayUseTool(context, tool.name))
    }
  }
  if (!mayUseTool(context, req.name)) {
    return { ok: false, code: 'owner_only', message: 'Only the owner can approve this change.' }
  }
  const opened = await deps.openContextDb(context)
  const { db, library, history, approved } = opened
  const actsForOwner = OWNER_CALLERS.has(context.invocation?.kind ?? '')
  const isStale = async (projectKey: string, runId: string, stageId: string, launch?: string) => {
    if (actsForOwner) {
      return false
    }
    const { engine } = buildRuntimeCoordinators(context, opened)
    const claim = { runId, stageId, launch }
    return (await admitStageReport(opened.runs, engine, projectKey, claim)) === 'stale'
  }
  try {
    const projectKey = deps.requireProject(approved, req.projectKey)
    const args = (req.input ?? {}) as Record<string, unknown>
    const changed = runDefinitionChangeTool(context, library, projectKey, req.name, args)
    if (changed) {
      return changed
    }
    switch (req.name) {
      case 'definitions_list':
        return {
          ok: true,
          value: library.list(projectKey, {
            includeArchived: z.boolean().optional().parse(args.includeArchived)
          })
        }
      case 'definitions_get':
        return { ok: true, value: readDefinition(library, projectKey, z.string().parse(args.id)) }
      case 'definitions_revisions':
        return { ok: true, value: library.listRevisions(projectKey, z.string().parse(args.id)) }
      case 'runs_list':
        await deps.syncProjectUsage(context, history, projectKey)
        return { ok: true, value: history.listRuns(projectKey, runsListParams.parse(args)) }
      case 'runs_get': {
        await syncScopeEventsBeforeAnswer(context, opened, projectKey)
        await deps.syncProjectUsage(context, history, projectKey)
        const runId = z.string().parse(args.runId)
        const { run, wait, recovery } = await readRunRecovery(
          context,
          opened.runs,
          projectKey,
          runId,
          deps.recovery,
          'tool'
        )
        const detail = withStageCompletions(history.getRunDetail(projectKey, runId), run)
        return {
          ok: true,
          value: detail && {
            ...detail,
            launch: oneOffLaunchState(opened.runs, run),
            wait,
            recovery
          }
        }
      }
      case 'runs_rechecks': {
        const query = runsRechecksParams.parse(args)
        const run = opened.runs.getRun(projectKey, query.runId)
        return run
          ? {
              ok: true,
              value: recheckPage(
                run,
                opened.runs.replay.ledger.records(projectKey, run.runId),
                query.cursor
              )
            }
          : { ok: false, code: 'not_found', message: 'There is no such run in this project.' }
      }
      case 'rechecks_report': {
        const { runIds } = rechecksReportParams.parse(args)
        await deps.syncProjectUsage(context, history, projectKey)
        return { ok: true, value: recheckReport(opened.runs, projectKey, runIds) }
      }
      case 'runs_apply': {
        const input = z
          .strictObject({
            operationId: z.string().min(1),
            scopeId: z.string().min(1),
            pipelineId: z.string().min(1)
          })
          .parse(args)
        const { engine } = buildRuntimeCoordinators(context, opened)
        return { ok: true, value: await engine.apply(projectKey, input) }
      }
      case 'one_off_preflight': {
        const { oneOff } = buildRuntimeCoordinators(context, opened)
        return {
          ok: true,
          value: await oneOff.preflight(projectKey, {
            workspaceId: z.string().parse(args.workspaceId),
            hostId: z.string().optional().parse(args.hostId)
          })
        }
      }
      case 'one_off_start': {
        const { oneOff } = buildRuntimeCoordinators(context, opened)
        const started = await oneOff.start(projectKey, {
          operationId: z.string().parse(args.operationId),
          workspaceId: z.string().parse(args.workspaceId),
          workspaceLabel: z.string().parse(args.workspaceId),
          hostId: z.string().optional().parse(args.hostId),
          pipelineId: z.string().parse(args.pipelineId),
          goal: z.string().parse(args.goal),
          startedBy: 'agent'
        })
        return { ok: true, value: presentOneOffStart(opened.runs, started) }
      }
      case 'stage_advance': {
        await syncScopeEventsBeforeAnswer(context, opened, projectKey)
        const runId = z.string().parse(args.runId)
        const stageId = z.string().parse(args.stageId)
        const launch = z.string().optional().parse(args.launch)
        if (await isStale(projectKey, runId, stageId, launch)) {
          const run = opened.runs.getRun(projectKey, runId)
          return { ok: true, value: { outcome: 'stale-discarded', run } }
        }
        const coordinators = buildRuntimeCoordinators(context, opened)
        return {
          ok: true,
          value: await advanceStageFromRequest(opened.runs, coordinators, projectKey, {
            ...withoutReportIds(args),
            handoffId: args.handoffId
          })
        }
      }
      case 'stage_verdict': {
        const input = z
          .strictObject({
            runId: z.string().min(1),
            stageId: z.string().min(1),
            launch: z.string().min(1).optional(),
            status: z.enum(['pass', 'fail']),
            summary: z.string().min(1),
            findings: z.array(reportedFindingSchema).optional(),
            memberKey: z.string().min(1).optional(),
            reviewedCommit: z
              .string()
              .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
              .optional(),
            handoffId: z.string().min(1).optional()
          })
          .parse({ ...withoutReportIds(args), handoffId: args.handoffId })
        await syncScopeEventsBeforeAnswer(context, opened, projectKey)
        if (await isStale(projectKey, input.runId, input.stageId, input.launch)) {
          throw new Error(
            'stage_worker_mismatch: this launch is not the one bound to the stage, so no verdict was recorded.'
          )
        }
        const { engine } = buildRuntimeCoordinators(context, opened)
        const reviewer = actsForOwner
          ? null
          : launchedSessionId(
              opened.runs.getRun(projectKey, input.runId),
              input.stageId,
              input.launch
            )
        return {
          ok: true,
          value: await engine.recordReviewerVerdict(projectKey, {
            runId: input.runId,
            stageId: input.stageId,
            bySessionId: reviewer ?? `tool:${context.invocation?.subject ?? 'unknown'}`,
            status: input.status,
            summary: input.summary,
            findingKeys: input.findings,
            memberKey: input.memberKey,
            reviewedCommit: input.reviewedCommit,
            handoffId: input.handoffId
          })
        }
      }
      case 'stage_show': {
        await syncScopeEventsBeforeAnswer(context, opened, projectKey)
        const coordinators = buildRuntimeCoordinators(context, opened)
        return {
          ok: true,
          value: await showStageTool(
            {
              runs: opened.runs,
              scope: coordinators.scope,
              engine: coordinators.engine,
              gates: coordinators.gates
            },
            context,
            projectKey,
            args
          )
        }
      }
      case 'stage_launch': {
        await syncScopeEventsBeforeAnswer(context, opened, projectKey)
        const coordinators = buildRuntimeCoordinators(context, opened)
        return {
          ok: true,
          value: await launchStageTool(
            {
              runs: opened.runs,
              scope: coordinators.scope,
              engine: coordinators.engine,
              gates: coordinators.gates
            },
            context,
            projectKey,
            args
          )
        }
      }
      case 'stage_skip_request': {
        await syncScopeEventsBeforeAnswer(context, opened, projectKey)
        const coordinators = buildRuntimeCoordinators(context, opened)
        return {
          ok: true,
          value: await skipStageTool(
            {
              runs: opened.runs,
              scope: coordinators.scope,
              engine: coordinators.engine,
              gates: coordinators.gates
            },
            context,
            projectKey,
            args
          )
        }
      }
      case 'stage_handoff': {
        await syncScopeEventsBeforeAnswer(context, opened, projectKey)
        const coordinators = buildRuntimeCoordinators(context, opened)
        return {
          ok: true,
          value: await handoffStageTool(
            {
              runs: opened.runs,
              scope: coordinators.scope,
              engine: coordinators.engine,
              gates: coordinators.gates
            },
            context,
            projectKey,
            args
          )
        }
      }
      case 'stage_behavior': {
        const { scope } = buildRuntimeCoordinators(context, opened)
        return {
          ok: true,
          value: await readStageBehavior(context, { runs: opened.runs, scope }, projectKey, args)
        }
      }
      case 'runs_stop': {
        const { engine } = buildRuntimeCoordinators(context, opened)
        return {
          ok: true,
          value: await engine.stopRun(
            projectKey,
            z.string().parse(args.runId),
            'stopped',
            z.number().int().positive().optional().parse(args.expectedRevision)
          )
        }
      }
      case 'runs_recover':
        return args.action === 'cancel'
          ? { ok: false, code: 'use_runs_stop', message: 'Use runs_stop to stop this run.' }
          : {
              ok: true,
              value: await recoverRunFromRequest(
                context,
                opened,
                projectKey,
                args,
                deps.recovery,
                'tool'
              )
            }
      default:
        return { ok: false, code: 'unknown_tool', message: `Unknown tool: ${String(req.name)}` }
    }
  } catch (error) {
    if (error instanceof LibraryError) {
      return { ok: false, code: error.code, message: error.message }
    }
    if (error instanceof StageToolError) {
      return { ok: false, code: error.code, message: error.message }
    }
    throw error
  } finally {
    db.close()
  }
}
