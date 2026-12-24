import { Lexer, Parser, TextRenderer } from 'marked'
import type { AgentStatusIpcPayload } from '../../shared/agent-status-ipc-payload'
import type { RuntimeTerminalRead } from '../../shared/runtime-terminal-contracts'
import { parseHoldKey } from '../../shared/avatar/avatar-hold-keys'
import type { CodexAsyncChoice } from '../../shared/codex-async-question-input'
import {
  TERMINAL_APPROVAL_SOURCE_KIND,
  TERMINAL_QUESTION_SOURCE_KIND,
  acceptsTerminalReply,
  type NeedsYouItem
} from '../../shared/needs-you/needs-you-types'
import { agentHookServer } from '../agent-hooks/server'
import { createAvatarTerminalQuestionReader } from '../avatar/avatar-terminal-questions'
import { AvatarItemActionError } from '../avatar/avatar-item-action-errors'
import { waitForAgentPromptDelay } from '../runtime/quirky-runtime-core'
import type { RpcContext } from '../runtime/rpc/core'
import { assertTerminalAgentSendable } from '../runtime/rpc/terminal-agent-send-guard'
import {
  commitMobileInputFloorClaim,
  isTerminalInputLockedForClient,
  type MobileInputFloorClaimHolder
} from '../runtime/rpc/methods/terminal/terminal-input-delivery'
import { permissionWaitOfRow, permissionWaitStamp } from './sources/permission'
import {
  CLAUDE_PERMISSION_OPTIONS,
  claudeBashApprovalSelection,
  claudePermissionWorkResumed
} from '../../shared/claude-terminal-permission'

type AnswerContext = Pick<
  RpcContext,
  'runtime' | 'clientId' | 'clientKind' | 'pairedDeviceId' | 'signal'
>

function refuse(message = 'That question changed. Open its terminal to answer it.'): never {
  throw new AvatarItemActionError('terminal-question-changed', message)
}

type TerminalChoice = CodexAsyncChoice & { provider: 'claude' | 'codex'; stamp: string }
type ClaudeApprovalSelection = NonNullable<ReturnType<typeof claudeBashApprovalSelection>>

/** Allows only the editable grant row's known display change while keeping every choice fenced. */
function sameApprovalChoices(
  previous: ClaudeApprovalSelection,
  current: ClaudeApprovalSelection | null
): boolean {
  if (!current || previous.deny !== current.deny || previous.warning !== current.warning) {
    return false
  }
  return previous.labels.every((label, index) => {
    const next = current.labels[index]
    if (label === next) {
      return true
    }
    if (index !== 1 || !next) {
      return false
    }
    const editable = previous.selected === 1 ? label : current.selected === 1 ? next : ''
    const inactive = previous.selected === 1 ? next : label
    const grant = /^(Yes, and don[’']t ask again for): (.+)$/.exec(editable)
    return grant !== null && inactive.startsWith(`${grant[1]} ${grant[2]} commands in /`)
  })
}

function choiceOf(row: AgentStatusIpcPayload | undefined): TerminalChoice | null {
  if (!row || row.structuredHost || row.providerSessionOnly || row.restoredUnconfirmed) {
    return null
  }
  const wait = permissionWaitOfRow(row)
  if (!wait) {
    return null
  }
  const stamp = permissionWaitStamp(wait)
  if (wait.approval) {
    return {
      provider: 'claude',
      stamp,
      id: stamp,
      title: wait.approval,
      options: CLAUDE_PERMISSION_OPTIONS
    }
  }
  return wait.question ? { ...wait.question, provider: 'codex', stamp } : null
}

function compact(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function renderedText(markdown: string): string {
  const parser = new Parser()
  const renderer = new TextRenderer()
  renderer.strong = ({ tokens }) => parser.parseInline(tokens, renderer)
  renderer.em = ({ tokens }) => parser.parseInline(tokens, renderer)
  renderer.del = ({ tokens }) => parser.parseInline(tokens, renderer)
  renderer.link = ({ tokens }) => parser.parseInline(tokens, renderer)
  return compact(parser.parseInline(Lexer.lexInline(markdown), renderer))
}

function selectedChoice(
  screen: Pick<RuntimeTerminalRead, 'tail' | 'draft'>,
  question: TerminalChoice
): number | null {
  if (question.provider === 'claude') {
    return claudeBashApprovalSelection(screen, question.title)?.selected ?? null
  }
  const lines = screen.tail.filter((line) => line.trim() !== '')
  const footer = lines.findLastIndex((line) => line.includes('main prompt'))
  const heading = lines.findLastIndex(
    (line) =>
      line.trim() === 'Queued follow-up inputs' || line.trim() === '• Queued follow-up inputs'
  )
  if (
    screen.draft?.trim() ||
    footer === -1 ||
    footer !== lines.length - 1 ||
    heading === -1 ||
    heading >= footer
  ) {
    return null
  }
  const editor = lines.slice(heading + 1, footer + 1).join('\n')
  const text = compact(editor)
  if (
    !text.includes(renderedText(question.title)) ||
    !question.options.every((option, index) =>
      text.includes(`${index + 1}. ${renderedText(option.label)}`)
    )
  ) {
    return null
  }
  const selected = [...editor.matchAll(/^\s*›\s*(\d+)\.(?:\s|$)/gm)]
  const index = Number(selected[0]?.[1]) - 1
  if (
    selected.length !== 1 ||
    !Number.isInteger(index) ||
    index === -1 ||
    index > question.options.length
  ) {
    return null
  }
  const otherPattern = new RegExp(`^\\s*(?:›\\s*)?${question.options.length + 1}\\.\\s*(.*)$`)
  const otherRow = lines.findLastIndex((line) => otherPattern.test(line))
  const hints = lines.findIndex(
    (line, lineIndex) => lineIndex > otherRow && /^\s*enter\s+submit\b/.test(line)
  )
  const otherLabel = otherPattern.exec(lines[otherRow] ?? '')?.[1]?.trim()
  if (
    otherRow <= heading ||
    hints === -1 ||
    hints !== otherRow + 1 ||
    otherLabel !== (index === question.options.length ? '' : 'Other')
  ) {
    return null
  }
  return index
}

function answeringClient(context: AnswerContext): { id: string; type: 'mobile' | 'desktop' } {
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

/** Types a reply at the prompt of an agent whose finished turn still ends on the same prose question. */
async function answerTerminalReply(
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
        // the second call guards Enter, after this reply's own paste counts as typing
        if (!pasted) {
          assertNotTyping()
        }
        pasted = true
        await assertTerminalAgentSendable({
          runtime,
          handle: pending.handle,
          assertWritable: () => assertLive(writePtyId)
        })
      },
      ...(client.type === 'mobile'
        ? {
            reserveWrite: (writePtyId: string) => {
              const claim = runtime.beginMobileInputFloor(writePtyId, client.id)
              if (!claim) {
                refuse('The terminal is busy. Open it before answering.')
              }
              floor.current = claim
            },
            afterWrite: () => commitMobileInputFloorClaim(floor)
          }
        : {})
    })
    accepted = result.accepted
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

/**
 * Answers a still-live terminal choice or one-time Bash permission, then waits for provider
 * evidence, or types a reply to a finished turn's still-open prose question.
 */
export async function answerTerminalQuestion(
  context: AnswerContext,
  item: NeedsYouItem,
  reply: { optionId?: string; text?: string }
): Promise<void> {
  const { runtime, signal } = context
  if (acceptsTerminalReply(item)) {
    const text = reply.text?.trim() ?? ''
    if (reply.optionId !== undefined || text === '') {
      refuse()
    }
    await answerTerminalReply(context, item, text)
    return
  }
  const key = parseHoldKey(item.holdKey)
  if (
    item.kind !== 'permission' ||
    (item.source.kind !== TERMINAL_QUESTION_SOURCE_KIND &&
      item.source.kind !== TERMINAL_APPROVAL_SOURCE_KIND) ||
    key?.kind !== 'permission' ||
    reply.text !== undefined
  ) {
    refuse()
  }
  const readRow = () => agentHookServer.getStatusSnapshotForPane(key.paneKey)[0]
  const row = readRow()
  const question = choiceOf(row)
  const optionIndex = question?.options.findIndex((option) => option.id === reply.optionId) ?? -1
  if (
    !question ||
    optionIndex === -1 ||
    !row ||
    key.startedAt !== question.stamp ||
    item.source.kind !==
      (question.provider === 'claude'
        ? TERMINAL_APPROVAL_SOURCE_KIND
        : TERMINAL_QUESTION_SOURCE_KIND) ||
    (question.provider === 'claude' && item.command !== question.title) ||
    JSON.stringify(item.answerOptions) !== JSON.stringify(question.options)
  ) {
    refuse()
  }
  const option = question.options[optionIndex]
  if (!option) {
    refuse()
  }
  const terminal = runtime.resolveTerminalPane(key.paneKey, item.source.worktreeId)
  const ptyId = runtime.resolveLiveLeafForHandle(terminal.handle)?.ptyId
  if (!ptyId) {
    refuse()
  }
  const client = answeringClient(context)
  const mobile = client.type === 'mobile'
  const assertLive = (): void => {
    signal?.throwIfAborted()
    const current = readRow()
    const lastInputAt = runtime.terminalRunFacts.readLastDrivingInputAt(ptyId)
    if (lastInputAt !== null && Date.now() - lastInputAt < 2000) {
      refuse('You just typed in this terminal. Wait two seconds or answer in its terminal.')
    }
    if (
      question.provider === 'claude' &&
      !agentHookServer.canAnswerClaudePermission(
        key.paneKey,
        row.stateStartedAt,
        row.interactivePrompt
      )
    ) {
      refuse(
        'That question changed. Could not confirm exactly one waiting request. Open its terminal to answer it.'
      )
    }
    if (
      current?.stateStartedAt !== row.stateStartedAt ||
      JSON.stringify(choiceOf(current)) !== JSON.stringify(question) ||
      runtime.resolveLiveLeafForHandle(terminal.handle)?.ptyId !== ptyId ||
      runtime.resolveTerminalPane(key.paneKey, item.source.worktreeId).handle !== terminal.handle ||
      isTerminalInputLockedForClient(runtime, ptyId, client)
    ) {
      refuse()
    }
  }
  let approvalSelection: ClaudeApprovalSelection | null = null
  const screen = async () => {
    assertLive()
    const read = await runtime.readTerminal(terminal.handle, { screen: true })
    assertLive()
    if (read.source !== 'screen') {
      refuse('The terminal screen is unavailable. Open its terminal to answer this question.')
    }
    if (
      approvalSelection !== null &&
      !sameApprovalChoices(approvalSelection, claudeBashApprovalSelection(read, question.title))
    ) {
      refuse()
    }
    return read
  }
  const write = async (text: string, selected?: number): Promise<void> => {
    const floor: MobileInputFloorClaimHolder = { current: null }
    try {
      const result = await runtime.sendTerminal(
        terminal.handle,
        { text, enter: false, interrupt: false },
        {
          inputKind: 'orchestration',
          requireWriteSettlement: true,
          signal,
          beforeWrite: async (writePtyId) => {
            assertLive()
            if (
              writePtyId !== ptyId ||
              (selected !== undefined && selectedChoice(await screen(), question) !== selected)
            ) {
              refuse()
            }
            assertLive()
          },
          ...(mobile
            ? {
                reserveWrite: (writePtyId: string) => {
                  const claim = runtime.beginMobileInputFloor(writePtyId, client.id)
                  if (!claim) {
                    refuse('The terminal is busy. Open it before answering.')
                  }
                  floor.current = claim
                },
                afterWrite: () => commitMobileInputFloorClaim(floor)
              }
            : {})
        }
      )
      if (!result.accepted || result.writeSettlement?.outcome === 'unverifiable') {
        refuse('The answer could not be confirmed. Open the terminal before retrying.')
      }
    } finally {
      floor.current?.rollback()
    }
  }
  let confirmed = false
  const stop = agentHookServer.subscribeEnrichedStatus((event) => {
    if (
      question.provider === 'codex' &&
      event.paneKey === key.paneKey &&
      !event.isReplay &&
      event.hookEventName === 'UserPromptSubmit' &&
      event.codexQuestionReplies?.some(
        (receipt) =>
          receipt.questionItemId === question.id &&
          receipt.question === question.title &&
          receipt.answer === option.label
      )
    ) {
      confirmed = true
    }
  })
  try {
    const waitForSelection = async (expected?: number): Promise<number> => {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const selected = selectedChoice(await screen(), question)
        if (selected !== null && (expected === undefined || selected === expected)) {
          return selected
        }
        await waitForAgentPromptDelay(100, signal)
      }
      refuse('The question editor is not ready. Open its terminal to answer it.')
    }
    const currentScreen = await screen()
    if (
      question.provider === 'codex' &&
      !currentScreen.tail.findLast((line) => line.trim() !== '')?.includes('main prompt')
    ) {
      await write('\x1b[1;2D')
    }
    let target = optionIndex
    if (question.provider === 'claude') {
      approvalSelection = claudeBashApprovalSelection(currentScreen, question.title)
      if (!approvalSelection) {
        if (
          currentScreen.tail.some((line) =>
            /^\s*│\s*Dangerous rm operation on possibly-empty variable path:/.test(line)
          )
        ) {
          const countdown = currentScreen.tail
            .join(' ')
            .match(/Claude Code will automatically block this request in (\d+:\d+)/)?.[1]
          refuse(
            `Claude warns about a dangerous removal${countdown ? `; its screen says it will block this request in ${countdown}` : ''}. The full permission dialog could not be verified. Open its terminal to answer it.`
          )
        }
        refuse(
          'The permission dialog changed or its full command is not visible. Open the terminal to answer it.'
        )
      }
      if (approvalSelection.warning && option.id === 'allow') {
        refuse('Claude warns about this command. Open its terminal to answer it.')
      }
      target = optionIndex === 1 ? approvalSelection.deny : 0
    }
    let selected = await waitForSelection()
    while (selected !== target) {
      let up = target < selected
      let next = selected + (up ? -1 : 1)
      if (approvalSelection !== null && approvalSelection.deny > 1) {
        const deny = approvalSelection.deny
        // wrap between endpoints so a failed answer cannot select a broader permission
        up = selected === 0 || selected === 1
        next = up ? (selected === 0 ? deny : 0) : selected === deny ? 0 : deny
      }
      await write(up ? '\x1b[A' : '\x1b[B', selected)
      selected = await waitForSelection(next)
    }
    await write('\r', target)
    for (let attempt = 0; attempt < 50 && !confirmed; attempt += 1) {
      if (question.provider === 'claude') {
        const current = readRow()
        if (
          current &&
          current.stateStartedAt >= row.stateStartedAt &&
          !current.restoredUnconfirmed &&
          (current.state !== row.state || current.interactivePrompt !== row.interactivePrompt)
        ) {
          confirmed = true
        } else {
          const read = await runtime.readTerminal(terminal.handle, { screen: true })
          confirmed = read.source === 'screen' && claudePermissionWorkResumed(read.tail)
        }
      }
      if (!confirmed) {
        await waitForAgentPromptDelay(100, signal)
      }
    }
    if (!confirmed) {
      refuse(
        `${question.provider === 'claude' ? 'Claude' : 'Codex'} has not confirmed the answer. Open the terminal before retrying.`
      )
    }
  } finally {
    stop()
  }
}
