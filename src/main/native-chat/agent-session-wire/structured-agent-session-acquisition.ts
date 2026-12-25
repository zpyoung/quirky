import { isDeepStrictEqual } from 'node:util'
import { abortSignalReason } from '../../../shared/abort-signal-reason'
import type {
  AgentSessionProcessIdentity,
  AgentSessionRecord
} from '../../../shared/agent-session-record'
import {
  AgentSessionAcquisitionRefusal,
  AgentSessionPreSpawnError,
  isAgentSessionPreSpawnError
} from './structured-agent-session-adapter'
import {
  AgentSessionAcquisitionExitUnprovenError,
  AgentSessionRelayAdoptionError
} from './structured-agent-session-acquisition-errors'
import { recordAgentSessionToolsProblem } from './structured-agent-session-limits'
import { rethrowAfterAgentSessionAcquisitionCleanup } from './structured-agent-session-provider-exit-proof'
import { journalIdentityFor } from './structured-agent-session-attach'
import type { AttachFlowInput } from './structured-agent-session-attach-flow'
import { mintStructuredAgentSessionStartupAttempt } from './structured-agent-session-startup-attempt'
import { agentSessionAccountHomesEqual } from '../../../shared/agent-session-account-home'
import {
  agentSessionLaunchedAccount,
  selectedChatAccountHome
} from '../../../shared/agent-session-launched-account'

/** The same process, whatever Quirky runtime the store stamped on its record (`runtime`): that stamp
 *  is about who holds the process, not which process it is. */
function sameOwnerProcess(
  stored: AgentSessionProcessIdentity,
  acquired: AgentSessionProcessIdentity
): boolean {
  const { runtime: _storedRuntime, ...storedProcess } = stored
  const { runtime: _acquiredRuntime, ...acquiredProcess } = acquired
  return isDeepStrictEqual(storedProcess, acquiredProcess)
}

/** A reservation with no process behind it is only a promise to spawn; the
 * adapter makes it real and the store then grants the writer. */
export async function acquireOwner(
  input: AttachFlowInput,
  record: AgentSessionRecord
): Promise<{
  record: AgentSessionRecord
  acquisitionGeneration: string
}> {
  const fence = record.lease.runtimeFence
  const spawnToken = record.lease.reservedSpawnToken
  if (!spawnToken) {
    throw new Error('agent_session_ownership_unknown')
  }
  try {
    try {
      await input.onAcquiring?.()
    } catch (error) {
      throw new AgentSessionPreSpawnError(error)
    }
    const maxBudgetUsd = await input.launchBudget?.(record)
    const permissionMode = await input.launchPermissionMode?.(record)
    const previousAccount = agentSessionLaunchedAccount(record)
    const reattaching = Boolean(record.lease.ownerProcess?.relay)
    const selected = reattaching ? previousAccount?.home : input.chatAccounts?.resolve(record)
    const source = selectedChatAccountHome(record)
    if (!reattaching && selected && source && !agentSessionAccountHomesEqual(selected, source)) {
      await input.chatAccounts?.validate(record, selected)
    }
    let antigravityAccountForResume: string | undefined
    if (
      record.provider === 'antigravity' &&
      record.providerHandleChain.length > 0 &&
      (input.pendingAntigravityAccountMove || previousAccount?.accountKey)
    ) {
      const key = await input.chatAccounts?.antigravity?.readSelected()
      if (!key && input.pendingAntigravityAccountMove) {
        throw new AgentSessionPreSpawnError(
          new Error('The selected Antigravity login is unavailable.'),
          {
            reason: 'notSignedIn'
          }
        )
      }
      if (key && (input.pendingAntigravityAccountMove || previousAccount?.accountKey !== key)) {
        antigravityAccountForResume = key
      }
    }
    // Right before the spawn: a close, Stop or quit that landed during any wait above launches nothing.
    if (input.acquireSignal?.aborted) {
      throw new AgentSessionPreSpawnError(abortSignalReason(input.acquireSignal))
    }
    const attempt = mintStructuredAgentSessionStartupAttempt({
      record,
      identity: journalIdentityFor(record, input.params),
      // Retries must recover the original reservation, not mint a second child.
      spawnToken,
      ...(permissionMode ? { permissionMode } : {}),
      ...(maxBudgetUsd === undefined ? {} : { maxBudgetUsd }),
      ...(selected ? { selectedAccountHome: selected } : {}),
      ...(antigravityAccountForResume ? { antigravityAccountForResume } : {}),
      ...(input.eventSink ? { events: input.eventSink } : {}),
      ...(input.acquireSignal ? { signal: input.acquireSignal } : {}),
      ...(input.startupOptions ? { startupOptions: input.startupOptions } : {}),
      ...(input.startupAttemptId ? { attemptId: input.startupAttemptId } : {})
    })
    const progress = input.onStartupAttempt?.(attempt)
    const acquired = await input.adapter.acquire({
      ...attempt,
      ...(input.recordPhase ? { recordPhase: input.recordPhase } : {}),
      onSpawned: async (process) => {
        progress?.spawned()
        if (record.lease.ownerProcess?.relay) {
          if (!sameOwnerProcess(record.lease.ownerProcess, process)) {
            throw new Error('agent_session_ownership_unknown')
          }
          return
        }
        record = await input.store.commitProcessIdentity({
          sessionId: record.sessionId,
          fence,
          process,
          now: input.now()
        })
      }
    })
    if (record.lease.ownerProcess === null) {
      await input.store.commitProcessIdentity({
        sessionId: record.sessionId,
        fence,
        process: acquired.process,
        now: input.now()
      })
    } else if (!sameOwnerProcess(record.lease.ownerProcess, acquired.process)) {
      throw new Error('agent_session_ownership_unknown')
    }
    // The process owns the lease now; a handle the provider answers with is returned by `open`.
    const proved = await input.store.proveOwner({
      sessionId: record.sessionId,
      fence,
      ...(acquired.link ? { link: acquired.link } : {}),
      ...(selected
        ? {
            launchedAccount: {
              provider: record.provider,
              ...(record.liveSegmentId ? { segmentId: record.liveSegmentId } : {}),
              fence,
              home: selected
            }
          }
        : {}),
      now: input.now()
    })
    return { record: proved, acquisitionGeneration: acquired.acquisitionGeneration }
  } catch (error) {
    // Closed for its tools before it was on record, so no exit handler saves why.
    if (error instanceof AgentSessionAcquisitionRefusal && error.reason === 'extraToolsOffered') {
      await recordAgentSessionToolsProblem(input.store, record.sessionId, error.message).catch(
        (failure: unknown) =>
          input.logger.warn('saving why a read-only chat was closed failed', {
            scope: 'read-only-chat',
            sessionId: record.sessionId,
            error: failure
          })
      )
    }
    if (
      record.lease.ownerProcess?.relay &&
      (isAgentSessionPreSpawnError(error) || error instanceof AgentSessionRelayAdoptionError)
    ) {
      throw new AgentSessionAcquisitionExitUnprovenError(error)
    }
    if (isAgentSessionPreSpawnError(error)) {
      throw error
    }
    return rethrowAfterAgentSessionAcquisitionCleanup(input.adapter, record.sessionId, error)
  }
}
