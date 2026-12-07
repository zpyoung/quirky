import { useMemo } from 'react'
import { AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE } from '../../../src/shared/avatar/avatar-agent-contract'
import { avatarFloorPaneKey } from '../../../src/shared/avatar/avatar-floor-pane-key'
import { liveAsksForPane, type MobileAsk } from '../ask/ask-registry-state'
import { askAnswerRun } from '../ask/mobile-ask-operations'
import { useHostAskRegistry } from '../ask/use-quirky-asks-for-worktree'
import type { RpcClient } from '../transport/rpc-client'

/** A call the avatar's floor is holding for your yes or no, read from the host's ask registry. */
export type AvatarFloorHold = {
  askId: string
  questionId: string
  header: string | null
  /** The commands or prompt the avatar wants to run, verbatim with their line breaks. */
  question: string
  /** The host built the lines above its old-client notice from the fresh request, so they are exact. */
  verified: boolean
}

export type FloorHoldAnswerOutcome =
  | { kind: 'answered' }
  | { kind: 'closed' }
  | { kind: 'failed'; message: string }

/**
 * The hold text without the notice that tells an old client to approve elsewhere. Only a verified
 * hold ends with it, so any other text comes back unchanged.
 */
export function withoutOldClientLine(question: string): string {
  const lines = question.split('\n')
  return lines[lines.length - 1] === AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE
    ? lines.slice(0, -1).join('\n').trimEnd()
    : question
}

const NO_HOLDS: readonly AvatarFloorHold[] = []

function floorHoldOf(ask: MobileAsk): AvatarFloorHold[] {
  const [question, ...rest] = ask.spec.questions
  if (!question || rest.length > 0 || question.type !== 'confirm') {
    return []
  }
  return [
    {
      askId: ask.askId,
      questionId: question.id,
      header: question.header ?? null,
      question: question.question,
      // the ask stream carries no request id, so the notice is the only mark of a verified hold
      verified: withoutOldClientLine(question.question) !== question.question
    }
  ]
}

/**
 * The live floor holds on the avatar's own chat pane, oldest first. Empty while the avatar has no
 * session, and for a host without the ask registry, so an older host shows what it did before.
 */
export function useAvatarFloorHolds(args: {
  client: RpcClient | null
  hostCapabilities: readonly string[]
  sessionId: string | null
}): readonly AvatarFloorHold[] {
  const { sessionId } = args
  const state = useHostAskRegistry(args)
  const paneKey = useMemo(
    () => (sessionId === null ? null : avatarFloorPaneKey(sessionId)),
    [sessionId]
  )
  return useMemo(
    () =>
      state === null || paneKey === null
        ? NO_HOLDS
        : liveAsksForPane(state, paneKey).flatMap(floorHoldOf),
    [state, paneKey]
  )
}

/** Your yes or no to a hold; the phone is user transport, so the host's floor guard accepts it. */
export async function answerFloorHold(
  client: RpcClient,
  hold: AvatarFloorHold,
  approve: boolean
): Promise<FloorHoldAnswerOutcome> {
  try {
    const receipt = askAnswerRun.interpret(
      await askAnswerRun.request(client, {
        askId: hold.askId,
        answers: { [hold.questionId]: { value: approve, source: 'input' } },
        skipped: []
      })
    )
    return receipt.committed ? { kind: 'answered' } : { kind: 'closed' }
  } catch (error) {
    return {
      kind: 'failed',
      message: error instanceof Error && error.message ? error.message : 'Could not reach the host.'
    }
  }
}
