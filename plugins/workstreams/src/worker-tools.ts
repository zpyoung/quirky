import { randomUUID } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { attachMemberArgs, createWorkstreamArgs, setTrackerArgs } from './workstream-tool-inputs'
import type { WorkstreamClose } from './domain/workstream-close'
import type { WorkstreamCoordination } from './domain/workstream-coordination'
import { noteUndelivered } from './domain/workstream-decision-dispatch'
import type { WorkstreamDecisions } from './domain/workstream-decisions'
import type { WorkstreamLifecycle } from './domain/workstream-lifecycle'
import { reconcileWorkstreamCompletion } from './domain/workstream-completion'
import { memberProjectKey, workspaceIdentity } from './domain/member-project'
import type { WorkstreamRecord } from './domain/workstream-types'
import { workstreamAnswers } from './paired-workstreams'
import { WORKSTREAM_TOOL_CATALOG } from './workstream-tool-catalog'
import { sha256Hex, type WorkstreamsDb } from './store/workstreams-db'

export type WorkstreamServices = {
  db: WorkstreamsDb
  lifecycle: WorkstreamLifecycle
  coordination: WorkstreamCoordination
  decisions: WorkstreamDecisions
  closer: WorkstreamClose
}

const NOT_FOUND = { ok: false, code: 'not_found', message: 'Workstream not found.' }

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
    return WORKSTREAM_TOOL_CATALOG
  }
  const args = req.input ?? {}
  const actor = context.invocation?.subject ?? 'unknown'
  const shown = await workstreamAnswers(context)
  const toolOutcome = (
    result: { ok: true; workstream: WorkstreamRecord } | { ok: false; code: string; reason: string }
  ) =>
    result.ok
      ? { ok: true, value: shown.answer(result) }
      : { ok: false, code: result.code, message: result.reason }
  switch (req.name) {
    case 'workstreams_list': {
      const workstreams = services.db.listWorkstreams(req.projectKey, {
        includeArchived: Boolean(args.archived),
        query: typeof args.query === 'string' ? args.query : undefined
      })
      const value: unknown[] = []
      for (const ws of workstreams) {
        const { workstream, progress } = await reconcileWorkstreamCompletion(
          context,
          services.db,
          ws
        )
        if (args.archived || workstream.status !== 'archived') {
          value.push(shown.merged(workstream, progress))
        }
      }
      return { ok: true, value }
    }
    case 'workstreams_show': {
      const ws = services.db.getWorkstream(req.projectKey, z.string().parse(args.id))
      if (!ws) {
        return NOT_FOUND
      }
      const { workstream, progress } = await reconcileWorkstreamCompletion(context, services.db, ws)
      return { ok: true, value: shown.merged(workstream, progress) }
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
        ? { ok: true, value: shown.merged(outcome.workstream) }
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
          role:
            context.invocation?.kind === 'desktop' || context.invocation?.kind === 'paired-device'
              ? 'owner'
              : 'liaison',
          precedentId: parsed.precedentId
        })
      )
    }
    case 'workstreams_rule_add':
      return toolOutcome(
        services.decisions.addRule({
          projectKey: req.projectKey,
          workstreamId: z.string().parse(args.id),
          text: z.string().min(1).parse(args.text),
          actor
        })
      )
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
    case 'workstreams_close_preview': {
      const workstreamId = z.string().parse(args.id)
      const before = services.db.getWorkstream(req.projectKey, workstreamId)
      if (!before) {
        return NOT_FOUND
      }
      const result = await services.closer.preview({ projectKey: req.projectKey, workstreamId })
      return result.ok
        ? { ok: true, value: shown.closing(before, result.preview) }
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
      const before = services.db.getWorkstream(req.projectKey, parsed.id)
      if (!before) {
        return NOT_FOUND
      }
      const result = await services.closer.commit({
        operationId: `close_${randomUUID().slice(0, 10)}`,
        projectKey: req.projectKey,
        workstreamId: parsed.id,
        previewId: parsed.previewId,
        removeMemberKeys: shown.memberKeys(before, parsed.removeMemberKeys)
      })
      return result.status === 'refused'
        ? { ok: false, code: result.code, message: result.reason }
        : { ok: true, value: shown.closing(before, result) }
    }
    case 'workstreams_reopen':
      return toolOutcome(
        await services.lifecycle.reopen({
          projectKey: req.projectKey,
          workstreamId: z.string().parse(args.id)
        })
      )
    default:
      return { ok: false, code: 'unknown_tool', message: `Unknown tool: ${String(req.name)}` }
  }
}
