import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import {
  operationsGetParamsSchema,
  stepStatusSchema,
  workCreateParamsSchema,
  workOperationOutcomeSchema,
  workflowsCatalogParamsSchema,
  workflowsCatalogResultSchema,
  workflowsFindParamsSchema,
  workflowsFindResultSchema,
  workflowsLaunchParamsSchema,
  workflowsLaunchResultSchema,
  workflowsResumeParamsSchema,
  workflowsStatusParamsSchema,
  type StepStatus,
  type WorkCreateParams,
  type WorkOperationOutcome,
  type WorkflowsCatalogResult,
  type WorkflowsFindResult,
  type WorkflowsLaunchResult
} from '../contracts/work-start-v1'
import { workCreateWithPromptSchema } from '../contracts/work-start-v2'
import type { WorkstreamCoordination } from '../domain/workstream-coordination'
import type { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import type { WorkstreamsDb } from '../store/workstreams-db'

export type PendingWorkStarts = Map<string, Promise<WorkOperationOutcome>>

const savedCreationSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('created'), workstream: z.object({ id: z.string().min(1) }) }),
  z.object({ status: z.literal('refused') })
])

/** Implements all 7 versioned work-start and workflow handlers consumed by quirky.issues (#1057). */
export class WorkstreamsWorkStartProvider {
  constructor(
    private readonly db: WorkstreamsDb,
    private readonly lifecycle: WorkstreamLifecycle,
    private readonly coordination: WorkstreamCoordination,
    private readonly nowMs: () => number = () => Date.now(),
    private readonly pending: PendingWorkStarts = new Map()
  ) {}

  async workCreate(
    projectKey: string,
    rawInput: unknown,
    version: 1 | 2 = 1
  ): Promise<WorkOperationOutcome> {
    const params =
      version === 2
        ? workCreateWithPromptSchema.parse(rawInput)
        : workCreateParamsSchema.parse(rawInput)
    const key = JSON.stringify([projectKey, params.operationId])
    const prior = this.pending.get(key)
    if (prior) {
      return prior
    }
    const completion = this.createWork(projectKey, params)
    this.pending.set(key, completion)
    try {
      return await completion
    } finally {
      this.pending.delete(key)
    }
  }

  private async createWork(
    projectKey: string,
    params: WorkCreateParams & { prompt?: string }
  ): Promise<WorkOperationOutcome> {
    const prior = this.savedOutcome(projectKey, params.operationId)
    if (prior) {
      return prior
    }
    if (params.approval && params.approval.expiresAt <= this.nowMs()) {
      return this.db.transaction(() => {
        const saved = this.savedOutcome(projectKey, params.operationId)
        if (saved) {
          return saved
        }
        const refused: WorkOperationOutcome = { status: 'refused', operationId: params.operationId }
        // a replaced worker must not commit creation after this refusal releases the issue
        this.db.saveReceipt(
          projectKey,
          `wc:${params.operationId}`,
          'workstream.create',
          { status: 'refused', code: 'approval_expired', reason: 'Start approval expired.' },
          this.nowMs()
        )
        this.db.saveReceipt(
          projectKey,
          `work.create:${params.operationId}`,
          'work.create',
          refused,
          this.nowMs()
        )
        return refused
      })
    }
    const created = await this.lifecycle.create({
      operationId: `wc:${params.operationId}`,
      projectKey,
      name: `${params.tracker.id}: ${params.brief.slice(0, 64)}`,
      goal: params.prompt ?? params.brief,
      tracker: params.tracker,
      launchOrchestrator: true
    })
    const outcome: WorkOperationOutcome =
      this.savedOutcome(projectKey, params.operationId) ??
      (created.status === 'created'
        ? {
            status: 'committed',
            operationId: params.operationId,
            reference: `workstream:${created.workstream.id}`
          }
        : {
            status: 'refused',
            operationId: params.operationId
          })
    this.db.saveReceipt(
      projectKey,
      `work.create:${params.operationId}`,
      'work.create',
      outcome,
      this.nowMs()
    )
    return workOperationOutcomeSchema.parse(outcome)
  }

  operationsGet(projectKey: string, rawInput: unknown): WorkOperationOutcome {
    const params = operationsGetParamsSchema.parse(rawInput)
    if (this.pending.has(JSON.stringify([projectKey, params.operationId]))) {
      return { status: 'pending', operationId: params.operationId }
    }
    return (
      this.savedOutcome(projectKey, params.operationId) ?? {
        status: 'missing',
        operationId: params.operationId
      }
    )
  }

  private savedOutcome(projectKey: string, operationId: string): WorkOperationOutcome | null {
    const prior = this.db.getReceipt(projectKey, `work.create:${operationId}`)
    if (prior) {
      return workOperationOutcomeSchema.parse(prior.result)
    }
    // creation and its lifecycle receipt commit together, before the provider receipt
    const creation = this.db.getReceipt(projectKey, `wc:${operationId}`)
    if (!creation) {
      return null
    }
    const saved = savedCreationSchema.parse(creation.result)
    return workOperationOutcomeSchema.parse(
      saved.status === 'created'
        ? { status: 'committed', operationId, reference: `workstream:${saved.workstream.id}` }
        : { status: 'refused', operationId }
    )
  }

  async workflowsCatalog(
    projectKey: string,
    rawInput: unknown,
    projects?: Context['projects']
  ): Promise<WorkflowsCatalogResult> {
    workflowsCatalogParamsSchema.parse(rawInput)
    const list = this.db.listWorkstreams(projectKey, { includeArchived: true })
    const catalog = projects ? await projects.catalog().catch(() => null) : null
    const repos = (catalog?.repos ?? []).map((repo) => ({
      id: repo.id,
      label: repo.id,
      baseRef: null
    }))
    return workflowsCatalogResultSchema.parse({
      workstreams: list.map((ws) => ({
        id: ws.id,
        name: ws.name,
        archived: ws.status === 'archived'
      })),
      repos,
      agent: 'claude',
      model: null,
      branchPrefix: 'ws'
    })
  }

  workflowsFind(projectKey: string, rawInput: unknown): WorkflowsFindResult {
    const params = workflowsFindParamsSchema.parse(rawInput)
    const origin = this.db.getWorkflowOrigin(projectKey, params.stepKey)
    if (!origin) {
      return workflowsFindResultSchema.parse({ state: 'none' })
    }
    const status = this.computeStatus(projectKey, origin.resource)
    const state =
      status.state === 'done' || status.state === 'failed' || status.state === 'gone'
        ? 'ended'
        : origin.state
    return workflowsFindResultSchema.parse({
      state,
      attempt: origin.attempt,
      resource: origin.resource,
      ...(state === 'ended' ? { status } : {})
    })
  }

  async workflowsLaunch(projectKey: string, rawInput: unknown): Promise<WorkflowsLaunchResult> {
    const params = workflowsLaunchParamsSchema.parse(rawInput)
    const prior = this.db.getReceipt(projectKey, `workflows.launch:${params.operationId}`)
    if (prior) {
      return workflowsLaunchResultSchema.parse(prior.result)
    }

    const now = this.nowMs()
    let outcome: WorkflowsLaunchResult
    if (params.definition) {
      outcome = {
        status: 'refused',
        code: 'pipeline_unsupported',
        reason: "A new workstream can't run a pipeline."
      }
    } else if (params.plan.action === 'feed_workstream') {
      const targetId = params.plan.workstreamId
      if (!targetId) {
        outcome = {
          status: 'refused',
          code: 'missing_workstream',
          reason: 'feed_workstream requires workstreamId.'
        }
      } else {
        const added = this.coordination.addTodo({
          projectKey,
          workstreamId: targetId,
          text: `[${params.tracker.id}] ${params.intent.title}`,
          actor: 'quirky.issues'
        })
        if (!added.ok) {
          outcome = { status: 'refused', code: added.code, reason: added.reason }
        } else {
          const resource = {
            kind: 'todo' as const,
            workstreamId: targetId,
            todoId: added.todo.id,
            label: added.todo.text
          }
          this.db.saveWorkflowOrigin({
            projectKey,
            stepKey: params.origin.stepKey,
            attempt: params.origin.attempt,
            state: 'live',
            resource,
            updatedAt: now
          })
          outcome = { status: 'started', resource }
        }
      }
    } else {
      const created = await this.lifecycle.create({
        operationId: `wfl:${params.operationId}`,
        projectKey,
        name: params.intent.title,
        goal: params.brief,
        orchestratorAgent: params.plan.orchestratorAgent ?? undefined,
        orchestratorModel: params.plan.orchestratorModel,
        tracker: params.tracker,
        initialRepos: params.plan.repoId
          ? [{ repoId: params.plan.repoId, baseRef: params.plan.baseRef ?? undefined }]
          : [],
        launchOrchestrator: true
      })
      if (created.status !== 'created') {
        outcome = { status: 'refused', code: created.code, reason: created.reason }
      } else {
        const resource = {
          kind: 'workstream' as const,
          workstreamId: created.workstream.id,
          label: created.workstream.name
        }
        this.db.saveWorkflowOrigin({
          projectKey,
          stepKey: params.origin.stepKey,
          attempt: params.origin.attempt,
          state: created.workstream.status === 'active' ? 'live' : 'incomplete',
          resource,
          updatedAt: now
        })
        outcome = { status: 'started', resource }
      }
    }

    this.db.saveReceipt(
      projectKey,
      `workflows.launch:${params.operationId}`,
      'workflows.launch',
      outcome,
      now
    )
    return workflowsLaunchResultSchema.parse(outcome)
  }

  async workflowsResume(projectKey: string, rawInput: unknown): Promise<WorkflowsLaunchResult> {
    const params = workflowsResumeParamsSchema.parse(rawInput)
    const ws = this.db.getWorkstream(projectKey, params.resource.workstreamId)
    if (!ws) {
      return workflowsLaunchResultSchema.parse({
        status: 'refused',
        code: 'not_found',
        reason: `Workstream ${params.resource.workstreamId} no longer exists.`
      })
    }
    if (ws.status === 'stopped') {
      const restarted = await this.coordination.restartOrchestrator({
        operationId: `wfr:${params.operationId}`,
        projectKey,
        workstreamId: ws.id
      })
      if (!restarted.ok) {
        return workflowsLaunchResultSchema.parse({
          status: 'refused',
          code: restarted.code,
          reason: restarted.reason
        })
      }
    }
    this.db.saveWorkflowOrigin({
      projectKey,
      stepKey: params.origin.stepKey,
      attempt: params.origin.attempt,
      state: 'live',
      resource: params.resource,
      updatedAt: this.nowMs()
    })
    return workflowsLaunchResultSchema.parse({ status: 'started', resource: params.resource })
  }

  workflowsStatus(projectKey: string, rawInput: unknown): StepStatus {
    const params = workflowsStatusParamsSchema.parse(rawInput)
    return stepStatusSchema.parse(this.computeStatus(projectKey, params.resource))
  }

  private computeStatus(
    projectKey: string,
    resource:
      | { kind: 'workstream'; workstreamId: string; label: string }
      | { kind: 'todo'; workstreamId: string; todoId: string; label: string }
  ): StepStatus {
    const ws = this.db.getWorkstream(projectKey, resource.workstreamId)
    if (!ws) {
      return { state: 'gone' }
    }
    if (resource.kind === 'todo') {
      const todo = ws.todos.find((t) => t.id === resource.todoId)
      if (!todo) {
        return { state: 'gone' }
      }
      if (todo.state === 'done') {
        return { state: 'done', prUrl: null }
      }
      const waiting = ws.decisions.find((d) => d.state === 'waiting-on-you')
      return { state: 'running', attention: waiting ? waiting.question : null }
    }
    if (ws.status === 'archived') {
      return { state: 'done', prUrl: null }
    }
    if (ws.status === 'stopped') {
      return { state: 'failed', reason: ws.stopReason ?? 'Workstream stopped.' }
    }
    const waiting = ws.decisions.find((d) => d.state === 'waiting-on-you')
    return { state: 'running', attention: waiting ? waiting.question : null }
  }
}
