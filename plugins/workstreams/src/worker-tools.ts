import { randomUUID } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import {
  attachMemberArgs,
  createWorkstreamArgs,
  passDecisionArgs,
  requestDecisionArgs,
  setSummaryArgs,
  settleDecisionArgs,
  setTrackerArgs
} from './workstream-tool-inputs'
import { applyAcceptedOwnerAnswers } from './domain/workstream-approval-sync'
import type { WorkstreamClose } from './domain/workstream-close'
import type { WorkstreamCoordination } from './domain/workstream-coordination'
import { noteUndelivered } from './domain/workstream-decision-dispatch'
import type { WorkstreamDecisions } from './domain/workstream-decisions'
import type { WorkstreamLifecycle } from './domain/workstream-lifecycle'
import { reconcileWorkstreamCompletion } from './domain/workstream-completion'
import type { WorkstreamProgress } from './domain/workstream-progress'
import { memberProjectKey, workspaceIdentity } from './domain/member-project'
import type { WorkstreamRecord } from './domain/workstream-types'
import { sha256Hex, type WorkstreamsDb } from './store/workstreams-db'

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
      'Create a workstream with home docs and optional members. initialRepos creates a worktree in each repo on this host; pass existing worktrees or folders, including remote ones, in attachedWorkspaces. A repo whose worktree cannot be created is left out: compare members with your request and read the reason in the returned activity. For work on an existing issue, pass tracker from the issue result (namespace, projectKey, uid, id, revision); a name or goal mentioning the issue does not link it. Set launchOrchestrator to start its coordinator; reuse operationId when retrying. Returns before startup finishes: orchestratorSessionId is null while starting. Read workstreams_show for the session ID or stopReason if stopped.',
    inputSchema: z.toJSONSchema(createWorkstreamArgs, { io: 'input' })
  },
  {
    name: 'workstreams_restart',
    description:
      'Restart a stopped workstream, or an active workstream whose coordinator has ended or is missing, including after Reopen, with its saved goal. Also starts the first coordinator of a workstream created with launchOrchestrator false. Read workstreams_show first and pass its revision as expectedRevision. Stops and verifies the previous coordinator before launching one replacement. Refuses while a coordinator is running or starting, when the old agent cannot be checked, or after three attempts. Do not create another workstream just because startup failed.',
    inputSchema: {
      type: 'object',
      required: ['id', 'expectedRevision'],
      properties: { id: { type: 'string' }, expectedRevision: { type: 'integer', minimum: 1 } }
    }
  },
  {
    name: 'workstreams_member_attach',
    description:
      'Attach an existing CLI-created worktree or folder and its already-started worker sessions to a workstream. Read workstreams_show for expectedRevision. Include repoId and branch for PR/MR progress. Open agents in that workspace are discovered from the project session directory; optionally include workers with sessionId and agent to retain agents that have already ended or are remote. Repeat after starting agents later on the same workspace; existing members and sessions are not duplicated. If startedAt is unknown it defaults to registration time. This records associations; it does not launch or take ownership of the workspace or agents.',
    inputSchema: z.toJSONSchema(attachMemberArgs, { io: 'input' })
  },
  {
    name: 'workstreams_tracker_set',
    description:
      'Link an existing workstream to a verified issue, including work started by the avatar. Read the issue first and copy its tracker identity; never infer a uid from its title. Read workstreams_show for expectedRevision. This updates the workstream reference only; it does not change the issue state or start work.',
    inputSchema: z.toJSONSchema(setTrackerArgs, { io: 'input' })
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
    name: 'workstreams_decision_pass',
    description: 'Pass a decision waiting on the liaison to the owner.',
    inputSchema: {
      type: 'object',
      required: ['id', 'decisionId'],
      properties: { id: { type: 'string' }, decisionId: { type: 'string' } }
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
          'Create and inspect workstreams, start their coordinator with launchOrchestrator, and maintain todos, activity and summaries. When work is for a filed issue, read that issue and pass its tracker identity to workstreams_create. If a known issue already has a workstream with tracker null, verify the issue identity and repair it with workstreams_tracker_set before reporting progress. Do not file another issue or infer a link from a title alone. After creating worktrees or starting agents with the CLI, call workstreams_member_attach with the workstream id, current expectedRevision, workspace identity, repoId, branch and worker session identities. Do this for every worker, including reviewers started later. CLI launches alone do not register workstream progress. List and show return progress checked from live workspaces, PRs/MRs and sessions; join it to members by memberKey and sessions by sessionId. Use progress for current agent state and waitingReason; a saved summary or orchestratorSessionId does not prove work is running. Completed tracked work is automatically archived without deleting workspaces or stopping agents. Keep tasks updated and attach every work workspace so completion can be verified. Unavailable progress is unknown, not finished. Creation returns before the coordinator finishes starting, so orchestratorSessionId is null during startup. Use workstreams_show with the created workstream id to read orchestratorSessionId before messaging the coordinator. If the workstream is stopped, read stopReason and offer workstreams_restart with its current revision. Use workstreams_close_preview then workstreams_close_commit to close it instead; leave removeMemberKeys empty to preserve all workspaces.'
      },
      tools: WORKSTREAM_TOOL_CATALOG
    }
  }
  const args = req.input ?? {}
  const actor = context.invocation?.subject ?? 'unknown'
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
      if (input.tracker) {
        await requireProject(context, input.tracker.projectKey)
      }
      const outcome = await services.lifecycle.create({
        ...input,
        operationId: operationId ?? `tool_${randomUUID().slice(0, 10)}`,
        projectKey: req.projectKey
      })
      return outcome.status === 'created'
        ? { ok: true, value: outcome.workstream }
        : { ok: false, code: outcome.code, message: outcome.reason }
    }
    case 'workstreams_restart': {
      const parsed = z
        .object({ id: z.string().min(1), expectedRevision: z.number().int().positive() })
        .parse(args)
      return toolOutcome(
        await services.coordination.restartOrchestrator({
          operationId: `restart:${parsed.id}:${parsed.expectedRevision}`,
          projectKey: req.projectKey,
          workstreamId: parsed.id,
          expectedRevision: parsed.expectedRevision
        })
      )
    }
    case 'workstreams_tracker_set': {
      const { id, ...input } = setTrackerArgs.parse(args)
      await requireProject(context, input.tracker.projectKey)
      return toolOutcome(
        services.coordination.setTracker({
          ...input,
          projectKey: req.projectKey,
          workstreamId: id,
          actor
        })
      )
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
      const parsed = requestDecisionArgs.parse(args)
      return toolOutcome(
        noteUndelivered(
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
      )
    }
    case 'workstreams_decision_settle': {
      if (!context.invocation) {
        return { ok: false, code: 'scope_denied', message: 'Caller identity is required.' }
      }
      const parsed = settleDecisionArgs.parse(args)
      await applyAcceptedOwnerAnswers(context, services.db, req.projectKey)
      return toolOutcome(
        await services.decisions.settleDecision({
          projectKey: req.projectKey,
          workstreamId: parsed.id,
          decisionId: parsed.decisionId,
          optionId: parsed.optionId,
          text: parsed.text,
          actor,
          role:
            context.invocation?.kind === 'desktop' || context.invocation?.kind === 'paired-device'
              ? 'owner'
              : 'liaison',
          precedentId: parsed.precedentId
        })
      )
    }
    case 'workstreams_decision_pass': {
      const { id, decisionId } = passDecisionArgs.parse(args)
      const passed = await services.decisions.passToOwner({
        operationId: `pass_${sha256Hex(JSON.stringify([id, decisionId]))}`,
        projectKey: req.projectKey,
        workstreamId: id,
        decisionId,
        role: 'liaison'
      })
      return toolOutcome(noteUndelivered(passed))
    }
    case 'workstreams_rule_add':
      return services.decisions.addRule({
        projectKey: req.projectKey,
        workstreamId: z.string().parse(args.id),
        text: z.string().min(1).parse(args.text),
        actor
      })
    case 'workstreams_summary_set': {
      const parsed = setSummaryArgs.parse(args)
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
    case 'workstreams_close_preview': {
      const result = await services.closer.preview({
        projectKey: req.projectKey,
        workstreamId: z.string().parse(args.id)
      })
      return result.ok
        ? { ok: true, value: result.preview }
        : { ok: false, code: result.code, message: result.reason }
    }
    case 'workstreams_close_commit': {
      const parsed = z
        .object({
          id: z.string().min(1),
          previewId: z.string().min(1),
          removeMemberKeys: z.array(z.string()).default([])
        })
        .parse(args)
      const result = await services.closer.commit({
        operationId: `close_${randomUUID().slice(0, 10)}`,
        projectKey: req.projectKey,
        workstreamId: parsed.id,
        previewId: parsed.previewId,
        removeMemberKeys: parsed.removeMemberKeys
      })
      return result.status === 'refused'
        ? { ok: false, code: result.code, message: result.reason }
        : { ok: true, value: result }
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
