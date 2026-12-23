import { Lexer, Parser, TextRenderer } from 'marked'
import type { AgentStatusIpcPayload } from '../../shared/agent-status-ipc-payload'
import type { RuntimeTerminalRead } from '../../shared/runtime-terminal-contracts'
import { parseHoldKey } from '../../shared/avatar/avatar-hold-keys'
import type { CodexAsyncChoice } from '../../shared/codex-async-question-input'
import {
  TERMINAL_QUESTION_SOURCE_KIND,
  type NeedsYouItem
} from '../../shared/needs-you/needs-you-types'
import { agentHookServer } from '../agent-hooks/server'
import { AvatarItemActionError } from '../avatar/avatar-item-action-errors'
import { waitForAgentPromptDelay } from '../runtime/quirky-runtime-core'
import type { RpcContext } from '../runtime/rpc/core'
import {
  commitMobileInputFloorClaim,
  isTerminalInputLockedForClient,
  type MobileInputFloorClaimHolder
} from '../runtime/rpc/methods/terminal/terminal-input-delivery'
import { permissionWaitOfRow } from './sources/permission'

type AnswerContext = Pick<
  RpcContext,
  'runtime' | 'clientId' | 'clientKind' | 'pairedDeviceId' | 'signal'
>

function refuse(message = 'That question changed. Open its terminal to answer it.'): never {
  throw new AvatarItemActionError('terminal-question-changed', message)
}

function choiceOf(row: AgentStatusIpcPayload | undefined): CodexAsyncChoice | null {
  return row && !row.structuredHost && !row.providerSessionOnly && !row.restoredUnconfirmed
    ? (permissionWaitOfRow(row)?.question ?? null)
    : null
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
  question: CodexAsyncChoice
): number | null {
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

/** Answers only the displayed, still-live Codex choice and waits for its own reply hook. */
export async function answerTerminalQuestion(
  context: AnswerContext,
  item: NeedsYouItem,
  reply: { optionId?: string; text?: string }
): Promise<void> {
  const { runtime, signal } = context
  const key = parseHoldKey(item.holdKey)
  if (
    item.kind !== 'permission' ||
    item.source.kind !== TERMINAL_QUESTION_SOURCE_KIND ||
    key?.kind !== 'permission' ||
    reply.text !== undefined
  ) {
    refuse()
  }
  const readRow = () => agentHookServer.getStatusSnapshotForPane(key.paneKey)[0]
  const row = readRow()
  const question = choiceOf(row)
  const target = question?.options.findIndex((option) => option.id === reply.optionId) ?? -1
  if (
    !question ||
    target === -1 ||
    !row ||
    key.startedAt !== `${row.stateStartedAt}-${encodeURIComponent(question.id)}` ||
    JSON.stringify(item.answerOptions) !== JSON.stringify(question.options)
  ) {
    refuse()
  }
  const option = question.options[target]
  if (!option) {
    refuse()
  }
  const terminal = runtime.resolveTerminalPane(key.paneKey, item.source.worktreeId)
  const ptyId = runtime.resolveLiveLeafForHandle(terminal.handle)?.ptyId
  if (!ptyId) {
    refuse()
  }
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
  const assertLive = (): void => {
    signal?.throwIfAborted()
    const current = readRow()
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
  const screen = async () => {
    assertLive()
    const read = await runtime.readTerminal(terminal.handle, { screen: true })
    assertLive()
    if (read.source !== 'screen') {
      refuse('The terminal screen is unavailable. Open its terminal to answer this question.')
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
      event.paneKey === key.paneKey &&
      !event.isReplay &&
      event.hookEventName === 'UserPromptSubmit' &&
      event.hasExplicitPrompt &&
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
    if (!currentScreen.tail.findLast((line) => line.trim() !== '')?.includes('main prompt')) {
      await write('\x1b[1;2D')
    }
    let selected = await waitForSelection()
    while (selected !== target) {
      const next = selected + (target > selected ? 1 : -1)
      await write(target > selected ? '\x1b[B' : '\x1b[A', selected)
      selected = await waitForSelection(next)
    }
    await write('\r', target)
    for (let attempt = 0; attempt < 50 && !confirmed; attempt += 1) {
      await waitForAgentPromptDelay(100, signal)
    }
    if (!confirmed) {
      refuse('Codex has not confirmed the answer. Open the terminal before retrying.')
    }
  } finally {
    stop()
  }
}
