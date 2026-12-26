// Delivering the handoff a harness switch owes the chat's next conversational send: built from the
// journal as it stands when that send is handed over, put in front of the person's words for the
// adapter only, and recorded on the switch row once the adapter takes it.

import { isPlanApprovalSubject } from '../../../shared/agent-session-approval-subject'
import { agentSessionTranscriptRows } from '../../../shared/agent-session-context-clear'
import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import {
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalRenderItem,
  type AgentJournalSnapshot
} from '../../../shared/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import {
  MAX_AGENT_SESSION_HANDOFF_TEXT_CHARS,
  type AgentSessionCarriedPrompt,
  type AgentSessionPendingHandoff
} from '../../../shared/agent-session-segment'
import type { AgentSessionSlashCommand } from '../../../shared/agent-session-wire'
import {
  findCatalogModel,
  getAgentSessionOptionCatalog
} from '../../../shared/agent-session-option-catalog'
import {
  switchItemAgentLabel,
  type AgentJournalSwitchItem
} from '../../../shared/agent-session-switch-item'
import { normalizeNativeChatTaskList } from '../../../shared/native-chat-task-list'
import type { JournalOperationReceipt } from '../agent-session-journal/journal-row-writer'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import type { OweCarriedContextAgain } from '../agent-session-wire/structured-agent-session-carried-context'
import { journalPayload } from '../agent-session-journal/journal-payload-bounds'
import { buildHarnessHandoff, handoffItemsInRange, type HarnessHandoff } from './handoff-builder'
import { handoffTranscriptPath, writeHandoffTranscript } from './handoff-transcript-file'

const DEFAULT_CONTEXT_WINDOW_TOKENS = 128_000
/** Leaves room for the system prompt, the reply and tool output. */
const HANDOFF_BUDGET_SHARE = 0.6

/** What the host provides for delivering a handoff; absent where no host owns one. */
export type HarnessHandoffDelivery = {
  /** Where the chat's scratch folder lives on this host. */
  stateDirectory: () => string
  /** Clears the record's pending handoff in the transaction of the row that records it sent. */
  handoffSentReceipt: (sessionId: string, switchItemId: string) => JournalOperationReceipt
  /** Puts it back on the record, still on `liveSegmentId`, in the transaction of the row that
   *  records it pending again. */
  handoffOwedAgainReceipt: (
    sessionId: string,
    liveSegmentId: string | undefined,
    handoff: AgentSessionPendingHandoff
  ) => JournalOperationReceipt
}

/** The share of the target model's context window a handoff may fill. */
export function harnessHandoffBudgetTokens(agent: string, model: string | undefined): number {
  const catalog = getAgentSessionOptionCatalog(agent)
  const row = catalog
    ? model
      ? findCatalogModel(catalog, model)
      : catalog.models.find((entry) => entry.isDefault)
    : undefined
  return Math.floor(
    (row?.contextWindowTokens ?? DEFAULT_CONTEXT_WINDOW_TOKENS) * HANDOFF_BUDGET_SHARE
  )
}

function approvedPlanText(items: readonly AgentJournalRenderItem[]): string | null {
  const plans = items.filter((item) => item.body.kind === 'plan' && item.body.status === 'approved')
  const newest = plans.at(-1)?.body
  return newest?.kind === 'plan' ? newest.text : null
}

/** The newest plan draft that still waits on the person's approval, pinned as not yet approved. */
export function unapprovedPlanDraft(items: readonly AgentJournalRenderItem[]): string | null {
  const newest = items.findLast((item) => item.body.kind === 'plan')?.body
  return newest?.kind === 'plan' && newest.status === 'waiting' ? newest.text : null
}

type WaitingPrompt = { kind: 'approval' | 'question'; text: string; plan: boolean }

/** The approvals and questions waiting on the person, worded for a handoff. `carried` leaves out a
 *  plan's approval, which the plan draft pins instead. */
export function pendingHandoffPrompts(
  waiting: readonly AgentJournalRenderItem[],
  fromAgent: StructuredAgentId
): { all: AgentSessionCarriedPrompt[]; carried: AgentSessionCarriedPrompt[] } {
  const found = waiting.flatMap(({ body }): WaitingPrompt[] => {
    if (body.kind === 'question') {
      return [{ kind: 'question', text: body.question, plan: false }]
    }
    if (body.kind !== 'approval') {
      return []
    }
    const { subject } = body
    return isPlanApprovalSubject(subject)
      ? [{ kind: 'approval', text: subject.text, plan: true }]
      : [{ kind: 'approval', text: body.detail ?? body.description ?? body.title, plan: false }]
  })
  const prompts = found.map(({ kind, text, plan }) => ({
    plan,
    prompt: { kind, fromAgent, text: text.slice(0, MAX_AGENT_SESSION_HANDOFF_TEXT_CHARS) }
  }))
  return {
    all: prompts.map(({ prompt }) => prompt),
    carried: prompts.filter(({ plan }) => !plan).map(({ prompt }) => prompt)
  }
}

function openTodos(items: readonly AgentJournalRenderItem[]): string[] {
  for (const item of items.toReversed()) {
    if (item.body.kind !== 'tool-call' || !isRootAgentJournalItem(item)) {
      continue
    }
    const list = normalizeNativeChatTaskList(item.body.name, item.body.input)
    if (list) {
      return list.tasks.filter((task) => task.status !== 'completed').map((task) => task.content)
    }
  }
  return []
}

/** Open markers still open, as the handoff pins them. */
function unresolvedOpenPoints(items: readonly AgentJournalRenderItem[]): string[] {
  return items.flatMap(({ body }) =>
    body.kind === 'open-point' && body.state === 'open' ? [`${body.peerName}: ${body.text}`] : []
  )
}

/** The handoff `pending` owes, from the journal items it reads. `undelivered` keeps out the sends no
 *  agent was handed. */
export function buildPendingHarnessHandoff(input: {
  items: readonly AgentJournalRenderItem[]
  pending: AgentSessionPendingHandoff
  agent: string
  model: string | undefined
  transcriptPath: string
  undelivered?: ReadonlySet<string>
}): HarnessHandoff {
  const items = agentSessionTranscriptRows(input.items)
  return buildHarnessHandoff({
    items,
    kind: input.pending.kind,
    sinceItemId: input.pending.sinceItemId,
    untilItemId: input.pending.untilItemId,
    omittedItemIds: input.undelivered,
    budgetTokens: harnessHandoffBudgetTokens(input.agent, input.model),
    pinned: {
      approvedPlan: approvedPlanText(items),
      openTodos: openTodos(items),
      planDraft: input.pending.planDraft?.text ?? null,
      carriedPrompts: input.pending.carriedPrompts,
      openPoints: unresolvedOpenPoints(items)
    },
    agentLabel: switchItemAgentLabel,
    attachmentPath: (block) => block.path ?? null,
    transcriptPath: input.transcriptPath
  })
}

/** The sends never handed to an agent: still queued, or rejected while they were. */
export function undeliveredSubmissionKeys(
  submissions: AgentJournalSnapshot['submissions']
): ReadonlySet<string> {
  return new Set(
    submissions
      .filter((entry) => entry.handedOverAt === undefined)
      .map((entry) => agentJournalSubmissionKey(entry.clientMessageId))
  )
}

/** What was journaled before `submissionKey`, so the harness never reads a later request as
 *  history. */
function itemsBeforeSubmission(
  items: readonly AgentJournalRenderItem[],
  submissionKey: string
): readonly AgentJournalRenderItem[] {
  const own = items.find((item) => item.itemId === submissionKey)
  return own ? items.filter((item) => item.sequence < own.sequence) : items
}

/** Whether the live agent's own conversation lacks something the chat shows. False when the person
 *  switched away and back with nothing in between, though a handoff is still pending. */
export function pendingHandoffOwesConversation(
  snapshot: Pick<AgentJournalSnapshot, 'items' | 'submissions'>,
  pending: AgentSessionPendingHandoff
): boolean {
  const rootItems = agentSessionTranscriptRows(snapshot.items).filter((item) =>
    isRootAgentJournalItem(item)
  )
  return (
    pending.carriedPrompts.length > 0 ||
    pending.planDraft !== null ||
    handoffItemsInRange(rootItems, {
      ...pending,
      omittedItemIds: undeliveredSubmissionKeys(snapshot.submissions)
    }).some(({ body }) => body.kind !== 'switch' && body.kind !== 'status')
  )
}

function wordsOf(body: AgentJournalMessageItem): string {
  return body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
}

/** Whether the send opens with one of the harness's own commands, which runs alone. An unknown
 *  command list reads any leading slash as one, so a send never spends the handoff on a command. */
function leadsWithNativeCommand(
  words: string,
  commands: readonly AgentSessionSlashCommand[] | undefined
): boolean {
  const first = words.split(/\s/, 1)[0] ?? ''
  return (
    first.startsWith('/') &&
    (commands === undefined || commands.some((command) => first === `/${command.name}`))
  )
}

/** A person's words, optionally with images: not a conversation command, goal or native command. */
export function isConversationalHandoffSend(
  body: AgentJournalMessageItem,
  commands: readonly AgentSessionSlashCommand[] | undefined
): boolean {
  const words = wordsOf(body)
  return (
    body.role === 'user' &&
    body.command === undefined &&
    body.sentAs === undefined &&
    body.blocks.every((block) => block.type === 'text' || block.type === 'image-ref') &&
    (words.trim().length > 0 || body.blocks.some((block) => block.type === 'image-ref')) &&
    !leadsWithNativeCommand(words, commands)
  )
}

/** The body with `handoff` ahead of its words, one blank line between; other blocks stay. */
export function withHandoffText(
  body: AgentJournalMessageItem,
  handoff: string
): AgentJournalMessageItem {
  const words = wordsOf(body)
  return {
    ...body,
    blocks: [
      { type: 'text', text: words ? `${handoff}\n\n${words}` : handoff },
      ...body.blocks.filter((block) => block.type !== 'text')
    ]
  }
}

export type AttachedHarnessHandoff = {
  /** What the adapter is handed in place of the body the journal keeps. */
  body: AgentJournalMessageItem
  /** Records the handoff as sent and clears it from the record; for a dispatch the adapter took. */
  markSent: () => Promise<OweCarriedContextAgain | void>
}

type HandoffSendContext = {
  sessionId: string
  journal: Pick<AgentSessionJournal, 'snapshot' | 'itemBody' | 'appendItem'>
  fence: number
  record: () => AgentSessionRecord | null
  adapter: {
    readCommands?: (sessionId: string) => AgentSessionSlashCommand[] | undefined
    atRestCommands?: { read(record: AgentSessionRecord): AgentSessionSlashCommand[] | undefined }
  }
  /** The `/` list as clients see it, unified skills included; absent, the adapter's own is read. */
  sharedSkills?: { commands(sessionId: string): AgentSessionSlashCommand[] | undefined }
  harnessHandoff?: HarnessHandoffDelivery
}

/** The `/` list a send is read against: whether it opens with a command or with the person's words. */
export function commandsForSend(
  ctx: Pick<HandoffSendContext, 'sessionId' | 'record' | 'adapter' | 'sharedSkills'>
): AgentSessionSlashCommand[] | undefined {
  if (ctx.sharedSkills) {
    return ctx.sharedSkills.commands(ctx.sessionId)
  }
  const record = ctx.record()
  return (
    ctx.adapter.readCommands?.(ctx.sessionId) ??
    (record ? ctx.adapter.atRestCommands?.read(record) : undefined)
  )
}

/**
 * The handoff to put in front of `delivered`, the body a send hands the adapter after any stopped
 * history it carries; null when the chat owes none or this send is not one that takes it.
 * `sent` is the body in the form the engine receives, before that history: what the engine
 * reads, not the journal's copy of what the person typed, decides whether the send is a command.
 */
export async function attachHarnessHandoff(
  ctx: HandoffSendContext,
  submissionKey: string,
  sent: AgentJournalMessageItem,
  delivered: AgentJournalMessageItem
): Promise<AttachedHarnessHandoff | null> {
  const record = ctx.record()
  const pending = record?.pendingHandoff
  const { harnessHandoff } = ctx
  if (!record || !pending || !harnessHandoff) {
    return null
  }
  if (!isConversationalHandoffSend(sent, commandsForSend(ctx))) {
    return null
  }
  const target = {
    stateDirectory: harnessHandoff.stateDirectory(),
    sessionId: ctx.sessionId,
    switchItemId: pending.switchItemId
  }
  const { items, submissions } = ctx.journal.snapshot()
  const handoff = buildPendingHarnessHandoff({
    items: itemsBeforeSubmission(items, submissionKey),
    undelivered: undeliveredSubmissionKeys(submissions),
    pending,
    agent: record.provider,
    model: record.options?.model,
    transcriptPath: handoffTranscriptPath(target)
  })
  const transcriptPath = await writeHandoffTranscript({
    ...target,
    text: handoff.fullTranscript
  }).catch(() => null)
  return {
    body: withHandoffText(delivered, handoff.text),
    markSent: () =>
      recordHandoffSent(ctx, harnessHandoff, pending, handoff, transcriptPath, submissionKey)
  }
}

const UNKNOWN_SEGMENT_ID = 'segment-unknown'

/** The switch row for a record whose switch committed but whose row never reached the journal; a
 *  boundary with some ids unknown still beats a handoff that is never cleared. */
function recoveredSwitchItem(record: AgentSessionRecord): AgentJournalSwitchItem {
  const outgoing = record.dormantSegments?.at(-1)
  return {
    kind: 'switch',
    fromAgent: outgoing?.provider ?? record.provider,
    toAgent: record.provider,
    fromSegmentId: outgoing?.segmentId ?? UNKNOWN_SEGMENT_ID,
    toSegmentId: record.liveSegmentId ?? UNKNOWN_SEGMENT_ID,
    resumed: record.pendingHandoff?.kind === 'catch-up',
    permission: null,
    handoff: { state: 'pending' },
    origin: 'switch'
  }
}

async function recordHandoffSent(
  ctx: HandoffSendContext,
  harnessHandoff: HarnessHandoffDelivery,
  pending: AgentSessionPendingHandoff,
  handoff: HarnessHandoff,
  transcriptPath: string | null,
  carriedBy: string
): Promise<OweCarriedContextAgain | void> {
  const identity = parseAgentJournalItemKey(pending.switchItemId)
  const journaled = ctx.journal.itemBody(pending.switchItemId)
  const live = ctx.record()
  const body = journaled ?? (live ? recoveredSwitchItem(live) : null)
  if (!identity || body?.kind !== 'switch') {
    return
  }
  await ctx.journal.appendItem(
    identity,
    {
      ...body,
      handoff: {
        state: 'sent',
        kind: pending.kind,
        text: journalPayload(handoff.text),
        turnsIncluded: handoff.turnsIncluded,
        turnsTotal: handoff.turnsTotal,
        tokens: handoff.tokens,
        transcriptPath,
        carriedBy
      }
    },
    { fence: ctx.fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE },
    harnessHandoff.handoffSentReceipt(ctx.sessionId, pending.switchItemId)
  )
  const liveSegmentId = live?.liveSegmentId
  return async (fence) => {
    const record = ctx.record()
    const latest = ctx.journal.snapshot().items.findLast((item) => item.body.kind === 'switch')
    if (
      !record ||
      record.pendingHandoff ||
      record.liveSegmentId !== liveSegmentId ||
      latest?.itemId !== pending.switchItemId
    ) {
      return
    }
    await ctx.journal.appendItem(
      identity,
      body,
      { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE },
      harnessHandoff.handoffOwedAgainReceipt(ctx.sessionId, liveSegmentId, pending)
    )
  }
}
