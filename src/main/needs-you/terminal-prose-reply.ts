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
import { renderedText } from './terminal-rendered-text'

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

const LIST_MARKER = /^\s*(?:[-*+]|\d+[.)])\s+/
const PROMPT_LINE = /^\s*[›❯]/

function listMarkerEnd(screen: string, position: number): number {
  if (position < screen.length && '-*+'.includes(screen.charAt(position))) {
    return position + 1
  }
  let end = position
  while (
    end < position + 9 &&
    end < screen.length &&
    screen.charAt(end) >= '0' &&
    screen.charAt(end) <= '9'
  ) {
    end += 1
  }
  return end > position && end < screen.length && '.)'.includes(screen.charAt(end)) ? end + 1 : -1
}

/**
 * Whether the question is drawn as one run, in order, however the terminal wrapped it, and no
 * sent prompt follows its last drawing. The last prompt line is the open composer, so it doesn't count.
 */
function screenShowsQuestion(tail: readonly string[], question: string): boolean {
  const lineAt: number[] = []
  let screen = ''
  tail.forEach((line, index) => {
    const squeezed = line.replace(/\s+/g, '')
    screen += squeezed
    for (let offset = 0; offset < squeezed.length; offset += 1) {
      lineAt.push(index)
    }
  })
  const lines = question
    .split('\n')
    .map((line) => line.replace(LIST_MARKER, ''))
    .map((line) => [
      ...new Set(
        [renderedText(line), renderedText(line, { webLinkDestinations: true })].map((drawn) =>
          drawn.replace(/\s+/g, '')
        )
      )
    ])
    .filter(([plain]) => plain !== '')
  if (lines.length === 0) {
    return false
  }
  // positions rather than a RegExp: lines that are also list markers make a RegExp backtrack exponentially
  let positions = new Set(Array.from({ length: screen.length }, (_, index) => index))
  lines.forEach((drawn, lineIndex) => {
    const next = new Set<number>()
    for (const position of positions) {
      const markerEnd = lineIndex === 0 ? -1 : listMarkerEnd(screen, position)
      for (const start of markerEnd === -1 ? [position] : [position, markerEnd]) {
        for (const form of drawn) {
          if (screen.startsWith(form, start)) {
            next.add(start + form.length)
          }
        }
      }
    }
    positions = next
  })
  const lastEnd = positions.size === 0 ? -1 : Math.max(...positions)
  if (lastEnd === -1) {
    return false
  }
  const questionEndLine = lineAt[lastEnd - 1] ?? -1
  const promptLines = tail.flatMap((line, index) => (PROMPT_LINE.test(line) ? [index] : []))
  const composer = promptLines.at(-1)
  return !promptLines.some(
    (index) =>
      index > questionEndLine &&
      index !== composer &&
      (tail[index] ?? '').replace(PROMPT_LINE, '').trim() !== ''
  )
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
  const assertNoDraft = async (): Promise<void> => {
    const screen = await runtime.readTerminal(pending.handle, { screen: true })
    if (screen.source !== 'screen') {
      refuse('The terminal screen is unavailable. Open its terminal to answer this question.')
    }
    if (screen.draft?.trim()) {
      refuse('There is unsent text in this terminal. Open it to answer.')
    }
    // a hook can name another agent's pane, so the reply goes only where that question is drawn
    if (!screenShowsQuestion(screen.tail, pending.question)) {
      refuse(
        "Quirky can't find this question on its terminal's screen. Open its terminal to answer it."
      )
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
          await assertNoDraft()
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
