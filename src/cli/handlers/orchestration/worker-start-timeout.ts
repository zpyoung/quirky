import { z } from 'zod'
import type { OrchestrationMutationRequestShowResult } from '../../../shared/orchestration-mutation-request'
import { renderCommand } from '../../orchestration-mutation-recovery'
import {
  RuntimeClientError,
  RuntimeRpcFailureError,
  type RuntimeClient,
  type RuntimeRpcSuccess
} from '../../runtime-client'
import { resolveOrchestrationCliExecutable } from '../../runtime/orchestration-recovery-command'

const RECEIPT_READ_TIMEOUT_MS = 5_000

// Full output retains fields a newer runtime adds. Validate the fields this CLI renders.
const WorkerStartReceiptSchema = z.looseObject({
  runId: z.string().optional(),
  taskId: z.string().min(1),
  dispatchId: z.string().min(1),
  state: z.enum(['ready', 'failed', 'outcome_unknown']),
  failedStage: z.string().nullish(),
  lastError: z.string().nullish(),
  warning: z.string().nullish(),
  mode: z.looseObject({ detail: z.string() }).nullish(),
  effects: z.array(z.unknown()).nullish(),
  residualResources: z.array(z.unknown()).nullish(),
  nextCommands: z.array(z.string()).optional(),
  next: z.string().optional(),
  workstreamMembership: z
    .looseObject({
      workstreamId: z.string(),
      registered: z.boolean(),
      reason: z.string().optional()
    })
    .optional(),
  mutation: z.looseObject({ requestId: z.string().min(1) }).optional()
})

export type WorkerLaunchReceipt = z.infer<typeof WorkerStartReceiptSchema>

const AcceptedWorkerStart = z.object({ accepted: z.object({ dispatchId: z.string().min(1) }) })

export async function reconcileWorkerStartTimeout(
  client: Pick<RuntimeClient, 'call' | 'environmentSelector' | 'isRemote'>,
  error: unknown
): Promise<RuntimeRpcSuccess<WorkerLaunchReceipt> | undefined> {
  if (!(error instanceof RuntimeClientError) || error.code !== 'runtime_timeout') {
    return undefined
  }
  const data = error.data
  if (
    !data ||
    typeof data !== 'object' ||
    !('orchestrationRequestId' in data) ||
    typeof data.orchestrationRequestId !== 'string' ||
    !data.orchestrationRequestId
  ) {
    return undefined
  }
  const requestId = data.orchestrationRequestId
  // The Run home owns the start's receipt even when --on places the worker elsewhere.
  const response = await client
    .call<OrchestrationMutationRequestShowResult>(
      'orchestration.requestShow',
      { request: requestId },
      { timeoutMs: RECEIPT_READ_TIMEOUT_MS }
    )
    .catch(() => undefined)
  const record = response?.result
  if (
    !response ||
    record?.requestId !== requestId ||
    record.method !== 'orchestration.workerStart'
  ) {
    return undefined
  }
  if (record.state === 'completed') {
    const receipt = WorkerStartReceiptSchema.safeParse(record.receipt)
    return receipt.success &&
      (!receipt.data.mutation || receipt.data.mutation.requestId === requestId)
      ? { ...response, result: receipt.data }
      : undefined
  }
  if (record.state !== 'pending') {
    return undefined
  }
  const accepted = AcceptedWorkerStart.safeParse(record.receipt)
  if (!accepted.success) {
    return undefined
  }
  const { dispatchId } = accepted.data.accepted
  const queryCommand = [
    resolveOrchestrationCliExecutable(),
    'orchestration',
    'worker-show',
    '--dispatch',
    dispatchId,
    ...(client.environmentSelector ? ['--environment', client.environmentSelector] : []),
    '--json'
  ]
  const pairing = client.isRemote && !client.environmentSelector ? ' using the same pairing' : ''
  const step = `Run ${renderCommand(queryCommand)}${pairing} to check this worker's launch. Do not start another worker.`
  const message = `Quirky accepted worker ${dispatchId}, but its launch outcome is unconfirmed. ${step}`
  const recoveredData = {
    ...data,
    dispatchId,
    recovery: {
      orchestrationRequestId: requestId,
      dispatchId,
      disposition: 'in_progress',
      workerDeathInferred: false,
      queryCommand
    },
    nextSteps: [step]
  }
  if (error instanceof RuntimeRpcFailureError) {
    throw new RuntimeRpcFailureError({
      ...error.response,
      error: { ...error.response.error, message, data: recoveredData }
    })
  }
  throw new RuntimeClientError(error.code, message, recoveredData)
}
