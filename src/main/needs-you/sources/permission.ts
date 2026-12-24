import { createHash } from 'node:crypto'
import { holdKeyOf } from '../../../shared/avatar/avatar-hold-keys'
import {
  AVATAR_ORIGINAL_TEXT_MAX,
  INBOX_ITEM_TITLE_MAX,
  type InboxItemInput
} from '../../../shared/avatar/avatar-types'
import { formatAgentTypeLabel } from '../../../shared/agent-type-label'
import {
  finalProseQuestionTitle,
  terminalProseQuestion
} from '../../../shared/agent-prose-question'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status-ipc-payload'
import { hookRowAgentPhase, type AgentPhase } from '../../../shared/agent-transitions'
import {
  TERMINAL_APPROVAL_SOURCE_KIND,
  TERMINAL_QUESTION_SOURCE_KIND,
  TERMINAL_REPLY_SOURCE_KIND,
  type NeedsYouItem
} from '../../../shared/needs-you/needs-you-types'
import {
  CODEX_ASYNC_QUESTION_TOOL,
  parseCodexAsyncChoice,
  parseCodexAsyncFreeQuestion,
  type CodexAsyncChoice,
  type CodexAsyncFreeQuestion
} from '../../../shared/codex-async-question-input'
import {
  CLAUDE_PERMISSION_OPTIONS,
  claudeBashApprovalSelection,
  claudeBashCommandClipped,
  claudeBashPermissionWarning,
  parseClaudeBashApproval
} from '../../../shared/claude-terminal-permission'
import type {
  AgentPaneChange,
  AgentPaneWorkspace
} from '../../agent-hooks/agent-transition-detector'
import { describeItemOrigin } from './item-origin'
import { stamped, type NeedsYouLedgerReader, type NeedsYouResolutionDraft } from './ledger-port'

export type PermissionSourceDeps = {
  ledger: NeedsYouLedgerReader
  /** The hook row the pane's phase reads; null for a hookless agent or no agent. */
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
  /** The workspace a hook row's pane belongs to, for a lookup made outside a detector change. */
  workspaceOfRow: (row: AgentStatusIpcPayload) => AgentPaneWorkspace | null
  /** The terminal's conversation name, for a pane with no named workspace. */
  readTerminalName?: (paneKey: string) => string | null
  /** A screen fenced to the current hook row, never a scrollback preview. */
  readApprovalScreen?: (paneKey: string) => readonly string[] | null
  /**
   * Alerts you to a wait that has no alert of its own: a hookless agent's title is the only sign
   * of it, and no other path announces that. Hook rows alert through the paths they always had.
   */
  alertHooklessWait?: (alert: HooklessWaitAlert) => void
  now: () => number
}

export type HooklessWaitAlert = {
  holdKey: string
  title: string
  worktreeId: string
  paneKey: string
}

type OpenWait = { holdKey: string; hookless: boolean }

type Wait = {
  startedAt: number
  agentLabel: string
  title: string
  command: string | null
  context: string | null
  hookless: boolean
  question?: CodexAsyncChoice
  freeQuestion?: CodexAsyncFreeQuestion
  approval?: string
  prose?: true
}

type PromptQuestion = { question?: unknown; title?: unknown; options?: unknown }

type InteractivePrompt = {
  questions?: PromptQuestion[]
  context?: unknown
  approval?: { tool?: unknown; summary?: unknown }
}

function questionTextOf(question: PromptQuestion | undefined): string | null {
  const text = typeof question?.question === 'string' ? question.question : question?.title
  return typeof text === 'string' && text.trim() !== '' ? text.trim() : null
}

function optionLabelOf(option: unknown): string | null {
  const label =
    option !== null && typeof option === 'object' && 'label' in option ? option.label : option
  return typeof label === 'string' && label.trim() !== '' ? label.trim() : null
}

/** Every question of a prompt that asks several at once, with its choices; null for one question. */
function questionListOf(
  questions: PromptQuestion[] | undefined
): { count: number; text: string } | null {
  const asked = (Array.isArray(questions) ? questions : []).flatMap((question) => {
    const text = questionTextOf(question)
    if (text === null) {
      return []
    }
    const options = Array.isArray(question.options) ? question.options : []
    const labels = options.flatMap((option) => optionLabelOf(option) ?? [])
    return [{ text, labels }]
  })
  if (asked.length < 2) {
    return null
  }
  const list = asked
    .map(
      ({ text, labels }, index) =>
        `${index + 1}. ${text}${labels.map((label) => `\n   • ${label}`).join('')}`
    )
    .join('\n')
  return { count: asked.length, text: list }
}

function promptPresentationOf(interactivePrompt: string): {
  title: string | null
  context: string | null
  questionList?: string | null
  command?: string
} | null {
  try {
    const parsed: InteractivePrompt = JSON.parse(interactivePrompt)
    if (typeof parsed.approval?.tool === 'string' && parsed.approval.tool.trim() !== '') {
      const command =
        typeof parsed.approval.summary === 'string' ? parsed.approval.summary.trim() : ''
      return {
        title: toolWaitTitle(parsed.approval.tool, command),
        context: null,
        command: command || parsed.approval.tool
      }
    }
    const title = questionTextOf(parsed.questions?.[0])
    const questionList = questionListOf(parsed.questions)
    return {
      title: title !== null && questionList ? `${questionList.count} questions: ${title}` : title,
      context: typeof parsed.context === 'string' ? parsed.context.trim() || null : null,
      questionList: questionList?.text ?? null
    }
  } catch {
    return null
  }
}

function toolWaitTitle(toolName: string, toolInput: string | undefined): string {
  if (toolInput === undefined || toolInput === '') {
    return `Use ${toolName}`
  }
  return toolName === 'Bash' ? `Run ${toolInput}` : `${toolName} ${toolInput}`
}

/** What a hook row's wait is about; null when the row is not waiting on a tool permission or a question. */
export function permissionWaitOfRow(row: AgentStatusIpcPayload): Wait | null {
  if (row.state !== 'blocked' && row.state !== 'waiting') {
    return null
  }
  const agentLabel = formatAgentTypeLabel(row.agentType)
  const context = row.lastAssistantMessage?.trim() || null
  const question = terminalProseQuestion(row)
  if (question !== null) {
    return {
      startedAt: row.stateStartedAt,
      agentLabel,
      title: finalProseQuestionTitle(row.lastAssistantMessage) ?? question,
      command: null,
      context,
      hookless: false,
      prose: true
    }
  }
  if (row.interactivePrompt) {
    const codexAsync = row.agentType === 'codex' && row.toolName === CODEX_ASYNC_QUESTION_TOOL
    const choice = codexAsync ? parseCodexAsyncChoice(row.interactivePrompt) : null
    const freeQuestion = codexAsync ? parseCodexAsyncFreeQuestion(row.interactivePrompt) : null
    const approval =
      row.agentType === 'claude' && row.toolName === 'Bash'
        ? parseClaudeBashApproval(row.interactivePrompt)
        : null
    const presentation = promptPresentationOf(row.interactivePrompt)
    const questionList = presentation?.questionList
      ? `${presentation.questionList}\n\nAnswer them in its terminal${row.agentType === 'codex' ? ' (Shift+← opens them)' : ''}, or tell the avatar your choices.`
      : null
    const promptContext = presentation?.context ?? context
    const answeredTitle = choice?.title ?? freeQuestion?.title ?? null
    if (answeredTitle !== null) {
      return {
        startedAt: row.stateStartedAt,
        agentLabel,
        title: answeredTitle,
        command: null,
        context: promptContext,
        hookless: false,
        ...(choice ? { question: choice } : {}),
        ...(freeQuestion ? { freeQuestion } : {})
      }
    }
    return {
      startedAt: row.stateStartedAt,
      agentLabel,
      title:
        (approval ? toolWaitTitle('Bash', approval) : presentation?.title) ??
        (row.toolName
          ? toolWaitTitle(row.toolName, row.toolInput)
          : `${agentLabel} is asking you a question`),
      command:
        approval ??
        presentation?.command ??
        (presentation?.title || !row.toolName ? null : row.toolInput || row.toolName),
      context:
        questionList && promptContext
          ? `${questionList}\n\n${promptContext}`
          : (questionList ?? promptContext),
      hookless: false,
      ...(approval ? { approval } : {})
    }
  }
  if (row.toolName) {
    return {
      startedAt: row.stateStartedAt,
      agentLabel,
      title: toolWaitTitle(row.toolName, row.toolInput),
      command: row.toolInput || row.toolName,
      context,
      hookless: false
    }
  }
  // claude only reports waiting for a dialog; an MCP elicitation names no tool
  if (row.agentType === 'claude') {
    return {
      startedAt: row.stateStartedAt,
      agentLabel,
      title: `${agentLabel} needs your input`,
      command: null,
      context,
      hookless: false
    }
  }
  // a waiting row with no tool and no question is an idle agent
  return null
}

/** Fences an answer to this episode and its exact, complete prompt. */
export function permissionWaitStamp(wait: Wait): string {
  const digest = (text: string) => createHash('sha256').update(text).digest('hex')
  if (wait.question) {
    return `${wait.startedAt}-${encodeURIComponent(wait.question.id)}`
  }
  if (wait.freeQuestion) {
    // a repeated tool_use_id may carry another question, so the title is part of the stamp
    return `${wait.startedAt}-${encodeURIComponent(wait.freeQuestion.id)}-${digest(wait.freeQuestion.title)}`
  }
  if (wait.approval) {
    return `${wait.startedAt}-${digest(wait.approval)}`
  }
  // a later Stop in the same done episode replaces the message, so the message is part of the stamp
  if (wait.prose && wait.context !== null) {
    return `${wait.startedAt}-${digest(wait.context)}`
  }
  return String(wait.startedAt)
}

function titleWait(at: number): Wait {
  return {
    startedAt: at,
    agentLabel: formatAgentTypeLabel(null),
    title: 'An agent is waiting for permission',
    command: null,
    context: null,
    hookless: true
  }
}

/**
 * Items for terminal agents waiting on you: a tool permission or a question asked in the agent's
 * TUI, one per waiting episode. Hook rows say what the agent asks; a hookless agent's title only
 * says it asks, so its item carries no command. Supported single Codex questions carry their
 * choices, complete Claude Bash permissions offer Yes/No, and a single Codex question without
 * choices or a finished turn's prose question takes a typed reply; other waits offer Go to terminal.
 * Items end when the agent moves on or its pane goes away.
 */
export class PermissionSource {
  private readonly open = new Map<string, OpenWait>()

  constructor(private readonly deps: PermissionSourceDeps) {}

  /** Follows one pane change from the agent transition detector. */
  observe(change: AgentPaneChange): void {
    const phase = change.kind === 'moved' ? change.to : change.phase
    // a title-only agent is first seen at needs-you with no row to say what it asks
    this.evaluate(change.paneKey, change.workspace, phase, change.at)
  }

  /**
   * The open item for the pane, evaluated against its current hook row first. Phone pushes call
   * this at the moment they are raised, which can be before the detector's own change reaches
   * this source.
   */
  itemFor(paneKey: string): NeedsYouItem | null {
    const row = this.deps.readHookRow(paneKey)
    if (row) {
      this.evaluate(
        paneKey,
        this.deps.workspaceOfRow(row),
        hookRowAgentPhase(row),
        row.stateStartedAt
      )
    }
    const held = this.open.get(paneKey)
    if (!held) {
      return null
    }
    return (
      this.deps
        .ledger()
        ?.snapshot()
        .find((item) => item.holdKey === held.holdKey) ?? null
    )
  }

  /** Refreshes open hook-backed waits after saved terminal names change. */
  refreshNames(): void {
    for (const paneKey of this.open.keys()) {
      this.itemFor(paneKey)
    }
  }

  /**
   * Ends every open item no pane is tracking, such as ones a previous run left open. Called once
   * the hook rows of a restart have settled.
   */
  sweepStale(): void {
    const ledger = this.deps.ledger()
    if (!ledger) {
      return
    }
    const tracked = new Set([...this.open.values()].map((wait) => wait.holdKey))
    for (const item of ledger.snapshot()) {
      if (item.kind === 'permission' && !tracked.has(item.holdKey)) {
        ledger.resolve(
          item.holdKey,
          stamped({ by: 'source', reason: 'source-gone' }, this.deps.now)
        )
      }
    }
  }

  private evaluate(
    paneKey: string,
    workspace: AgentPaneWorkspace | null,
    phase: AgentPhase,
    at: number
  ): void {
    const row = this.deps.readHookRow(paneKey)
    const wait = workspace && phase === 'needs-you' ? this.waitOf(row, at) : null
    const current = this.open.get(paneKey)
    // a title carries no turn clock, so a hookless wait stays the one it began as
    const keepsHooklessWait = current !== undefined && current.hookless && wait?.hookless === true
    const holdKey = keepsHooklessWait
      ? current.holdKey
      : wait &&
        holdKeyOf({
          kind: 'permission',
          paneKey,
          startedAt: permissionWaitStamp(wait)
        })
    if (current && current.holdKey === holdKey) {
      this.record(paneKey, workspace, wait)
      return
    }
    if (current) {
      this.end(paneKey, current, phase)
    }
    if (wait && holdKey && workspace) {
      this.open.set(paneKey, { holdKey, hookless: wait.hookless })
      this.record(paneKey, workspace, wait)
      if (wait.hookless) {
        this.deps.alertHooklessWait?.({
          holdKey,
          title: wait.title,
          worktreeId: workspace.worktreeId,
          paneKey
        })
      }
    }
  }

  private waitOf(row: AgentStatusIpcPayload | null, at: number): Wait | null {
    if (!row) {
      return titleWait(at)
    }
    // a chat is the chat-prompt source's, and a restored row may describe a wait long over
    if (row.structuredHost || row.providerSessionOnly || row.restoredUnconfirmed) {
      return null
    }
    return permissionWaitOfRow(row)
  }

  private record(paneKey: string, workspace: AgentPaneWorkspace | null, wait: Wait | null): void {
    const held = this.open.get(paneKey)
    if (!held || !wait || !workspace) {
      return
    }
    const screen = wait.approval ? this.deps.readApprovalScreen?.(paneKey) : null
    const selection =
      wait.approval && screen
        ? claudeBashApprovalSelection({ tail: [...screen] }, wait.approval)
        : null
    const canAnswerApproval = selection !== null && !selection.warning
    const warning = screen ? claudeBashPermissionWarning(screen) : null
    const waitContext =
      wait.freeQuestion && wait.title.length > INBOX_ITEM_TITLE_MAX
        ? [wait.title, wait.context].filter((part) => part !== null).join('\n\n')
        : wait.context
    const context =
      canAnswerApproval && warning && waitContext
        ? `${warning}\n\n${waitContext}`
        : (warning ?? waitContext)
    const clipped = screen ? claudeBashCommandClipped(screen) : false
    const title = wait.title.slice(0, INBOX_ITEM_TITLE_MAX)
    const origin = describeItemOrigin({
      worktreeId: workspace.worktreeId,
      paneKey,
      agentLabel: wait.agentLabel
    })
    const input: InboxItemInput = {
      kind: 'permission',
      source: {
        kind: wait.approval
          ? TERMINAL_APPROVAL_SOURCE_KIND
          : wait.question
            ? TERMINAL_QUESTION_SOURCE_KIND
            : (wait.freeQuestion && wait.title.length <= AVATAR_ORIGINAL_TEXT_MAX) ||
                (wait.prose && (wait.context ?? '').length <= AVATAR_ORIGINAL_TEXT_MAX)
              ? TERMINAL_REPLY_SOURCE_KIND
              : 'terminal-agent',
        id: paneKey,
        worktreeId: workspace.worktreeId
      },
      originalText: (wait.command ?? wait.title).slice(0, AVATAR_ORIGINAL_TEXT_MAX),
      floor: null,
      blocked: true,
      informational: false,
      holdKey: held.holdKey,
      directNotice: null,
      origin: {
        ...origin,
        workspaceLabel: origin.workspaceLabel ?? this.deps.readTerminalName?.(paneKey) ?? null
      },
      title,
      ...(wait.approval
        ? { answerOptions: canAnswerApproval ? CLAUDE_PERMISSION_OPTIONS : [] }
        : wait.question
          ? { answerOptions: wait.question.options }
          : {}),
      ...(wait.command === null ? {} : { command: wait.command }),
      ...(wait.approval
        ? { context: context ?? '', permissionWarning: warning ?? '', commandClipped: clipped }
        : context === null
          ? {}
          : { context })
    }
    this.deps.ledger()?.record(input)
  }

  private end(paneKey: string, wait: OpenWait, phase: AgentPhase): void {
    this.open.delete(paneKey)
    // work resuming (or an idle prompt) means you answered in the terminal; anything else means the agent stopped
    const answered = phase === 'working' || phase === 'needs-you'
    const resolution: NeedsYouResolutionDraft = answered
      ? { by: 'you', surface: 'terminal', reason: 'answered' }
      : { by: 'source', reason: 'withdrawn' }
    this.deps.ledger()?.resolve(wait.holdKey, stamped(resolution, this.deps.now))
  }
}

let activeSource: PermissionSource | null = null

export function setPermissionSource(source: PermissionSource | null): void {
  activeSource = source
}

/** The open permission item of a pane, for an alert about it; null when the pane has none. */
export function permissionItemForPane(paneKey: string): NeedsYouItem | null {
  return activeSource?.itemFor(paneKey) ?? null
}
