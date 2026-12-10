import type { CommandHandler } from '../../dispatch'
import { getRequiredStringFlag } from '../../flags'
import { printResult } from '../../format'
import { RuntimeClientError } from '../../runtime-client'
import { ORCHESTRATION_WORKER_APPROVALS_RUNTIME_CAPABILITY } from '../../../shared/orchestration-runtime-capabilities'
import type { RuntimeStatus } from '../../../shared/runtime-types'
import { callOrchestrationMutation } from './mutation-request'
import { resolveOrchestrationTerminalHandle } from './terminal-identity'

export const ORCHESTRATION_APPROVAL_HANDLER: Record<string, CommandHandler> = {
  'orchestration approval-answer': async ({ flags, client, cwd, json }) => {
    const dispatch = getRequiredStringFlag(flags, 'dispatch')
    const prompt = getRequiredStringFlag(flags, 'prompt')
    const decision = getRequiredStringFlag(flags, 'decision')
    const reason = getRequiredStringFlag(flags, 'reason').trim()
    if (decision !== 'allow' && decision !== 'deny') {
      throw new RuntimeClientError('invalid_argument', '--decision must be allow or deny.')
    }
    if (!reason) {
      throw new RuntimeClientError('invalid_argument', '--reason must explain the user’s decision.')
    }
    const { result: status } = await client.call<RuntimeStatus>('status.get')
    if (!status.capabilities?.includes(ORCHESTRATION_WORKER_APPROVALS_RUNTIME_CAPABILITY)) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'The connected Quirky runtime does not support worker approvals.'
      )
    }
    const response = await callOrchestrationMutation(
      client,
      flags,
      'orchestration.approvalAnswer',
      {
        from: await resolveOrchestrationTerminalHandle(flags, cwd, client, 'from'),
        dispatch,
        prompt,
        decision,
        reason
      },
      // Leave time for the permission category's own confirmation flow to settle.
      { publicContract: true, confirm: flags.has('yes'), timeoutMs: 130_000 }
    )
    printResult(
      response,
      json,
      () => `Delivered ${decision} for prompt ${prompt} on ${dispatch}. Execution is not confirmed.`
    )
  }
}
