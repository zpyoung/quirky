import { z } from 'zod'
import {
  createFromResourcesParamsSchema,
  resourceStartOutcomeSchema,
  type CreateFromResourcesParams,
  type ResourceStartOutcome
} from '../contracts/resource-start-v1'
import { operationsGetParamsSchema } from '../contracts/work-start-v1'
import { readCoordinatorLaunch } from '../domain/coordinator-launch'
import type { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import { sha256Hex, type WorkstreamsDb } from '../store/workstreams-db'

export type PendingResourceStarts = Map<string, Promise<ResourceStartOutcome>>

const intentSchema = z.strictObject({ digest: z.string() })
const savedCreationSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('created'),
    workstream: z.object({ id: z.string().min(1), name: z.string().min(1) })
  }),
  z.object({ status: z.literal('refused') })
])

const intentKey = (operationId: string) => `res:${operationId}`
/** Not `wc:`: `work.create` puts its caller's own ID behind that, and `operations.get` 1 reads it. */
const creationKey = (operationId: string) => `work.createFromResources:${operationId}`

/** Creates tracker-free Workstreams for quirky.project-resources, at most one per reviewed draft. */
export class ResourceStartProvider {
  constructor(
    private readonly db: WorkstreamsDb,
    private readonly lifecycle: Pick<WorkstreamLifecycle, 'create'>,
    private readonly pending: PendingResourceStarts = new Map(),
    private readonly nowMs: () => number = () => Date.now()
  ) {}

  async create(projectKey: string, rawInput: unknown): Promise<ResourceStartOutcome> {
    const params = createFromResourcesParamsSchema.parse(rawInput)
    const digest = sha256Hex(JSON.stringify(params))
    this.refuseReuse(projectKey, params.operationId, digest)
    const key = JSON.stringify([projectKey, params.operationId])
    const active = this.pending.get(key)
    if (active) {
      return active
    }
    const completion = this.createOnce(projectKey, params, digest)
    this.pending.set(key, completion)
    try {
      return await completion
    } finally {
      this.pending.delete(key)
    }
  }

  operationsGet(projectKey: string, rawInput: unknown): ResourceStartOutcome {
    const { operationId } = operationsGetParamsSchema.parse(rawInput)
    const saved = this.saved(projectKey, operationId)
    return saved.state === 'unknown' && this.pending.has(JSON.stringify([projectKey, operationId]))
      ? { state: 'pending' }
      : saved
  }

  private async createOnce(
    projectKey: string,
    params: CreateFromResourcesParams,
    digest: string
  ): Promise<ResourceStartOutcome> {
    const { operationId, coordinator } = params
    const first = this.db.transaction(() => {
      if (this.refuseReuse(projectKey, operationId, digest)) {
        return false
      }
      const now = this.nowMs()
      // creating makes a folder before it commits, so an attempt that ends without an answer must show.
      this.db.saveReceipt(
        projectKey,
        intentKey(operationId),
        'work.createFromResources',
        { digest },
        now
      )
      if (params.approval.expiresAt > now) {
        return true
      }
      this.db.saveReceipt(
        projectKey,
        creationKey(operationId),
        'workstream.create',
        { status: 'refused', code: 'approval_expired', reason: 'Start approval expired.' },
        now
      )
      return false
    })
    if (first) {
      await this.lifecycle.create({
        operationId: creationKey(operationId),
        projectKey,
        name: params.title,
        goal: params.prompt,
        orchestratorAgent: coordinator.agent,
        workerCap: params.workerLimit,
        tracker: null,
        launchOrchestrator: true,
        reviewed: { surface: 'terminal', permissionMode: coordinator.permissionMode }
      })
    }
    return this.saved(projectKey, operationId)
  }

  /** Whether this operation was seen before. Throws when it was seen with other contents. */
  private refuseReuse(projectKey: string, operationId: string, digest: string): boolean {
    const intent = this.db.getReceipt(projectKey, intentKey(operationId))
    if (intent && intentSchema.parse(intent.result).digest !== digest) {
      throw new Error('operation_reused')
    }
    return intent !== null
  }

  private saved(projectKey: string, operationId: string): ResourceStartOutcome {
    if (!this.db.getReceipt(projectKey, intentKey(operationId))) {
      return { state: 'missing' }
    }
    // committed together with the Workstream, so there is no second receipt to lose.
    const creation = this.db.getReceipt(projectKey, creationKey(operationId))
    if (!creation) {
      return { state: 'unknown' }
    }
    const saved = savedCreationSchema.parse(creation.result)
    return resourceStartOutcomeSchema.parse(
      saved.status === 'created'
        ? {
            state: 'committed',
            workstreamId: saved.workstream.id,
            name: saved.workstream.name,
            launch: readCoordinatorLaunch(this.db, projectKey, saved.workstream.id)
          }
        : { state: 'refused' }
    )
  }
}
