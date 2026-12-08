import { holdKeyOf, parseHoldKey } from '../../../shared/avatar/avatar-hold-keys'
import {
  AVATAR_ORIGINAL_TEXT_MAX,
  INBOX_ITEM_TITLE_MAX,
  type InboxItemAnswerOption,
  type InboxItemInput
} from '../../../shared/avatar/avatar-types'
import type {
  AgentJournalApprovalItem,
  AgentJournalItemBody,
  AgentJournalPromptOption,
  AgentJournalQuestionItem
} from '../../../shared/agent-session-journal-types'
import { CHAT_PROMPT_APPROVAL_SOURCE_KIND } from '../../../shared/needs-you/needs-you-types'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../../shared/structured-agent-session-projection'
import { formatAgentTypeLabel } from '../../../shared/agent-type-label'
import type { StructuredPromptSnapshot } from '../../native-chat/agent-session-wire/structured-agent-session-turn-completion-feed'
import { describeItemOrigin } from './item-origin'
import { stamped, type NeedsYouLedgerReader } from './ledger-port'

export type ChatPromptSourceDeps = {
  ledger: NeedsYouLedgerReader
  /** The agent running the chat, such as 'claude', when the host can name it. */
  readAgent: (sessionId: string) => string | null
  now: () => number
}

type PromptDescription = {
  sourceKind: string
  title: string
  originalText: string
  context: string | null
  command: string | null
  answerOptions: InboxItemAnswerOption[]
}

const BRAINSTORM_SOURCE_KIND = 'brainstorm-step'
const QUESTION_SOURCE_KIND = 'chat-question'

function optionsOf(options: readonly AgentJournalPromptOption[]): InboxItemAnswerOption[] {
  return options.map(({ id, label }) => ({ id, label }))
}

function joinParagraphs(parts: readonly (string | null | undefined)[]): string | null {
  const text = parts.filter((part): part is string => !!part?.trim()).join('\n\n')
  return text === '' ? null : text
}

function describeApproval(body: AgentJournalApprovalItem): PromptDescription {
  return {
    sourceKind: CHAT_PROMPT_APPROVAL_SOURCE_KIND,
    title: body.displayName ?? body.title,
    originalText: body.description ?? body.detail ?? body.title,
    context: joinParagraphs([body.description, body.decisionReason]),
    command: body.detail,
    answerOptions: optionsOf(body.options)
  }
}

/** A question is answered in the row only when it asks one thing with options to pick from. */
function describeQuestion(body: AgentJournalQuestionItem): PromptDescription {
  const single = body.questions === undefined || body.questions.length === 1
  const first = body.questions?.[0]
  const question = first?.question ?? body.question
  const options = first?.options ?? body.options
  const picksOne = single && first?.multiSelect !== true
  return {
    sourceKind: QUESTION_SOURCE_KIND,
    title: question,
    originalText: question,
    context: null,
    command: null,
    answerOptions: picksOne ? optionsOf(options) : []
  }
}

function describePrompt(body: AgentJournalItemBody): PromptDescription | null {
  if (body.kind === 'approval') {
    return describeApproval(body)
  }
  if (body.kind === 'question') {
    return describeQuestion(body)
  }
  if (body.kind === 'brainstorm-step') {
    return {
      sourceKind: BRAINSTORM_SOURCE_KIND,
      title: 'A brainstorm step is waiting for your answer',
      originalText: `The ${body.step.kind} step of a brainstorm is waiting for your answer.`,
      context: null,
      command: null,
      answerOptions: []
    }
  }
  return null
}

/**
 * Items for native chat approvals, questions and brainstorm steps waiting on you. The host feed
 * reports the full set of waiting prompts per session, so each report is reconciled against the
 * session's open items: new prompts are recorded and ones that left the set are ended.
 */
export class ChatPromptSource {
  constructor(private readonly deps: ChatPromptSourceDeps) {}

  reconcile(snapshot: StructuredPromptSnapshot): void {
    const ledger = this.deps.ledger()
    if (!ledger) {
      return
    }
    const { sessionId } = snapshot
    const waiting = new Map(snapshot.prompts.map((prompt) => [prompt.promptId, prompt.body]))
    const open = new Set<string>()
    for (const item of ledger.snapshot()) {
      const key = item.kind === 'chat-prompt' ? parseHoldKey(item.holdKey) : null
      if (key?.kind !== 'chat-prompt' || key.sessionId !== sessionId) {
        continue
      }
      if (waiting.has(key.promptId)) {
        open.add(key.promptId)
      } else {
        ledger.resolve(
          item.holdKey,
          stamped(
            snapshot.closed
              ? { by: 'source', reason: 'withdrawn' }
              : { by: 'you', surface: 'chat', reason: 'answered' },
            this.deps.now
          )
        )
      }
    }
    for (const [promptId, body] of waiting) {
      const description = open.has(promptId) ? null : describePrompt(body)
      if (description) {
        ledger.record(this.inputFor(snapshot, promptId, description))
      }
    }
  }

  private inputFor(
    snapshot: StructuredPromptSnapshot,
    promptId: string,
    description: PromptDescription
  ): InboxItemInput {
    const { scope, sessionId } = snapshot
    const agent = this.deps.readAgent(sessionId)
    return {
      kind: 'chat-prompt',
      source: {
        kind: description.sourceKind,
        id: sessionId,
        worktreeId: scope.workspaceId
      },
      originalText: description.originalText.slice(0, AVATAR_ORIGINAL_TEXT_MAX),
      floor: null,
      blocked: true,
      informational: false,
      holdKey: holdKeyOf({ kind: 'chat-prompt', sessionId, promptId }),
      directNotice: null,
      origin: describeItemOrigin({
        worktreeId: scope.workspaceId,
        paneKey: structuredAgentSessionPaneKey(structuredAgentSessionTabId(sessionId), sessionId),
        agentLabel: agent === null ? 'Chat' : formatAgentTypeLabel(agent)
      }),
      title: description.title.slice(0, INBOX_ITEM_TITLE_MAX),
      ...(description.answerOptions.length === 0
        ? {}
        : { answerOptions: description.answerOptions }),
      ...(description.command ? { command: description.command } : {}),
      ...(description.context ? { context: description.context } : {})
    }
  }
}
