import type { z } from 'zod'
import type { RuntimeTerminalSend } from '../../../../../shared/runtime-terminal-send-contract'
import { assertLegacyAiVaultResumeCommandAllowed } from '../../../../ai-vault/structured-session-ownership'
import { avatarTerminalWriteLog } from '../../../../avatar/avatar-agent-presence'
import { getAvatarHold } from '../../../../avatar/avatar-hold'
import { defineMethod, type RpcContext } from '../../core'
import { isUntypedTerminalInput } from '../../../../../shared/terminal-untyped-input'
import { assertTerminalAgentSendable } from '../../terminal-agent-send-guard'
import { TerminalSend } from '../../../../../shared/rpc-contract/terminal-unary-params'
import { hasRuntimePairedProvenance } from '../../user-transport-provenance'
import {
  assertTerminalSendExactPtyBinding,
  assertTerminalSendTextWithinLimit,
  canonicalMobileViewportClient,
  commitMobileInputFloorClaim,
  getTerminalSendGuardRefusedReason,
  isTerminalInputLockedForClient,
  isTerminalSendGuardNotWritable,
  resolveMobileFloorClientId,
  validateMobileQueryReplyClientId,
  type MobileInputFloorClaimHolder
} from './terminal-input-delivery'
import { updateViewportForClient } from './terminal-viewport-update'
import {
  ensureUnsupportedTerminalPromptReceipt,
  observeReplayedTerminalPrompt
} from './terminal-prompt-receipt'

export const TERMINAL_SEND_METHODS = [
  defineMethod({
    name: 'terminal.send',
    permission: 'workspace',
    params: TerminalSend,
    handler: sendTerminalInput
  })
]

export async function sendTerminalInput(
  params: z.infer<typeof TerminalSend>,
  {
    runtime,
    clientId,
    pairedDeviceId,
    caller,
    clientKind,
    signal,
    orchestrationMutation,
    recordMutationReceipt,
    markMutationEffectPossible,
    replayedMutationReceipt
  }: RpcContext,
  agentSession?: { id: string; recordPrompt: (send: RuntimeTerminalSend) => void }
): Promise<{ send: RuntimeTerminalSend }> {
  await assertTerminalSendTextWithinLimit(params.text)
  await assertTerminalSendTextWithinLimit(params.resolvedLaunchDraft?.text)
  if (params.text) {
    await assertLegacyAiVaultResumeCommandAllowed(params.text, () =>
      runtime.ensureStructuredAgentSessionHost()
    )
  }
  if (params.resolvedLaunchDraft?.text) {
    await assertLegacyAiVaultResumeCommandAllowed(params.resolvedLaunchDraft.text, () =>
      runtime.ensureStructuredAgentSessionHost()
    )
  }
  const canonicalClient = canonicalMobileViewportClient(params.client, pairedDeviceId)
  const queryReplyClientId = validateMobileQueryReplyClientId(params, clientId, canonicalClient)
  const replayObservation = await observeReplayedTerminalPrompt(
    runtime,
    params.terminal,
    replayedMutationReceipt,
    params.waitSubmitMs,
    signal
  )
  if (replayObservation) {
    return replayObservation
  }
  // Why: a stale handle must fail with terminal_handle_stale, not evaluate driver/lock state against the wrong PTY (#7718).
  const leaf = runtime.resolveLiveLeafForHandle(params.terminal)
  const driver = leaf?.ptyId ? runtime.getDriver(leaf.ptyId) : null
  if (
    queryReplyClientId &&
    leaf?.ptyId &&
    (!runtime.isMobileTerminalQueryReplyAuthority(leaf.ptyId, queryReplyClientId) ||
      !runtime.shouldForwardTerminalQueryReply(leaf.ptyId, params.text!))
  ) {
    return {
      send: {
        handle: params.terminal,
        accepted: false,
        bytesWritten: 0
      }
    }
  }
  if (leaf?.ptyId && isTerminalInputLockedForClient(runtime, leaf.ptyId, params.client)) {
    return {
      send: {
        handle: params.terminal,
        accepted: false,
        bytesWritten: 0
      }
    }
  }
  if (
    leaf?.ptyId &&
    params.client?.type === 'desktop' &&
    params.claimViewport === true &&
    params.viewport &&
    // Why: clients attach their viewport to every send, so a focus report or query reply
    // would otherwise claim the PTY and start a resize war between two mirrors (#26469).
    !(
      typeof params.text === 'string' &&
      isUntypedTerminalInput(params.text) &&
      params.enter !== true &&
      params.interrupt !== true
    )
  ) {
    const claim = await updateViewportForClient(
      runtime,
      leaf.ptyId,
      `send:${params.client.id}`,
      params.client,
      params.viewport,
      'desktop',
      'refresh',
      true
    )
    // Why: a stream-less request can't safely create ownership, so never write at stale geometry.
    if (!claim.updated || isTerminalInputLockedForClient(runtime, leaf.ptyId, params.client)) {
      return {
        send: {
          handle: params.terminal,
          accepted: false,
          bytesWritten: 0
        }
      }
    }
  }
  const hasText = typeof params.text === 'string' && params.text.length > 0
  const hasSuffix = params.enter === true || params.interrupt === true
  if (params.requireAgentStatus === 'sendable' && hasText && hasSuffix) {
    // Why: guarded sends are two-phase; reject combined payload + submit so a guard flip can't cause partial delivery.
    return {
      send: {
        handle: params.terminal,
        accepted: false,
        bytesWritten: 0
      }
    }
  }
  // Why: recheck permission/no-agent state immediately before accepting the PTY write.
  const assertSendPreconditions =
    params.requireAgentStatus === 'sendable' || agentSession
      ? async (ptyId?: string): Promise<void> => {
          await assertTerminalAgentSendable({
            runtime,
            handle: params.terminal,
            assertWritable: () => {
              if (agentSession) {
                if (!runtime.matchesTerminalAgentSession(params.terminal, agentSession.id)) {
                  throw new Error('terminal_guard_not_writable')
                }
              } else {
                assertTerminalSendExactPtyBinding(runtime, params.terminal, ptyId)
              }
              if (ptyId && isTerminalInputLockedForClient(runtime, ptyId, params.client)) {
                throw new Error('terminal_guard_not_writable')
              }
            }
          })
        }
      : undefined
  if (params.requireAgentStatus === 'sendable') {
    try {
      await assertSendPreconditions?.(leaf?.ptyId ?? undefined)
    } catch (error) {
      if (isTerminalSendGuardNotWritable(error)) {
        return {
          send: {
            handle: params.terminal,
            accepted: false,
            bytesWritten: 0
          }
        }
      }
      const refusedReason = getTerminalSendGuardRefusedReason(error)
      if (!refusedReason) {
        throw error
      }
      return {
        send: {
          handle: params.terminal,
          accepted: false,
          bytesWritten: 0,
          refusedReason
        }
      }
    }
  }
  const mobileFloorClientId = resolveMobileFloorClientId(driver, canonicalClient)
  const mobileFloorClaim: MobileInputFloorClaimHolder = { current: null }
  const beforeWrite =
    orchestrationMutation && params.agentPrompt === true
      ? async (ptyId?: string): Promise<void> => {
          await assertSendPreconditions?.(ptyId)
          markMutationEffectPossible?.()
        }
      : assertSendPreconditions
  const useSettledAgentPrompt =
    params.agentPrompt === true &&
    hasText &&
    params.enter === true &&
    params.interrupt !== true &&
    params.client?.type === 'desktop' &&
    (agentSession !== undefined ||
      (await runtime.isTerminalRunningSettledPromptAgent(params.terminal)))
  const avatarDeviceId =
    params.avatarWrite === true &&
    params.requireAgentStatus === 'sendable' &&
    params.inputKind !== 'query-reply' &&
    (hasText || params.enter === true) &&
    params.interrupt !== true &&
    caller?.kind === 'paired-device' &&
    hasRuntimePairedProvenance(caller, clientKind)
      ? caller.deviceId
      : null
  const tracksMobileInput = params.inputKind !== 'query-reply' && leaf?.ptyId && mobileFloorClientId
  const reserveWrite =
    tracksMobileInput || avatarDeviceId !== null
      ? (ptyId: string): void => {
          if (tracksMobileInput) {
            const claim = runtime.beginMobileInputFloor(ptyId, mobileFloorClientId)
            if (!claim) {
              throw new Error('mobile_input_floor_unavailable')
            }
            mobileFloorClaim.current = claim
          }
          if (
            avatarDeviceId !== null &&
            getAvatarHold()?.liveLease()?.holderDeviceId === avatarDeviceId
          ) {
            avatarTerminalWriteLog().noteAvatarWrite(
              ptyId,
              Date.now(),
              runtime.terminalRunFacts.readLastInputAt(ptyId)
            )
          }
        }
      : undefined
  let result
  let acceptedPromptCheckpoint: { send: RuntimeTerminalSend } | undefined
  try {
    result = useSettledAgentPrompt
      ? await runtime.sendTerminalAgentPrompt(params.terminal, params.text!, {
          inputKind: 'driving',
          beforeWrite,
          observationSignal: signal,
          ...(orchestrationMutation
            ? {
                acceptQueued: true,
                observationTimeoutMs: params.waitSubmitMs ?? 0,
                requestId: orchestrationMutation.requestId,
                onInputAccepted: (send) => {
                  acceptedPromptCheckpoint = { send }
                  if (agentSession) {
                    agentSession.recordPrompt(send)
                  } else {
                    recordMutationReceipt?.(acceptedPromptCheckpoint)
                  }
                }
              }
            : {})
        })
      : await runtime.sendTerminal(
          params.terminal,
          {
            text: params.text,
            enter: params.enter === true,
            interrupt: params.interrupt === true
          },
          {
            beforeWrite,
            signal,
            // Why: a wire write carries no provenance beyond a client's own query reply.
            inputKind: params.inputKind === 'query-reply' ? 'query-reply' : 'driving',
            ...(params.requireWriteSettlement ? { requireWriteSettlement: true as const } : {}),
            ...(reserveWrite ? { reserveWrite } : {}),
            ...(params.inputKind !== 'query-reply' && mobileFloorClientId
              ? { afterWrite: () => commitMobileInputFloorClaim(mobileFloorClaim) }
              : {})
          }
        )
  } catch (error) {
    mobileFloorClaim.current?.rollback()
    if (acceptedPromptCheckpoint) {
      return acceptedPromptCheckpoint
    }
    const refusedReason = getTerminalSendGuardRefusedReason(error)
    if (refusedReason) {
      return {
        send: {
          handle: params.terminal,
          accepted: false,
          bytesWritten: 0,
          refusedReason
        }
      }
    }
    if (isTerminalSendGuardNotWritable(error)) {
      return {
        send: {
          handle: params.terminal,
          accepted: false,
          bytesWritten: 0
        }
      }
    }
    throw error
  }
  if (result.accepted !== true) {
    mobileFloorClaim.current?.rollback()
  }
  if (
    result.accepted === true &&
    params.enter === true &&
    params.client?.type === 'mobile' &&
    params.resolvedLaunchDraft
  ) {
    runtime.notifyNativeChatLaunchDraftResolved(params.terminal, params.resolvedLaunchDraft)
  }
  if (orchestrationMutation && params.agentPrompt === true && !result.prompt) {
    result = ensureUnsupportedTerminalPromptReceipt(
      runtime,
      params.terminal,
      orchestrationMutation.requestId,
      result
    )
  }
  // Why: deliberate mobile input takes the floor (drives `* → mobile{clientId}`); clientless sends fall back to the current mobile driver.
  return { send: result }
}
