import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { runsListParams } from './contracts/pipelines-exports-v1'
import type { RunHistoryStore } from './history/run-history'
import { advanceStageFromRequest } from './stage-advance-request'
import { STAGE_BEHAVIOR_DEFINITION, readStageBehavior } from './stage-behavior'
import { buildRuntimeCoordinators, type OpenedPluginContext } from './worker-providers'
import { syncScopeEventsBeforeAnswer } from './worker-scope-events'

export const PIPELINE_TOOL_DEFINITIONS = [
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
    name: 'definitions_create',
    description: 'Create a pipeline definition from a starter template.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        starter: { type: 'string', enum: ['feature', 'bug-fix', 'blank'] }
      }
    }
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
        handoffNote: {
          type: 'string',
          description:
            'What this stage produced, in a sentence or two. The owner reads it on the approval card.'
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
        }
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
        status: { type: 'string', enum: ['pass', 'fail'] },
        summary: { type: 'string', description: 'What the reviewer found, in a sentence or two.' },
        findings: {
          type: 'array',
          items: { type: 'string' },
          description: 'Short names of the problems found, for a fail.'
        },
        memberKey: {
          type: 'string',
          description: 'Only this workspace of the workstream. Leave out to cover all of them.'
        }
      }
    }
  },
  STAGE_BEHAVIOR_DEFINITION,
  {
    name: 'runs_stop',
    description: 'Stop an active pipeline or one-off run.',
    inputSchema: {
      type: 'object',
      required: ['runId'],
      properties: { runId: { type: 'string' } }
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
          "Manage pipeline definitions, inspect revision history, run one-off pipelines, advance stages, and query run costs. When a stage's gate is a review, its reviewer records the verdict with stage_verdict before stage_advance. A reviewer can read cited evidence of what the work changed with stage_behavior; it is optional and decides nothing. When a stage's check is test-fails-now, such as Reproduce in Bug fix, pass the reproduction test to stage_advance as testCommand and testFile. To apply a pipeline to a workstream, use quirky.workstreams workstreams_list or workstreams_show and pass the workstream's id as scopeId to runs_apply, not a workspace id."
      },
      tools: PIPELINE_TOOL_DEFINITIONS
    }
  }
  const opened = await deps.openContextDb(context)
  const { db, library, history, approved } = opened
  try {
    const projectKey = deps.requireProject(approved, req.projectKey)
    const args = (req.input ?? {}) as Record<string, unknown>
    switch (req.name) {
      case 'definitions_list':
        return { ok: true, value: library.list(projectKey) }
      case 'definitions_get':
        return { ok: true, value: library.get(projectKey, z.string().parse(args.id)) }
      case 'definitions_revisions':
        return { ok: true, value: library.listRevisions(projectKey, z.string().parse(args.id)) }
      case 'definitions_create': {
        const input = z
          .object({
            id: z.string().min(1),
            name: z.string().optional(),
            starter: z.enum(['feature', 'bug-fix', 'blank']).optional()
          })
          .parse(args)
        return {
          ok: true,
          value: library.create(projectKey, {
            id: input.id,
            name: input.name,
            starter: input.starter ?? 'blank',
            actor: context.invocation?.subject ?? 'tool'
          })
        }
      }
      case 'runs_list':
        await deps.syncProjectUsage(context, history, projectKey)
        return { ok: true, value: history.listRuns(projectKey, runsListParams.parse(args)) }
      case 'runs_get':
        await syncScopeEventsBeforeAnswer(context, opened, projectKey)
        await deps.syncProjectUsage(context, history, projectKey)
        return { ok: true, value: history.getRunDetail(projectKey, z.string().parse(args.runId)) }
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
        return {
          ok: true,
          value: await oneOff.start(projectKey, {
            operationId: z.string().parse(args.operationId),
            workspaceId: z.string().parse(args.workspaceId),
            workspaceLabel: z.string().parse(args.workspaceId),
            hostId: z.string().optional().parse(args.hostId),
            pipelineId: z.string().parse(args.pipelineId),
            goal: z.string().parse(args.goal),
            startedBy: 'agent'
          })
        }
      }
      case 'stage_advance': {
        await syncScopeEventsBeforeAnswer(context, opened, projectKey)
        const coordinators = buildRuntimeCoordinators(context, opened)
        return {
          ok: true,
          value: await advanceStageFromRequest(opened.runs, coordinators, projectKey, args)
        }
      }
      case 'stage_verdict': {
        const input = z
          .strictObject({
            runId: z.string().min(1),
            stageId: z.string().min(1),
            status: z.enum(['pass', 'fail']),
            summary: z.string().min(1),
            findings: z.array(z.string().min(1)).optional(),
            memberKey: z.string().min(1).optional()
          })
          .parse(args)
        await syncScopeEventsBeforeAnswer(context, opened, projectKey)
        const { engine } = buildRuntimeCoordinators(context, opened)
        return {
          ok: true,
          value: await engine.recordReviewerVerdict(projectKey, {
            runId: input.runId,
            stageId: input.stageId,
            bySessionId: `tool:${context.invocation?.subject ?? 'unknown'}`,
            status: input.status,
            summary: input.summary,
            findingKeys: input.findings,
            memberKey: input.memberKey
          })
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
          value: await engine.stopRun(projectKey, z.string().parse(args.runId), 'stopped')
        }
      }
      default:
        return { ok: false, code: 'unknown_tool', message: `Unknown tool: ${String(req.name)}` }
    }
  } finally {
    db.close()
  }
}
