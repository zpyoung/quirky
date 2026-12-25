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
import {
  DEFINITION_CHANGE_TOOLS,
  mayUseTool,
  readDefinition,
  runDefinitionChangeTool
} from './worker-definition-tools'
import { advanceStageFromRequest } from './stage-advance-request'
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

const EXPECTED_REVISION_INPUT = {
  type: 'number',
  description:
    'The recovery.revision you read with runs_get. If the run has changed since, nothing happens. Leave it out to act on the run as it is now.'
}

const LAUNCH_INPUT = {
  type: 'string',
  description:
    'The launch ID from your brief, if it has one. A one-off stage agent cannot hand over without it.'
}

// these act for the owner, who is not held to a launch ID.
const OWNER_CALLERS = new Set(['desktop', 'paired-device', 'avatar'])

export const PIPELINE_TOOL_DEFINITIONS = [
  {
    name: 'definitions_list',
    description:
      'List pipeline definitions in the approved project, with the problems that stop an invalid one from starting.',
    inputSchema: { type: 'object', properties: { includeArchived: { type: 'boolean' } } }
  },
  {
    name: 'definitions_get',
    description:
      'Get a pipeline definition: its YAML, revision and problems, and an explanation with the agents, skills, commands, inputs and defaults it resolves to.',
    inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } }
  },
  {
    name: 'definitions_revisions',
    description: 'List immutable revisions of a pipeline definition.',
    inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } }
  },
  ...DEFINITION_CHANGE_TOOLS,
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
    description:
      'Inspect stage timing, gate checks, decisions and cost breakdown of a run. recovery says why it is waiting, recovering or uncertain, and which actions are safe.',
    inputSchema: {
      type: 'object',
      required: ['runId'],
      properties: { runId: { type: 'string' } }
    }
  },
  {
    name: 'runs_rechecks',
    description:
      'List the checks a run repeated for later stages, why, what they found and took, and what its approved requirements stand at. Pass the returned cursor for the next page.',
    inputSchema: {
      type: 'object',
      required: ['runId'],
      properties: { runId: { type: 'string' }, cursor: { type: 'string' } }
    }
  },
  {
    name: 'rechecks_report',
    description:
      'Compare what repeating checks and reviews took for each repair strategy, and runs with a recheck policy against runs without one. Covers the newest 100 runs unless runIds are given.',
    inputSchema: {
      type: 'object',
      properties: { runIds: { type: 'array', items: { type: 'string' }, maxItems: 100 } }
    }
  },
  {
    name: 'runs_apply',
    description:
      "Apply a pipeline to an active workstream. Set scopeId to the workstream's id. Reuse operationId when retrying.",
    inputSchema: {
      type: 'object',
      required: ['operationId', 'scopeId', 'pipelineId'],
      properties: {
        operationId: { type: 'string' },
        scopeId: {
          type: 'string',
          description:
            "The workstream's id from quirky.workstreams workstreams_list or workstreams_show, not a workspace id."
        },
        pipelineId: { type: 'string' }
      }
    }
  },
  {
    name: 'one_off_preflight',
    description: 'Check workspace state, dirty files, live agents, and eligible pipelines.',
    inputSchema: {
      type: 'object',
      required: ['workspaceId'],
      properties: { workspaceId: { type: 'string' }, hostId: { type: 'string' } }
    }
  },
  {
    name: 'one_off_start',
    description: 'Start a one-off pipeline run on an approved workspace.',
    inputSchema: {
      type: 'object',
      required: ['operationId', 'workspaceId', 'pipelineId', 'goal'],
      properties: {
        operationId: { type: 'string' },
        workspaceId: { type: 'string' },
        hostId: { type: 'string' },
        pipelineId: { type: 'string' },
        goal: { type: 'string' }
      }
    }
  },
  {
    name: 'stage_advance',
    description: 'Request verification and advancement of the current pipeline stage.',
    inputSchema: {
      type: 'object',
      required: ['runId', 'stageId'],
      properties: {
        runId: { type: 'string' },
        stageId: { type: 'string' },
        launch: LAUNCH_INPUT,
        handoffNote: {
          type: 'string',
          description:
            'What this stage produced, in a sentence or two. The owner reads it on the approval card.'
        },
        handoffId: {
          type: 'string',
          description:
            'The handoffId your instructions gave you, if any. An agent that was replaced is told its result came too late.'
        },
        testCommand: {
          type: 'string',
          description:
            "The command that runs only the reproduction test, from the repository root of a clean checkout without installed dependencies, so include any install step. Required with testFile when the stage's check is test-fails-now, such as Reproduce, or when it is fails-at-base-passes-now and no earlier stage locked a test."
        },
        testFile: {
          type: 'string',
          description:
            "The reproduction test file's path from the repository root. Quirky keeps a copy, so later checks run this version."
        },
        memberKey: {
          type: 'string',
          description: 'The workspace that holds the test, when the workstream has several.'
        },
        expectedRevision: EXPECTED_REVISION_INPUT
      }
    }
  },
  {
    name: 'stage_verdict',
    description:
      "Record a reviewer's pass or fail for a stage whose gate is a review, such as Tech spec or Review, then call stage_advance. Only the reviewer records it, never the agent that wrote the work. Commit the reviewed work first: a pass counts for each workspace's current commit and is void once it changes.",
    inputSchema: {
      type: 'object',
      required: ['runId', 'stageId', 'status', 'summary'],
      properties: {
        runId: { type: 'string' },
        stageId: { type: 'string' },
        launch: LAUNCH_INPUT,
        status: { type: 'string', enum: ['pass', 'fail'] },
        summary: { type: 'string', description: 'What the reviewer found, in a sentence or two.' },
        findings: {
          type: 'array',
          items: {
            anyOf: [
              { type: 'string' },
              {
                type: 'object',
                required: ['id'],
                additionalProperties: false,
                properties: {
                  id: {
                    type: 'string',
                    description:
                      'Letters, digits and : . _ - only. Use the same id when the problem is still there in a later review.'
                  },
                  title: { type: 'string' },
                  expected: { type: 'string', description: 'What should happen.' },
                  observed: { type: 'string', description: 'What happens instead.' },
                  reproduction: { type: 'string', description: 'How to see it.' },
                  evidence: { type: 'string', description: 'Files, lines or output that show it.' },
                  criterion: {
                    type: 'string',
                    description: 'ID of the approved requirement it breaks, if any.'
                  }
                }
              }
            ]
          },
          description:
            'The problems found, for a fail: short names, or objects with what was expected and seen.'
        },
        memberKey: {
          type: 'string',
          description: 'Only this workspace of the workstream. Leave out to cover all of them.'
        },
        reviewedCommit: {
          type: 'string',
          description:
            'The full ID of the commit you reviewed, for one Git workspace. A pass is void if the workspace has moved on from it.'
        },
        handoffId: {
          type: 'string',
          description: 'The handoffId your instructions gave you, if any.'
        }
      }
    }
  },
  {
    name: 'runs_stop',
    description: 'Stop an active pipeline or one-off run.',
    inputSchema: {
      type: 'object',
      required: ['runId'],
      properties: { runId: { type: 'string' }, expectedRevision: EXPECTED_REVISION_INPUT }
    }
  },
  {
    name: 'runs_recover',
    description:
      "Check one waiting item of a run again: an unconfirmed agent start, a question that wasn't delivered or read back, or a workspace that is still held. It repeats the same saved operation and never starts a second one. Read the run with runs_get first and pass the item's id and version from recovery.items. The answer always carries the current state. Only a person can retry a check, and runs_stop stops a run.",
    inputSchema: {
      type: 'object',
      required: ['runId', 'itemId', 'version', 'action'],
      properties: {
        runId: { type: 'string' },
        itemId: { type: 'string' },
        version: { type: 'string' },
        action: { type: 'string', enum: ['reconcile', 'retry'] }
      }
    }
  }
]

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
          "Manage pipeline definitions, inspect revision history, run one-off pipelines, advance stages, and query run costs. To change a definition, read it with definitions_get, then call definitions_save, definitions_archive or definitions_restore with that revision: the owner sees the exact change and approves it. If it is refused as stale, read it again and prepare the change from the new version. A saved change is in Pipelines, under Library, by the pipeline's name. To explain a run, read its stages, checks and reasons with runs_get, and never guess what it doesn't say. Its recovery part says why the run is waiting: use runs_recover to check an item again, and leave what needs a person to the owner. When a stage's gate is a review, its reviewer records the verdict with stage_verdict before stage_advance. When a stage's check is test-fails-now, such as Reproduce in Bug fix, pass the reproduction test to stage_advance as testCommand and testFile. To apply a pipeline to a workstream, use quirky.workstreams workstreams_list or workstreams_show and pass the workstream's id as scopeId to runs_apply, not a workspace id."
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
    throw error
  } finally {
    db.close()
  }
}
