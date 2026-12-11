import { createHash } from 'node:crypto'
import type { z } from 'zod'
import {
  TerminalOpenInputSession,
  type TerminalSend,
  type TerminalSendOrderedInput
} from '../../../../../shared/rpc-contract/terminal-unary-params'
import type { RuntimeTerminalSend } from '../../../../../shared/runtime-terminal-send-contract'
import {
  terminalOrderedInputByteLength,
  TERMINAL_ORDERED_INPUT_MAX_BYTES,
  type TerminalOrderedInputDelivery,
  type TerminalInputSessionBinding
} from '../../../../../shared/terminal-ordered-input'
import { defineMethod, type RpcContext } from '../../core'
import { getTerminalInputSequenceLedger } from './terminal-input-sequence-ledger'

type SendParams = z.infer<typeof TerminalSend> & {
  inputSequence?: z.infer<typeof TerminalSendOrderedInput>['inputSequence']
}
type Reply = { send: RuntimeTerminalSend; inputSettlement?: TerminalOrderedInputDelivery }
type BeforeWrite = (ptyId: string) => void

function mobileOwner(
  params: { client?: { type?: string; id: string } },
  context: RpcContext
): string | null {
  return params.client?.type === 'mobile' &&
    context.caller?.kind === 'paired-device' &&
    (context.clientId === undefined || context.clientId === params.client.id)
    ? context.caller.deviceId
    : null
}

export const TERMINAL_INPUT_SESSION_METHOD = defineMethod({
  name: 'terminal.openInputSession',
  permission: 'workspace',
  params: TerminalOpenInputSession,
  handler: (params, context) => {
    const owner = mobileOwner(params, context)
    return {
      inputSessionId:
        owner && !context.signal?.aborted
          ? getTerminalInputSequenceLedger(context.runtime).openStrictSession(
              owner,
              context.runtime.getTerminalPromptRequestBinding(params.terminal)
            )
          : null
    }
  }
})

function refuse(handle: string): Reply {
  return { send: { handle, accepted: false, bytesWritten: 0 } }
}

export function withTerminalInputSequence(
  send: (params: SendParams, context: RpcContext, beforeWrite?: BeforeWrite) => Promise<Reply>
): (params: SendParams, context: RpcContext) => Promise<Reply> {
  return (params, context) => {
    const { runtime, signal } = context
    const { inputSequence } = params
    const owner = inputSequence
      ? mobileOwner(params, context)
      : context.caller?.kind === 'paired-device'
        ? context.caller.deviceId
        : null
    if (!owner || params.inputKind === 'query-reply') {
      return inputSequence ? Promise.resolve(refuse(params.terminal)) : send(params, context)
    }
    const ledger = getTerminalInputSequenceLedger(runtime)
    if (!inputSequence) {
      const ptyId = runtime.resolveLiveLeafForHandle(params.terminal)?.ptyId
      if (!ptyId) {
        return send(params, context)
      }
      if (ledger.hasPendingStrict(ptyId, owner)) {
        return Promise.resolve(refuse(params.terminal))
      }
      return ledger.trackLegacy(ptyId, owner, () => send(params, context))
    }
    if (signal?.aborted) {
      return Promise.resolve(refuse(params.terminal))
    }

    const { sessionId: token, seq } = inputSequence
    const current = runtime.getTerminalPromptRequestBinding(params.terminal)
    const assertBinding = (binding: TerminalInputSessionBinding): void => {
      const actual = runtime.getTerminalPromptRequestBinding(params.terminal)
      if (
        signal?.aborted ||
        actual.ptyId !== binding.ptyId ||
        actual.processIncarnation !== binding.processIncarnation ||
        actual.generation !== binding.generation
      ) {
        throw new Error('terminal_input_session_replaced')
      }
    }
    // Count the original wire fields before normalizing controls, since the queued handler retains this request.
    const bytes = terminalOrderedInputByteLength(params)
    const { text, inputSequence: _sequence, ...metadata } = params
    const fingerprint =
      bytes <= TERMINAL_ORDERED_INPUT_MAX_BYTES
        ? createHash('sha256')
            .update(JSON.stringify(metadata))
            .update('\0')
            .update(text ?? '')
            .digest('hex')
        : ''
    const guardedParams: SendParams = {
      ...params,
      enter: params.enter === true,
      interrupt: params.interrupt === true,
      requireWriteSettlement: true
    }
    let reply: Reply | undefined
    return ledger
      .admitStrict({
        owner,
        ptyId: current.ptyId,
        token,
        seq,
        bytes,
        fingerprint,
        assertBinding,
        send: async (binding) => {
          reply = await send(guardedParams, context, (ptyId) => {
            assertBinding(binding)
            if (ptyId !== binding.ptyId || !ledger.isStrictSessionCurrent(ptyId, owner, token)) {
              throw new Error('terminal_input_session_replaced')
            }
          })
          if (reply.send.writeSettlement?.outcome === 'unverifiable') {
            return 'delivery-unknown'
          }
          return reply.send.accepted ? 'applied' : 'refused'
        }
      })
      .then((admission) => {
        if (admission.kind === 'applied') {
          return {
            send: reply?.send ?? { handle: params.terminal, accepted: true, bytesWritten: 0 },
            inputSettlement: 'accepted'
          }
        }
        return {
          send: reply?.send.accepted === false ? reply.send : refuse(params.terminal).send,
          inputSettlement: admission.kind === 'delivery-unknown' ? 'unconfirmed' : 'refused'
        }
      })
  }
}
