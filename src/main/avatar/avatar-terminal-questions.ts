import { createHash } from 'node:crypto'
import { z } from 'zod'
import { terminalProseQuestion } from '../../shared/agent-prose-question'
import type { AgentStatusIpcPayload } from '../../shared/agent-status-ipc-payload'
import { parseHoldKey } from '../../shared/avatar/avatar-hold-keys'
import { AVATAR_ORIGINAL_TEXT_MAX, type InboxItem } from '../../shared/avatar/avatar-types'
import { AvatarAgentMessenger, type AvatarAgentPort } from './avatar-agent-message'
import { AvatarGateError } from './avatar-gate-contract'
import type { AvatarItemAnswer } from './avatar-item-actions'
import { offerToAvatar } from './avatar-offer'
import { permissionWaitOfRow, permissionWaitStamp } from '../needs-you/sources/permission'
import {
  terminalAnswerBlocker,
  type TerminalAnswerBlocker
} from '../needs-you/terminal-question-on-screen'
import { isLocalAvatarHost, type AvatarRpcPort } from './avatar-rpc-port'

export type AvatarTerminalQuestionPort = {
  read(item: InboxItem): { handle: string; question: string } | null
  answer(
    item: InboxItem,
    answer: AvatarItemAnswer,
    expectedQuestionDigest?: string
  ): Promise<string[]>
}

function questionDigest(item: InboxItem, handle: string): string {
  return createHash('sha256')
    .update(JSON.stringify({ holdKey: item.holdKey, handle, context: item.context }))
    .digest('hex')
}

/** Reads only a live prose question from the same waiting episode recorded in Needs you. */
export function createAvatarTerminalQuestionReader(deps: {
  row(paneKey: string): AgentStatusIpcPayload | null
  handle(paneKey: string): string | null
}): AvatarTerminalQuestionPort['read'] {
  return (item) => {
    const key = parseHoldKey(item.holdKey)
    if (
      !isLocalAvatarHost(item.hostId) ||
      item.kind !== 'permission' ||
      key?.kind !== 'permission'
    ) {
      return null
    }
    const row = deps.row(key.paneKey)
    const handle = deps.handle(key.paneKey)
    if (
      !row ||
      !handle ||
      row.structuredHost ||
      row.providerSessionOnly ||
      row.restoredUnconfirmed ||
      row.interactivePrompt ||
      row.toolName ||
      row.paneKey !== key.paneKey ||
      (row.terminalHandle !== undefined && row.terminalHandle !== handle) ||
      (row.worktreeId !== undefined && row.worktreeId !== item.source.worktreeId) ||
      (row.lastAssistantMessage?.trim() ?? '') !== item.context
    ) {
      return null
    }
    const wait = permissionWaitOfRow(row)
    if (!wait?.prose || permissionWaitStamp(wait) !== key.startedAt) {
      return null
    }
    const question = terminalProseQuestion(row)
    return question === null ? null : { handle, question }
  }
}

const SCREEN_READ = z.looseObject({
  terminal: z.looseObject({
    tail: z.array(z.string()),
    source: z.enum(['stream', 'screen', 'screen-unavailable']).optional(),
    draft: z.string().optional()
  })
})

const SCREEN_REFUSAL: Record<TerminalAnswerBlocker, string> = {
  'screen-unavailable': "That terminal's screen can't be read",
  'unsent-draft': 'There is unsent text in that terminal',
  'question-not-shown': "That terminal's screen doesn't show this question"
}

async function assertQuestionOnScreen(
  rpc: AvatarRpcPort,
  hostId: string,
  { handle, question }: { handle: string; question: string }
): Promise<void> {
  const read = SCREEN_READ.safeParse(
    await rpc.call(hostId, 'terminal.read', { terminal: handle, screen: true }).catch(() => null)
  )
  const blocker = read.success
    ? terminalAnswerBlocker(read.data.terminal, question)
    : 'screen-unavailable'
  if (blocker !== null) {
    throw new AvatarGateError(
      'avatar_cannot_settle',
      `${SCREEN_REFUSAL[blocker]}, so nothing was sent. Leave the question for the user to answer in its terminal.`,
      { reason: blocker }
    )
  }
}

/** Binds replies to the still-open prose question, never to a terminal's tool or trust prompt. */
export function createAvatarTerminalQuestions(deps: {
  read: AvatarTerminalQuestionPort['read']
  rpc: AvatarRpcPort
  agent: AvatarAgentPort
  now(): number
}): AvatarTerminalQuestionPort {
  const { read } = deps
  const messenger = new AvatarAgentMessenger(deps)
  return {
    read,
    answer: async (item, answer, expectedQuestionDigest) => {
      const pending = read(item)
      const text = (answer.text ?? answer.optionId ?? '').trim()
      if (
        pending === null ||
        text === '' ||
        expectedQuestionDigest !== questionDigest(item, pending.handle)
      ) {
        throw new AvatarGateError(
          'avatar_cannot_settle',
          'That terminal question is no longer answerable.'
        )
      }
      const target = { kind: 'terminal', handle: pending.handle } as const
      if (await messenger.userTalking(item.hostId, target)) {
        throw new AvatarGateError(
          'avatar_cannot_settle',
          'You are talking to that agent; answer it in its terminal.'
        )
      }
      const assertUnchanged = (): void => {
        if (read(item)?.handle !== pending.handle) {
          throw new AvatarGateError(
            'avatar_state_changed',
            'That terminal question changed before the answer was sent.'
          )
        }
      }
      assertUnchanged()
      await assertQuestionOnScreen(deps.rpc, item.hostId, pending)
      // the wait can end while its screen is read
      assertUnchanged()
      await messenger.send(item.hostId, target, text)
      return ['terminal.send']
    }
  }
}

/** Wakes the local avatar once per terminal wait; the original Needs you item stays authoritative. */
export function offerAvatarTerminalQuestion(
  item: InboxItem | null,
  port: Pick<AvatarTerminalQuestionPort, 'read'>
): void {
  const pending = item === null ? null : port.read(item)
  if (item === null || pending === null || item.resolution != null) {
    return
  }
  const originalText = `A terminal agent is waiting on question ${item.id}. If a confirmed question rule covers it, use avatar_settle with itemId ${item.id}, that ruleId, expectedQuestionDigest ${questionDigest(item, pending.handle)}, and answer.text. Otherwise leave it for the user in its terminal.\n${item.context ?? item.originalText}`
  if (originalText.length > AVATAR_ORIGINAL_TEXT_MAX) {
    return
  }
  offerToAvatar({
    kind: 'finished',
    source: {
      kind: 'terminal-question',
      id: item.id,
      ...(item.source.worktreeId ? { worktreeId: item.source.worktreeId } : {})
    },
    originalText,
    floor: null,
    blocked: true,
    informational: false,
    holdKey: `terminal-question:${item.id}`,
    directNotice: null,
    origin: item.origin,
    title: item.title
  })
}
