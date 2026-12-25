import type { NeedsYouItem } from '../../shared/needs-you/needs-you-types'
import { createAvatarTerminalQuestionReader } from '../avatar/avatar-terminal-questions'
import { AvatarItemActionError } from '../avatar/avatar-item-action-errors'
import type { RpcContext } from '../runtime/rpc/core'
import { assertTerminalAgentSendable } from '../runtime/rpc/terminal-agent-send-guard'
import {
  commitMobileInputFloorClaim,
  isTerminalInputLockedForClient,
  type MobileInputFloorClaimHolder
} from '../runtime/rpc/methods/terminal/terminal-input-delivery'
import { terminalAnswerBlocker, type TerminalAnswerBlocker } from './terminal-question-on-screen'

export type AnswerContext = Pick<
  RpcContext,
  'runtime' | 'clientId' | 'clientKind' | 'pairedDeviceId' | 'signal'
>

/** Refuses an answer that can no longer reach the question it was typed for. */
export function refuse(message = 'That question changed. Open its terminal to answer it.'): never {
  throw new AvatarItemActionError('terminal-question-changed', message)
}

/** The client the terminal input lock and the phone's input floor answer to. */
export function answeringClient(context: AnswerContext): {
  id: string
  type: 'mobile' | 'desktop'
} {
  const mobile = context.clientKind === 'mobile'
  const client = {
    id: mobile
      ? (context.pairedDeviceId ?? context.clientId ?? '')
      : (context.clientId ?? 'needs-you'),
    type: mobile ? ('mobile' as const) : ('desktop' as const)
  }
  if (!client.id) {
    refuse()
  }
  return client
}

const SCREEN_REFUSAL: Record<TerminalAnswerBlocker, string> = {
  'screen-unavailable':
    'The terminal screen is unavailable. Open its terminal to answer this question.',
  'unsent-draft': 'There is unsent text in this terminal. Open it to answer.',
  'question-not-shown':
    "Quirky can't find this question on its terminal's screen. Open its terminal to answer it."
}

/** Types a reply at the prompt of an agent whose finished turn still ends on the same prose question. */
export async function answerTerminalProseReply(
  context: AnswerContext,
  item: NeedsYouItem,
  text: string
): Promise<void> {
  const { runtime, signal } = context
  const read = createAvatarTerminalQuestionReader({
    row: (paneKey) => runtime.agentTransitions.latestRow(paneKey),
    handle: (paneKey) => runtime.getTerminalHandleForPaneKey(paneKey)
  })
  const pending = read(item)
  const ptyId = pending ? runtime.resolveLiveLeafForHandle(pending.handle)?.ptyId : undefined
  if (!pending || !ptyId) {
    refuse()
  }
  const client = answeringClient(context)
  const assertNotTyping = (): void => {
    const lastInputAt = runtime.terminalRunFacts.readLastDrivingInputAt(ptyId)
    if (lastInputAt !== null && Date.now() - lastInputAt < 2000) {
      refuse('You just typed in this terminal. Wait two seconds or answer in its terminal.')
    }
  }
  const assertLive = (writePtyId?: string): void => {
    signal?.throwIfAborted()
    const current = read(item)
    if (
      current?.handle !== pending.handle ||
      current.question !== pending.question ||
      (writePtyId !== undefined && writePtyId !== ptyId) ||
      runtime.resolveLiveLeafForHandle(pending.handle)?.ptyId !== ptyId ||
      isTerminalInputLockedForClient(runtime, ptyId, client)
    ) {
      refuse()
    }
  }
  const assertAnswerableScreen = async (): Promise<void> => {
    const screen = await runtime.readTerminal(pending.handle, { screen: true })
    const blocker = terminalAnswerBlocker(screen, pending.question)
    if (blocker !== null) {
      refuse(SCREEN_REFUSAL[blocker])
    }
  }
  assertNotTyping()
  assertLive()
  const floor: MobileInputFloorClaimHolder = { current: null }
  let pasted = false
  let accepted = false
  try {
    const result = await runtime.sendTerminalAgentPrompt(pending.handle, text, {
      inputKind: 'driving',
      ...(signal ? { observationSignal: signal } : {}),
      beforeWrite: async (writePtyId) => {
        // later calls guard Enter, after this reply's own paste counts as typing and drafting
        if (!pasted) {
          assertNotTyping()
          await assertAnswerableScreen()
        }
        await assertTerminalAgentSendable({
          runtime,
          handle: pending.handle,
          assertWritable: () => assertLive(writePtyId)
        })
        // the agent-prompt path takes no floor hooks, so the phone claims the floor itself
        if (!pasted && client.type === 'mobile') {
          const claim = runtime.beginMobileInputFloor(writePtyId, client.id)
          if (!claim) {
            refuse('The terminal is busy. Open it before answering.')
          }
          floor.current = claim
        }
        pasted = true
      }
    })
    accepted = result.accepted
    if (accepted) {
      await commitMobileInputFloorClaim(floor)
    }
  } catch (error) {
    if (error instanceof AvatarItemActionError) {
      throw error
    }
    refuse('The agent has not confirmed your reply. Open the terminal before retrying.')
  } finally {
    floor.current?.rollback()
  }
  if (!accepted) {
    refuse('The agent has not confirmed your reply. Open the terminal before retrying.')
  }
}
