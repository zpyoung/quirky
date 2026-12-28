import { randomUUID } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { applyAcceptedOwnerAnswers } from './domain/workstream-approval-sync'
import { reconcileWorkstreamCompletion } from './domain/workstream-completion'
import { LIAISON_ROUTING_POLICY } from './domain/workstream-types'
import {
  linkResource,
  readLinkCandidates,
  readLinkedResources,
  unlinkResource
} from './linked-resources'
import { workstreamAnswers } from './paired-workstreams'
import {
  controlPipeline,
  pipelineRunForCaller,
  readPipelineCatalog,
  readPipelineDetail,
  waitUntil
} from './pipeline-panel'
import { findShownWorkstream } from './providers/workstream-directory'
import type { WorkstreamServices } from './worker-tools'

const readInputSchema = z.object({
  projectKey: z.string().min(1),
  view: z
    .enum(['overview', 'detail', 'doc', 'resources', 'resource-candidates'])
    .default('overview'),
  workstreamId: z.string().optional(),
  query: z.string().optional(),
  includeArchived: z.boolean().optional(),
  docPath: z.string().optional(),
  cursor: z.string().optional()
})

const actionInputSchema = z.object({
  projectKey: z.string().min(1),
  action: z.enum([
    'workstream.create',
    'member.attach',
    'member.detach',
    'todo.add',
    'todo.update',
    'todo.reorder',
    'doc.write',
    'liaison.toggle',
    'rule.add',
    'rule.remove',
    'decision.request',
    'decision.answer',
    'decision.reopen',
    'summary.set',
    'summary.markSeen',
    'close.preview',
    'close.commit',
    'workstream.reopen',
    'workstream.restart',
    'resource.link',
    'resource.unlink',
    'pipeline.control'
  ]),
  payload: z.record(z.string(), z.unknown()).default({})
})

const PAIRED_SCOPED_ACTIONS = new Set([
  'todo.add',
  'todo.update',
  'decision.answer',
  'summary.markSeen',
  'liaison.toggle'
])

const COORDINATOR_WAIT_MS = 5000

/** Applying or switching a pipeline waits for the coordinator session to be saved. */
async function waitForCoordinatorStarted(
  services: WorkstreamServices,
  projectKey: string,
  workstreamId: string
) {
  const ready = function () {
    const ws = services.db.getWorkstream(projectKey, workstreamId)
    return ws ? Boolean(ws.orchestratorSessionId) : false
  }
  const waited = await waitUntil(ready, { timeoutMs: COORDINATOR_WAIT_MS, intervalMs: 100 })
  if (waited) {
    return true
  }
  return ready()
}

export async function handlePanelRead(
  context: Context,
  rawInput: unknown,
  services: WorkstreamServices,
  requireProject: (context: Context, projectKey: string) => Promise<void>
): Promise<unknown> {
  const input = readInputSchema.parse(rawInput)
  await requireProject(context, input.projectKey)
  const shown = await workstreamAnswers(context)
  if (input.view === 'doc' && input.workstreamId && input.docPath) {
    return shown.answer(
      await services.coordination.readDoc({
        projectKey: input.projectKey,
        workstreamId: input.workstreamId,
        relativePath: input.docPath
      })
    )
  }
  if (input.view === 'resources' || input.view === 'resource-candidates') {
    const { cursor, query, projectKey } = input
    const workstreamId = z.string().min(1).parse(input.workstreamId)
    const reader = { db: services.db, projectKey }
    return input.view === 'resources'
      ? readLinkedResources(context, reader, { workstreamId, cursor })
      : readLinkCandidates(context, reader, { workstreamId, query })
  }
  if (input.view === 'detail' && input.workstreamId) {
    const ws = services.db.getWorkstream(input.projectKey, input.workstreamId)
    const callerKind = context.invocation ? context.invocation.kind : 'desktop'
    const detail = ws ? await readPipelineDetail(context, input.projectKey, ws.id) : null
    const pipeline = detail
      ? { available: detail.available, run: pipelineRunForCaller(callerKind, detail.run) }
      : { available: false, run: null }
    return shown.answer({
      ...(ws
        ? await reconcileWorkstreamCompletion(context, services.db, ws)
        : { workstream: null, progress: null }),
      pipeline,
      canControl: callerKind === 'desktop',
      liaisonPolicy: LIAISON_ROUTING_POLICY
    })
  }
  const active = services.db.listWorkstreams(input.projectKey, { query: input.query })
  const archived = input.includeArchived
    ? services.db
        .listWorkstreams(input.projectKey, { includeArchived: true, query: input.query })
        .filter((ws) => ws.status === 'archived')
    : []
  const pipelineCatalog = await readPipelineCatalog(context, input.projectKey)
  let pipelinesAvailable = pipelineCatalog.available
  if (!pipelinesAvailable && context.availability) {
    const check = await context.availability
      .check({
        pluginKey: 'quirky.pipelines',
        projectKey: input.projectKey,
        name: 'definitions.list',
        version: 1
      })
      .catch(() => ({ available: false as const }))
    pipelinesAvailable = check.available
  }
  return {
    active: shown.records(active),
    archived: shown.records(archived),
    pipelinesAvailable,
    pipelineCatalog,
    canControl: context.invocation ? context.invocation.kind === 'desktop' : false,
    liaisonPolicy: LIAISON_ROUTING_POLICY
  }
}

export async function handlePanelAction(
  context: Context,
  rawInput: unknown,
  services: WorkstreamServices,
  requireProject: (context: Context, projectKey: string) => Promise<void>
): Promise<unknown> {
  const input = actionInputSchema.parse(rawInput)
  const caller = context.invocation
  if (
    !caller ||
    (caller.kind !== 'desktop' &&
      !(caller.kind === 'paired-device' && PAIRED_SCOPED_ACTIONS.has(input.action)))
  ) {
    throw new Error('scope_denied')
  }
  await requireProject(context, input.projectKey)
  const p = input.payload
  const shown = await workstreamAnswers(context)
  const actor = caller.kind === 'paired-device' ? 'phone' : caller.subject || 'owner'

  switch (input.action) {
    case 'workstream.create': {
      const parsed = z
        .object({
          name: z.string().min(1),
          goal: z.string().optional(),
          workerCap: z.number().int().min(1).max(32).optional(),
          liaisonEnabled: z.boolean().optional(),
          operationId: z.string().optional(),
          pipelineId: z.string().min(1).optional(),
          startStageId: z.string().min(1).optional(),
          pipelineOperationId: z.string().min(1).optional()
        })
        .parse(p)
      const operationId = parsed.operationId ?? `ui_${randomUUID().slice(0, 10)}`
      const outcome = await services.lifecycle.create({
        operationId,
        projectKey: input.projectKey,
        name: parsed.name,
        goal: parsed.goal,
        workerCap: parsed.workerCap,
        liaisonEnabled: parsed.liaisonEnabled
      })
      if (outcome.status !== 'created') {
        return outcome
      }
      if (!parsed.pipelineId) {
        return outcome
      }
      const workstreamId = outcome.workstream.id
      const ready = await waitForCoordinatorStarted(services, input.projectKey, workstreamId)
      const fresh = services.db.getWorkstream(input.projectKey, workstreamId) ?? outcome.workstream
      if (!ready) {
        return {
          ...outcome,
          workstream: fresh,
          pipeline: {
            ok: false,
            pending: 'coordinator',
            message:
              'Workstream created. Its coordinator has not started yet, so the pipeline was not applied. Open the workstream and apply the pipeline once the coordinator is ready. Do not create another workstream.'
          }
        }
      }
      let pipeline
      try {
        pipeline = await controlPipeline(context, input.projectKey, {
          scopeId: workstreamId,
          action: 'apply',
          operationId: parsed.pipelineOperationId ?? `pipeline_create:${operationId}`,
          pipelineId: parsed.pipelineId,
          startStageId: parsed.startStageId
        })
      } catch (error) {
        pipeline = {
          ok: false,
          message: `Workstream created, but the pipeline could not be applied: ${error instanceof Error ? error.message : String(error)}`
        }
      }
      return { ...outcome, workstream: fresh, pipeline }
    }
    case 'member.attach': {
      const parsed = z
        .object({
          workstreamId: z.string().min(1),
          expectedRevision: z.number().int().positive(),
          workspaceId: z.string().min(1),
          hostId: z.string().default('local'),
          label: z.string().min(1),
          isFolder: z.boolean().default(false)
        })
        .parse(p)
      return services.lifecycle.attachMember({ projectKey: input.projectKey, ...parsed })
    }
    case 'member.detach': {
      const parsed = z
        .object({
          workstreamId: z.string().min(1),
          expectedRevision: z.number().int().positive(),
          memberKey: z.string().min(1)
        })
        .parse(p)
      return services.lifecycle.detachMember({ projectKey: input.projectKey, ...parsed })
    }
    case 'todo.add':
      return shown.answer(
        services.coordination.addTodo({
          projectKey: input.projectKey,
          workstreamId: z.string().min(1).parse(p.workstreamId),
          text: z.string().min(1).parse(p.text),
          actor
        })
      )
    case 'todo.update': {
      const parsed = z
        .object({
          workstreamId: z.string().min(1),
          todoId: z.string().min(1),
          text: z.string().optional(),
          state: z.enum(['open', 'in-progress', 'done']).optional()
        })
        .parse(p)
      return shown.answer(
        services.coordination.updateTodo({ projectKey: input.projectKey, ...parsed })
      )
    }
    case 'todo.reorder': {
      const parsed = z
        .object({
          workstreamId: z.string().min(1),
          expectedRevision: z.number().int().positive(),
          orderedTodoIds: z.array(z.string())
        })
        .parse(p)
      return services.coordination.reorderTodos({ projectKey: input.projectKey, ...parsed })
    }
    case 'doc.write': {
      const parsed = z
        .object({
          workstreamId: z.string().min(1),
          relativePath: z.string().min(1),
          content: z.string(),
          expectedSha256: z.string().nullable().optional()
        })
        .parse(p)
      return services.coordination.writeDoc({
        operationId: `doc_${randomUUID().slice(0, 10)}`,
        projectKey: input.projectKey,
        ...parsed
      })
    }
    case 'liaison.toggle': {
      const parsed = z
        .object({
          workstreamId: z.string().min(1),
          enabled: z.boolean()
        })
        .parse(p)
      return shown.answer(
        await services.coordination.setLiaisonEnabled({
          operationId: `liaison_${randomUUID().slice(0, 10)}`,
          projectKey: input.projectKey,
          ...parsed
        })
      )
    }
    case 'rule.add':
      return services.decisions.addRule({
        projectKey: input.projectKey,
        workstreamId: z.string().min(1).parse(p.workstreamId),
        text: z.string().min(1).parse(p.text),
        actor
      })
    case 'rule.remove':
      return services.decisions.removeRule({
        projectKey: input.projectKey,
        workstreamId: z.string().min(1).parse(p.workstreamId),
        ruleId: z.string().min(1).parse(p.ruleId)
      })
    case 'decision.request': {
      const parsed = z
        .object({
          workstreamId: z.string().min(1),
          question: z.string().min(1),
          floor: z.enum(['scope-change', 'irreversible']).nullable().optional(),
          options: z
            .array(
              z.object({ id: z.string(), label: z.string(), description: z.string().optional() })
            )
            .optional()
        })
        .parse(p)
      return services.decisions.requestDecision({
        operationId: `dec_${randomUUID().slice(0, 10)}`,
        projectKey: input.projectKey,
        workstreamId: parsed.workstreamId,
        question: parsed.question,
        floor: parsed.floor ?? null,
        options: parsed.options,
        requestedBy: actor
      })
    }
    case 'decision.answer': {
      const parsed = z
        .object({
          workstreamId: z.string().min(1),
          decisionId: z.string().min(1),
          optionId: z.string().nullable().optional(),
          text: z.string().nullable().optional()
        })
        .parse(p)
      await applyAcceptedOwnerAnswers(context, services.db, input.projectKey)
      return shown.answer(
        await services.decisions.settleDecision({
          projectKey: input.projectKey,
          workstreamId: parsed.workstreamId,
          decisionId: parsed.decisionId,
          optionId: parsed.optionId,
          text: parsed.text,
          actor,
          role: 'owner'
        })
      )
    }
    case 'decision.reopen':
      return services.decisions.reopenDecision({
        projectKey: input.projectKey,
        workstreamId: z.string().min(1).parse(p.workstreamId),
        decisionId: z.string().min(1).parse(p.decisionId)
      })
    case 'summary.set': {
      const parsed = z
        .object({
          workstreamId: z.string().min(1),
          stand: z.string().min(1),
          next: z.string().min(1),
          risks: z.string().nullable().optional(),
          reason: z.string().default('owner_update')
        })
        .parse(p)
      return services.coordination.setSummary({
        projectKey: input.projectKey,
        ...parsed,
        actor
      })
    }
    case 'summary.markSeen':
      return shown.answer(
        services.coordination.markSummarySeen({
          projectKey: input.projectKey,
          workstreamId: z.string().min(1).parse(p.workstreamId),
          version: typeof p.version === 'number' ? p.version : undefined
        })
      )
    case 'close.preview':
      return services.closer.preview({
        projectKey: input.projectKey,
        workstreamId: z.string().min(1).parse(p.workstreamId)
      })
    case 'close.commit': {
      const parsed = z
        .object({
          workstreamId: z.string().min(1),
          previewId: z.string().min(1),
          removeMemberKeys: z.array(z.string()).default([])
        })
        .parse(p)
      return services.closer.commit({
        operationId: `close_${randomUUID().slice(0, 10)}`,
        projectKey: input.projectKey,
        ...parsed
      })
    }
    case 'workstream.restart': {
      const parsed = z
        .object({ workstreamId: z.string().min(1), expectedRevision: z.number().int().positive() })
        .parse(p)
      return services.coordination.restartOrchestrator({
        operationId: `restart:${parsed.workstreamId}:${parsed.expectedRevision}`,
        projectKey: input.projectKey,
        ...parsed
      })
    }
    case 'resource.link':
      return linkResource(context, { db: services.db, projectKey: input.projectKey }, p)
    case 'resource.unlink':
      return unlinkResource(context, { db: services.db, projectKey: input.projectKey }, p)
    case 'pipeline.control': {
      const parsed = z
        .object({
          workstreamId: z.string().min(1),
          controlAction: z.enum(['apply', 'switch', 'stop', 'advance']),
          operationId: z.string().min(1),
          pipelineId: z.string().min(1).optional(),
          startStageId: z.string().min(1).optional(),
          runId: z.string().min(1).optional(),
          expectedRevision: z.number().int().nonnegative().optional(),
          stageId: z.string().min(1).optional(),
          handoffNote: z.string().optional()
        })
        .parse(p)
      const ws = findShownWorkstream(services.db, input.projectKey, parsed.workstreamId)
      if (!ws) {
        return { ok: false, message: 'Workstream not found. Refresh and try again.' }
      }
      const needsCoordinator = parsed.controlAction === 'apply' || parsed.controlAction === 'switch'
      if (needsCoordinator) {
        const ready = await waitForCoordinatorStarted(services, input.projectKey, ws.id)
        if (!ready) {
          return {
            ok: false,
            message:
              'The coordinator has not started yet, so the pipeline was not changed. Wait for the coordinator, then try again.'
          }
        }
      }
      return controlPipeline(context, input.projectKey, {
        scopeId: ws.id,
        action: parsed.controlAction,
        operationId: parsed.operationId,
        pipelineId: parsed.pipelineId,
        startStageId: parsed.startStageId,
        runId: parsed.runId,
        expectedRevision: parsed.expectedRevision,
        stageId: parsed.stageId,
        handoffNote: parsed.handoffNote ? parsed.handoffNote.trim() || undefined : undefined
      })
    }
    case 'workstream.reopen':
      return services.lifecycle.reopen({
        projectKey: input.projectKey,
        workstreamId: z.string().min(1).parse(p.workstreamId)
      })
  }
}
