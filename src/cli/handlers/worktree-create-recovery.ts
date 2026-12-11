import { randomUUID } from 'node:crypto'
import type { RuntimeWorktreeCreateResult } from '../../shared/runtime-types'
import { createStructuredAgentSessionOperationId } from '../../shared/structured-agent-session-mutation'
import { RuntimeClientError, type RuntimeClient } from '../runtime-client'

export async function requestWorktreeCreate(
  client: RuntimeClient,
  create: Record<string, unknown>,
  retryRequest: string | undefined
) {
  const method = retryRequest ? 'worktree.createReplay' : 'worktree.create'
  const operationId = retryRequest ?? createStructuredAgentSessionOperationId(randomUUID)
  try {
    return await client.call<RuntimeWorktreeCreateResult>(method, { ...create, operationId })
  } catch (error) {
    if (!(error instanceof RuntimeClientError)) {
      throw error
    }
    if (
      retryRequest &&
      (error.code === 'method_not_found' || error.code === 'method_not_supported')
    ) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This host cannot replay the create. Inspect the workspace list on the original host before creating anything again.'
      )
    }
    if (['runtime_timeout', 'runtime_unavailable', 'operation_unknown'].includes(error.code)) {
      throw new RuntimeClientError(
        error.code,
        `${error.message} The workspace may already exist. Repeat the original command from the same directory on the same host with --retry-request ${operationId}; this only looks up the first request.`,
        { operationId }
      )
    }
    throw error
  }
}
