import { randomUUID } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import type { WorkstreamClose } from './domain/workstream-close'
import type { WorkstreamCoordination } from './domain/workstream-coordination'
import type { WorkstreamDecisions } from './domain/workstream-decisions'
import type { WorkstreamLifecycle } from './domain/workstream-lifecycle'
import { reconcileWorkstreamCompletion } from './domain/workstream-completion'
import type { WorkstreamProgress } from './domain/workstream-progress'
import { memberProjectKey, workspaceIdentity } from './domain/member-project'
import type { WorkstreamRecord } from './domain/workstream-types'
import { sha256Hex, type WorkstreamsDb } from './store/workstreams-db'

const createWorkstreamArgs = z.strictObject({
  name: z.string().min(1),
  goal: z.string().optional(),
  workerCap: z.number().int().min(1).max(32).optional(),
  liaisonEnabled: z.boolean().optional(),
  operationId: z.string().min(1).optional(),
  launchOrchestrator: z.boolean().optional(),
  orchestratorAgent: z.string().min(1).optional(),
  initialRepos: z
    .array(
      z.strictObject({
        repoId: z.string().min(1),
        hostId: z.string().min(1).optional(),
        baseRef: z.string().min(1).optional(),
        label: z.string().min(1).optional()
      })
    )
    .optional(),
  attachedWorkspaces: z
    .array(
      z.strictObject({
        workspaceId: z.string().min(1),
        hostId: z.string().min(1),
        label: z.string().min(1),
        isFolder: z.boolean(),
        repoId: z.string().nullable().optional(),
        branch: z.string().nullable().optional()
      })
    )
    .optional()
})

const attachMemberArgs = z.strictObject({
  id: z.string().min(1),
  expectedRevision: z.number().int().positive(),
  workspaceId: z.string().min(1),
  hostId: z.string().min(1),
  label: z.string().min(1),
  isFolder: z.boolean(),
  repoId: z.string().min(1).nullable().optional(),
  branch: z.string().nullable().optional(),
  workers: z
    .array(
      z.strictObject({
        sessionId: z.string().min(1),
        agent: z.string().min(1),
        model: z.string().nullable().optional(),
        startedAt: z.iso.datetime().optional()
      })
    )
    .optional()
})

function toolOutcome(result: { ok: true } | { ok: false; code: string; reason: string }) {
  return result.ok
    ? { ok: true as const, value: result }
    : { ok: false as const, code: result.code, message: result.reason }
}

export const WORKSTREAM_TOOL_CATALOG = [
  {
    name: 'workstreams_list',
    description:
      'List workstreams with linked issues, saved summaries and live workspace, PR/MR and agent progress. Optional archive and search filters.',
    inputSchema: {
      type: 'object',
      properties: {
        archived: { type: 'boolean' },
        query: { type: 'string' }
      }
    }
  },
  {
    name: 'workstreams_show',
    description:
      'Show a workstream with its linked issue, todos, decisions, saved summary and live workspace, PR/MR and agent progress.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'string' } }
    }
  },
  {
    name: 'workstreams_create',
    description:
      'Create a workstream with home docs and optional local or remote repo and folder members. Set launchOrchestrator to start its coordinator; reuse operationId when retrying. Returns before startup finishes: orchestratorSessionId is null while starting. Read workstreams_show for the session ID or stopReason if stopped.',
    inputSchema: z.toJSONSchema(createWorkstreamArgs, { io: 'input' })
  },
  {
    name: 'workstreams_member_attach',
    description:
      'Attach an existing CLI-created worktree or folder and its already-started worker sessions to a workstream. Read workstreams_show for expectedRevision. Include repoId and branch for PR/MR progress. Open agents in that workspace are discovered from the project session directory; optionally include workers with sessionId and agent to retain agents that have already ended or are remote. Repeat after starting agents later on the same workspace; existing members and sessions are not duplicated. If startedAt is unknown it defaults to registration time. This records associations; it does not launch or take ownership of the workspace or agents.',
    inputSchema: z.toJSONSchema(attachMemberArgs, { io: 'input' })
  },
  {
    name: 'workstreams_todo_add',
    description: 'Add a todo item to a workstream.',
    inputSchema: {
      type: 'object',
      required: ['id', 'text'],
      properties: { id: { type: 'string' }, text: { type: 'string' } }
    }
  },
  {
    name: 'workstreams_todo_update',
    description: 'Update a todo state, text, or owner session.',
    inputSchema: {
      type: 'object',
      required: ['id', 'todoId'],
      properties: {
        id: { type: 'string' },
        todoId: { type: 'string' },
        text: { type: 'string' },
        state: { type: 'string', enum: ['open', 'in-progress', 'done'] },
        ownerSessionId: { type: 'string' }
      }
    }
  },
  {
    name: 'workstreams_milestone',
    description: 'Record a milestone or log entry in a workstream activity feed.',
    inputSchema: {
      type: 'object',
      required: ['id', 'summary'],
      properties: {
        id: { type: 'string' },
        kind: { type: 'string', enum: ['milestone', 'log', 'report', 'directive'] },
        summary: { type: 'string' }
      }
    }
  },
  {
    name: 'workstreams_decision_request',
    description: 'Request a decision from the liaison or owner. Reuse operationId when retrying.',
    inputSchema: {
      type: 'object',
      required: ['id', 'question'],
      properties: {
        id: { type: 'string' },
        question: { type: 'string' },
        operationId: { type: 'string' },
        floor: { type: 'string', enum: ['scope-change', 'irreversible'] },
        options: { type: 'array' }
      }
    }
  },
  {
    name: 'workstreams_decision_settle',
    description: 'Settle an open workstream decision.',
    inputSchema: {
      type: 'object',
      required: ['id', 'decisionId'],
      properties: {
        id: { type: 'string' },
        decisionId: { type: 'string' },
        optionId: { type: 'string' },
        text: { type: 'string' },
        precedentId: { type: 'string' }
      }
    }
  },
  {
    name: 'workstreams_rule_add',
    description: 'Add a standing rule for liaison decision handling.',
    inputSchema: {
      type: 'object',
      required: ['id', 'text'],
      properties: { id: { type: 'string' }, text: { type: 'string' } }
    }
  },
  {
    name: 'workstreams_summary_set',
    description: 'Update the 3-part workstream summary (stand, next, risks).',
    inputSchema: {
      type: 'object',
      required: ['id', 'stand', 'next', 'reason'],
      properties: {
        id: { type: 'string' },
        stand: { type: 'string' },
        next: { type: 'string' },
        risks: { type: 'string' },
        reason: { type: 'string' }
      }
    }
  },
  {
    name: 'workstreams_close_preview',
    description: 'Generate a safety-checked close preview with per-member Git evidence.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'string' } }
    }
  },
  {
    name: 'workstreams_close_commit',
    description: 'Commit a safe close using a fresh preview ID and selected owned member removals.',
    inputSchema: {
      type: 'object',
      required: ['id', 'previewId'],
      properties: {
        id: { type: 'string' },
        previewId: { type: 'string' },
        removeMemberKeys: { type: 'array', items: { type: 'string' } }
      }
    }
  },
  {
    name: 'workstreams_reopen',
    description: 'Reopen an archived normal workstream at a new lifecycle epoch.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'string' } }
    }
  }
]

export type WorkstreamServices = {
  db: WorkstreamsDb
  lifecycle: WorkstreamLifecycle
  coordination: WorkstreamCoordination
  decisions: WorkstreamDecisions
  closer: WorkstreamClose
}

const toolRequestSchema = z.object({
  method: z.enum(['list', 'call']),
  projectKey: z.string().min(1),
  name: z.string().optional(),
  input: z.record(z.string(), z.unknown()).optional()
})

export async function dispatchWorkstreamTool(
  context: Context,
  rawInput: unknown,
  services: WorkstreamServices,
  requireProject: (context: Context, projectKey: string) => Promise<void>
): Promise<unknown> {
  const req = toolRequestSchema.parse(rawInput)
  await requireProject(context, req.projectKey)
  if (req.method === 'list') {
    return {
      skill: {
        name: 'quirky-workstreams',
        instructions:
          'Create and inspect workstreams, start their coordinator with launchOrchestrator, and maintain todos, activity and summaries. After creating worktrees or starting agents with the CLI, call workstreams_member_attach with the workstream id, current expectedRevision, workspace identity, repoId, branch and worker session identities. Do this for every worker, including reviewers started later. CLI launches alone do not register workstream progress. List and show return progress checked from live workspaces, PRs/MRs and sessions; join it to members by memberKey and sessions by sessionId. Use progress for current agent state and waitingReason; a saved summary or orchestratorSessionId does not prove work is running. Completed tracked work is automatically archived without deleting workspaces or stopping agents. Keep tasks updated and attach every work workspace so completion can be verified. Unavailable progress is unknown, not finished. Creation returns before the coordinator finishes starting, so orchestratorSessionId is null during startup. Use workstreams_show with the created workstream id to read orchestratorSessionId before messaging the coordinator. If the workstream is stopped, read stopReason instead of messaging.'
      },
      tools: WORKSTREAM_TOOL_CATALOG
    }
  }
  const args = req.input ?? {}
  const actor = context.invocation?.subject ?? 'owner'
  switch (req.name) {
    case 'workstreams_list': {
      const workstreams = services.db.listWorkstreams(req.projectKey, {
        includeArchived: Boolean(args.archived),
        query: typeof args.query === 'string' ? args.query : undefined
      })
      const value: (WorkstreamRecord & { progress: WorkstreamProgress })[] = []
      for (const ws of workstreams) {
        const { workstream, progress } = await reconcileWorkstreamCompletion(
          context,
          services.db,
          ws
        )
        if (args.archived || workstream.status !== 'archived') {
          value.push({ ...workstream, progress })
        }
      }
      return { ok: true, value }
    }
    case 'workstreams_show': {
      const ws = services.db.getWorkstream(req.projectKey, z.string().parse(args.id))
      if (!ws) {
        return { ok: false, code: 'not_found', message: 'Workstream not found.' }
      }
      const { workstream, progress } = await reconcileWorkstreamCompletion(context, services.db, ws)
      return { ok: true, value: { ...workstream, progress } }
    }
    case 'workstreams_create': {
      const { operationId, ...input } = createWorkstreamArgs.parse(args)
      const outcome = await services.lifecycle.create({
        ...input,
        operationId: operationId ?? `tool_${randomUUID().slice(0, 10)}`,
        projectKey: req.projectKey
      })
      return outcome.status === 'created'
        ? { ok: true, value: outcome.workstream }
        : { ok: false, code: outcome.code, message: outcome.reason }
    }
    case 'workstreams_member_attach': {
      const { id, ...input } = attachMemberArgs.parse(args)
      const ws = services.db.getWorkstream(req.projectKey, id)
      const catalog = await context.projects?.catalog().catch(() => null)
      const memberProject = memberProjectKey(catalog, req.projectKey, input)
      const directory =
        memberProject && input.hostId === 'local'
          ? await context.sessions?.list?.({ projectKey: memberProject }).catch(() => null)
          : null
      const discovered = (directory?.sessions ?? [])
        .filter(
          (session) =>
            workspaceIdentity(session.workspaceId) === workspaceIdentity(input.workspaceId) &&
            !ws?.sessions.some((registered) => registered.sessionId === session.sessionId)
        )
        .map((session) => ({ sessionId: session.sessionId, agent: session.agent ?? 'unknown' }))
      return toolOutcome(
        services.lifecycle.attachMember({
          ...input,
          workers: [...(input.workers ?? []), ...discovered],
          projectKey: req.projectKey,
          workstreamId: id
        })
      )
    }
    case 'workstreams_todo_add':
      return toolOutcome(
        services.coordination.addTodo({
          projectKey: req.projectKey,
          workstreamId: z.string().parse(args.id),
          text: z.string().min(1).parse(args.text),
          actor
        })
      )
    case 'workstreams_todo_update': {
      const parsed = z
        .object({
          id: z.string().min(1),
          todoId: z.string().min(1),
          text: z.string().optional(),
          state: z.enum(['open', 'in-progress', 'done']).optional(),
          ownerSessionId: z.string().nullable().optional()
        })
        .parse(args)
      return toolOutcome(
        services.coordination.updateTodo({
          projectKey: req.projectKey,
          workstreamId: parsed.id,
          todoId: parsed.todoId,
          text: parsed.text,
          state: parsed.state,
          ownerSessionId: parsed.ownerSessionId
        })
      )
    }
    case 'workstreams_milestone': {
      const parsed = z
        .object({
          id: z.string().min(1),
          kind: z.enum(['milestone', 'log', 'report', 'directive']).default('milestone'),
          summary: z.string().min(1)
        })
        .parse(args)
      return toolOutcome(
        services.coordination.recordActivity({
          projectKey: req.projectKey,
          workstreamId: parsed.id,
          kind: parsed.kind,
          actor,
          summary: parsed.summary
        })
      )
    }
    case 'workstreams_decision_request': {
      const parsed = z
        .object({
          id: z.string().min(1),
          question: z.string().min(1),
          operationId: z.string().min(1).optional(),
          floor: z.enum(['scope-change', 'irreversible']).optional(),
          options: z
            .array(
              z.object({ id: z.string(), label: z.string(), description: z.string().optional() })
            )
            .optional()
        })
        .parse(args)
      return toolOutcome(
        await services.decisions.requestDecision({
          operationId: parsed.operationId
            ? `dec_${sha256Hex(
                JSON.stringify([
                  parsed.id,
                  parsed.operationId,
                  parsed.question,
                  parsed.options ?? [],
                  parsed.floor ?? null
                ])
              )}`
            : `dec_${randomUUID().slice(0, 10)}`,
          projectKey: req.projectKey,
          workstreamId: parsed.id,
          question: parsed.question,
          floor: parsed.floor,
          options: parsed.options,
          requestedBy: actor
        })
      )
    }
    case 'workstreams_decision_settle': {
      const parsed = z
        .object({
          id: z.string().min(1),
          decisionId: z.string().min(1),
          optionId: z.string().nullable().optional(),
          text: z.string().nullable().optional(),
          precedentId: z.string().nullable().optional()
        })
        .parse(args)
      return toolOutcome(
        await services.decisions.settleDecision({
          projectKey: req.projectKey,
          workstreamId: parsed.id,
          decisionId: parsed.decisionId,
          optionId: parsed.optionId,
          text: parsed.text,
          actor,
          role: parsed.precedentId ? 'liaison' : 'owner',
          precedentId: parsed.precedentId
        })
      )
    }
    case 'workstreams_rule_add':
      return services.decisions.addRule({
        projectKey: req.projectKey,
        workstreamId: z.string().parse(args.id),
        text: z.string().min(1).parse(args.text),
        actor
      })
    case 'workstreams_summary_set': {
      const parsed = z
        .object({
          id: z.string().min(1),
          stand: z.string().min(1),
          next: z.string().min(1),
          risks: z.string().nullable().optional(),
          reason: z.string().min(1)
        })
        .parse(args)
      return toolOutcome(
        services.coordination.setSummary({
          projectKey: req.projectKey,
          workstreamId: parsed.id,
          stand: parsed.stand,
          next: parsed.next,
          risks: parsed.risks,
          reason: parsed.reason,
          actor
        })
      )
    }
    case 'workstreams_close_preview':
      return services.closer.preview({
        projectKey: req.projectKey,
        workstreamId: z.string().parse(args.id)
      })
    case 'workstreams_close_commit': {
      const parsed = z
        .object({
          id: z.string().min(1),
          previewId: z.string().min(1),
          removeMemberKeys: z.array(z.string()).default([])
        })
        .parse(args)
      return services.closer.commit({
        operationId: `close_${randomUUID().slice(0, 10)}`,
        projectKey: req.projectKey,
        workstreamId: parsed.id,
        previewId: parsed.previewId,
        removeMemberKeys: parsed.removeMemberKeys
      })
    }
    case 'workstreams_reopen':
      return services.lifecycle.reopen({
        projectKey: req.projectKey,
        workstreamId: z.string().parse(args.id)
      })
    default:
      return { ok: false, code: 'unknown_tool', message: `Unknown tool: ${String(req.name)}` }
  }
}
