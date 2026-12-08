import { startSpan } from '../observability/tracer'
import {
  armAiVaultServiceCancellationTimeout,
  rejectAiVaultServiceCall,
  type AiVaultServicePendingCall
} from './session-scanner-service-client-state'
import type {
  AiVaultServiceOperation,
  AiVaultServiceParentMessage
} from './session-scanner-service-protocol'
import type { AiVaultScanWork } from '../../shared/ai-vault-scan-progress'

export const AI_VAULT_SERVICE_INTERACTIVE_TIMEOUT_MS = 15_000

/** Follows one scan request's reports of its work. */
export type AiVaultServiceScanListener = {
  work: (work: AiVaultScanWork) => void
}

type AiVaultServiceChannel = { send(message: AiVaultServiceParentMessage): unknown }

// The child's readers for these never see its abort signal, so waiting for a cancel acknowledgement
// would only hold the lane longer before the same retirement.
const OPERATIONS_IGNORING_CANCEL: ReadonlySet<AiVaultServiceOperation> = new Set([
  'subagents',
  'firstPrompt'
])

/**
 * An overdue request fails alone: a respawned child starts with cold caches and would time out the
 * same way. The child is retired only when it does not acknowledge the cancel in time, or at once
 * when the operation cannot be cancelled.
 */
function armAiVaultServiceRequestDeadline(
  call: AiVaultServicePendingCall,
  child: AiVaultServiceChannel,
  onUnresponsive: (error: Error) => void
): void {
  // A scan has no deadline; however long a large history takes, it ends by finishing, by Refresh
  // preempting it, by every waiter leaving, or by the child exiting.
  if (call.request.operation === 'scan') {
    return
  }
  const timeoutMs = AI_VAULT_SERVICE_INTERACTIVE_TIMEOUT_MS
  if (call.timer) {
    clearTimeout(call.timer)
  }
  call.timer = setTimeout(() => {
    // Remote clients humanize this text, so a new wording would reach older ones as "stopped unexpectedly".
    const error = new Error(`AI Vault service timed out after ${timeoutMs}ms.`)
    startSpan('aiVault.service.requestTimeout', {
      attributes: { operation: call.request.operation }
    }).fail(error)
    if (OPERATIONS_IGNORING_CANCEL.has(call.request.operation)) {
      onUnresponsive(error)
      return
    }
    rejectAiVaultServiceCall(call, error)
    // Same contract as a caller's abort: the lane stays held until the child acknowledges.
    call.cancelled = true
    child.send({ type: 'cancel', id: call.request.id })
    armAiVaultServiceCancellationTimeout(call, () => onUnresponsive(error))
  }, timeoutMs)
  call.timer.unref?.()
}

/** Starts an interactive call's deadline only once the child is ready to receive it. */
export function sendAiVaultServiceCall(
  // Only the send this needs, so the module stays off the direct child_process import list.
  child: AiVaultServiceChannel,
  call: AiVaultServicePendingCall,
  isActive: () => boolean,
  onUnresponsive: (error: Error) => void
): void {
  if (call.cancelled || !isActive()) {
    return
  }
  armAiVaultServiceRequestDeadline(call, child, onUnresponsive)
  call.sent = true
  child.send(call.request)
}

/** Passes a running scan's reported work to its listener; a cancelled or unsent call has none. */
export function noteAiVaultServiceScanProgress(
  call: AiVaultServicePendingCall,
  work: AiVaultScanWork
): void {
  if (call.cancelled || !call.sent || call.request.operation !== 'scan') {
    return
  }
  call.scanListener?.work(work)
}
