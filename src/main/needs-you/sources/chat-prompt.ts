import { holdKeyOf, parseHoldKey } from '../../../shared/avatar/avatar-hold-keys'
import {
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
import { isSingleUseApprovalOption } from '../../../shared/agent-session-approval-scope'
import { approvalBlockedPathToShow } from '../../../shared/agent-session-approval-blocked-path'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host'
import { clippedForNeedsYou } from '../../../shared/needs-you/needs-you-text-clip'
import {
  CHAT_PROMPT_APPROVAL_SOURCE_KIND,
  CHAT_PROMPT_QUESTION_SOURCE_KIND
} from '../../../shared/needs-you/needs-you-types'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../../shared/structured-agent-session-projection'
import { formatAgentTypeLabel } from '../../../shared/agent-type-label'
import { finalProseQuestionTitle } from '../../../shared/agent-prose-question'
import { structuredAgentSessionAssistantProse } from '../../../shared/structured-agent-session-latest-request'
import type { StructuredPromptSnapshot } from '../../native-chat/agent-session-wire/structured-agent-session-turn-completion-feed'
import { botWorkerAsks, routeBotWorkerAsk } from '../../bots/bot-worker-ask-binding'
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

const WORKFLOW_SOURCE_KIND = 'plugin-workflow'
const PROSE_QUESTION_SOURCE_KIND = 'chat-prose-question'

function optionsOf(options: readonly AgentJournalPromptOption[]): InboxItemAnswerOption[] {
  return options.map(({ id, label }) => ({ id, label }))
}

function joinParagraphs(parts: readonly (string | null | undefined)[]): string | null {
  const text = parts.filter((part): part is string => !!part?.trim()).join('\n\n')
  return text === '' ? null : text
}

function describeApproval(body: AgentJournalApprovalItem): PromptDescription {
  const path = approvalBlockedPathToShow({ ...body, detail: body.detail ?? undefined })
  return {
    sourceKind: CHAT_PROMPT_APPROVAL_SOURCE_KIND,
    title: body.displayName ?? body.title,
    originalText: body.description ?? body.detail ?? body.title,
    context: joinParagraphs([
      body.description,
      body.decisionReason,
      path ? `Needs access to ${path}` : null
    ]),
    command: body.detail,
    // Plans and newer subjects need the review surface in the chat, not a decision from the strip.
    answerOptions: body.subject ? [] : optionsOf(body.options.filter(isSingleUseApprovalOption))
  }
}

/** A question is answered in the row only when it asks one thing with options to pick from. */
function describeQuestion(body: AgentJournalQuestionItem): PromptDescription {
  const first = body.questions?.[0]
  const question = first?.question ?? body.question
  // Only offer a flat choice that the journal also accepts from an older client.
  const picksOne =
    body.questions === undefined || (body.questions.length === 1 && first?.multiSelect === false)
  return {
    sourceKind: CHAT_PROMPT_QUESTION_SOURCE_KIND,
    title: question,
    originalText: question,
    context: null,
    command: null,
    answerOptions: picksOne ? optionsOf(body.options) : []
  }
}

function describePrompt(body: AgentJournalItemBody): PromptDescription | null {
  if (body.kind === 'message' && body.role === 'assistant') {
    const prose = structuredAgentSessionAssistantProse(body)
    const question = finalProseQuestionTitle(prose)
    return question === null
      ? null
      : {
          sourceKind: PROSE_QUESTION_SOURCE_KIND,
          title: question,
          originalText: prose,
          context: prose,
          command: null,
          answerOptions: []
        }
  }
  if (body.kind === 'approval') {
    return describeApproval(body)
  }
  if (body.kind === 'question') {
    return describeQuestion(body)
  }
  if (body.kind === 'plugin-workflow') {
    return {
      sourceKind: WORKFLOW_SOURCE_KIND,
      title: body.attention ?? 'Workflow',
      originalText: body.attention ?? 'Workflow',
      context: null,
      command: null,
      answerOptions: []
    }
  }
  return null
}

/**
 * Items for native chat approvals, questions and workflow steps waiting on you. The host feed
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
    const waiting = new Map(snapshot.prompts.map((prompt) => [prompt.promptId, prompt]))
    const bots = botWorkerAsks()
    if (bots !== null) {
      bots.reconcileSession(
        sessionId,
        new Set(
          snapshot.prompts.map(({ promptId }) =>
            holdKeyOf({ kind: 'chat-prompt', sessionId, promptId })
          )
        )
      )
    }
    const open = new Set<string>()
    for (const item of ledger.snapshot()) {
      const key = item.kind === 'chat-prompt' ? parseHoldKey(item.holdKey) : null
      if (key?.kind !== 'chat-prompt' || key.sessionId !== sessionId) {
        continue
      }
      const next = waiting.get(key.promptId)
      const seen = item.source.chatPrompt
      if (next && seen?.epoch === snapshot.epoch && seen.revision === next.revision) {
        open.add(key.promptId)
      } else {
        ledger.resolve(
          item.holdKey,
          stamped(
            snapshot.closed || next
              ? { by: 'source', reason: 'withdrawn' }
              : { by: 'you', surface: 'chat', reason: 'answered' },
            this.deps.now
          )
        )
      }
    }
    for (const [promptId, { body, revision }] of waiting) {
      const description = open.has(promptId) ? null : describePrompt(body)
      if (description) {
        const input = this.inputFor(snapshot, promptId, revision, description)
        const routed = routeBotWorkerAsk(input, {
          hostId: LOCAL_EXECUTION_HOST_ID,
          paneKey: input.origin?.paneKey ?? null,
          sessionId,
          canSettle:
            (body.kind === 'approval' &&
              body.subject === undefined &&
              description.answerOptions.length > 0) ||
            (body.kind === 'question' && (body.questions?.length ?? 1) === 1)
        })
        if (routed !== null) {
          ledger.record(routed)
        }
      }
    }
  }

  private inputFor(
    snapshot: StructuredPromptSnapshot,
    promptId: string,
    revision: number,
    description: PromptDescription
  ): InboxItemInput {
    const { scope, sessionId } = snapshot
    const agent = this.deps.readAgent(sessionId)
    return {
      kind: 'chat-prompt',
      source: {
        kind: description.sourceKind,
        id: sessionId,
        worktreeId: scope.workspaceId,
        chatPrompt: { epoch: snapshot.epoch, revision }
      },
      originalText: clippedForNeedsYou(description.originalText),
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
