// Where the Claude CLI's context facts land in the journal, and when a fresh
// `/context` breakdown is worth asking for. The facts live on turn rows and are
// written to the open turn, else the newest turn the journal holds; this keeps
// only what tells a late answer it is stale, whose window a result reports,
// whether the newest window still serves the model responding, and the window the
// CLI last reported or a written model's name implies, for a journal holding none.

import {
  contextTokensFromUsage,
  MAX_CONTEXT_MODEL_ID_CHARS,
  type AgentSessionContextReport,
  type AgentSessionContextUsage,
  type AgentSessionContextWindow,
  type AgentSessionCost,
  type AgentSessionPromptCache
} from '../../shared/agent-session-context-usage'
import type { AgentJournalItemIdentity } from '../../shared/agent-session-journal-types'
import type { StructuredAgentSessionEventSink } from '../native-chat/agent-session-wire/structured-agent-session-event-sink'
import {
  claudeContextResetKind,
  claudeContextWindowFromResult,
  claudeContextWindowHint,
  claudeTokenUsage,
  type ClaudeMainThreadModel
} from './claude-context-usage'
import type { ClaudeOpenTurn } from './claude-open-turn'
import { claudeRecord, claudeText } from './claude-structured-item-translation'
import type { ClaudeTurnEnd } from './claude-turn-lifecycle-item'
import { isRootClaudeFrame } from './claude-turn-opening'
import {
  writeAgentJournalTurnRow,
  type AgentJournalTurnRowTarget
} from '../native-chat/agent-session-timeline/agent-journal-turn-row-revision'

const CONVERSATION_FRAME_TYPES = new Set(['assistant', 'user', 'stream_event'])

/** The row of the turn a requested report describes; null when no turn was open to name. */
export type ClaudeContextReportTarget = AgentJournalItemIdentity | null

/** How much of an answer still holds: all of it, or only the window of the model the CLI runs. */
export type ClaudeContextReportPart = 'report' | 'window'

/** The model may have changed since the newest window, so no estimate can be divided by it. */
const STALE = Symbol('stale-window')

export class ClaudeContextFacts {
  private activity = 0
  /** Whose window a result's per-model usage should report. */
  private mainModel: ClaudeMainThreadModel = { initModel: null, responseModel: null }
  /** The model that last responded, and in which turn. */
  private responded: { turnId: string | null; model: string } | null = null
  /** The response model the newest window serves; null adopts the next one. Every window write resets it. */
  private servedModel: string | null | typeof STALE = null
  /** A report measured the window since the turn's init and the last model write, so the result's inference cannot beat it. */
  private windowReported = false
  /** The window the CLI last reported, or the last written model's name implies, until another write can change the model. */
  private windowHint: number | null = null
  /** Nothing this writer wrote proves the journal holds a window, so the hint may be the only one. */
  private journalMayLackWindow = true
  /** The last response fact written, so a response's per-block frames revise its row once. */
  private lastResponse: string | null = null
  /** The turn whose row already holds a prompt-cache fact, so a held estimate adds one at most once. */
  private promptCacheTurn: string | null = null
  private readonly requestListeners = new Set<(target: ClaudeContextReportTarget) => void>()

  constructor(
    private readonly turn: ClaudeOpenTurn,
    private readonly sink: StructuredAgentSessionEventSink,
    private readonly startedFromEarlierConversation: () => boolean
  ) {}

  /** Bumped whenever the main conversation moves; a subagent's frames leave the
   *  session's own context as it was. */
  get activityRevision(): number {
    return this.activity
  }

  markActivity(): void {
    this.activity += 1
  }

  /** Every frame, ahead of journaling it. */
  observe(message: Record<string, unknown>, observedAt: number): void {
    if (CONVERSATION_FRAME_TYPES.has(String(message.type)) && isRootClaudeFrame(message)) {
      this.markActivity()
    }
    const initModel =
      message.type === 'system' && message.subtype === 'init' && isRootClaudeFrame(message)
        ? claudeText(message.model)
        : null
    if (initModel) {
      // The turn's init is the newest word on the model; its own responses follow it.
      this.mainModel = { initModel, responseModel: null }
      this.windowReported = false
    }
    const reset = claudeContextResetKind(message)
    if (reset) {
      this.forget(observedAt, reset === 'compaction')
    }
  }

  /** A write that can change the main thread's model or window: hold estimates until a new window lands. */
  modelMayHaveChanged(observedAt: number = Date.now()): void {
    this.servedModel = STALE
    this.windowReported = false
    this.windowHint = null
    this.forget(observedAt, true)
  }

  /** A model write the child applied; its name sizes estimates until a window is measured. */
  modelWritten(model: string): void {
    this.windowHint = claudeContextWindowHint(model)
  }

  /** A frame after it is journaled, so a response lands on the turn it opened.
   *  Every main-thread response counts, text or not: tool-only ones are where
   *  the context grows fastest. */
  observeResponse(message: Record<string, unknown>, observedAt: number): void {
    if (message.type !== 'assistant' || !isRootClaudeFrame(message)) {
      return
    }
    const response = claudeRecord(message.message)
    // Synthetic rows carry no usage and a placeholder model; neither says anything about the window.
    const usage = claudeTokenUsage(response?.usage)
    if (!usage || contextTokensFromUsage(usage) === 0) {
      return
    }
    const promptCache = {
      tokens: usage.cacheReadInputTokens + usage.cacheCreationInputTokens,
      capturedAt: observedAt
    }
    const named = claudeText(response?.model)
    const model = named && named.length <= MAX_CONTEXT_MODEL_ID_CHARS ? named : null
    if (model) {
      this.mainModel = { ...this.mainModel, responseModel: model }
      this.responded = { turnId: this.turn.id, model }
    }
    const hint: AgentSessionContextWindow | null =
      this.windowHint === null ? null : { tokens: this.windowHint, capturedAt: observedAt }
    let window: AgentSessionContextWindow | undefined
    if (this.servedModel === STALE) {
      // Only a written model's name says which window serves now; anything else waits for the report.
      if (!hint) {
        this.writePromptCacheOnce(promptCache)
        return
      }
      window = hint
      this.servedModel = null
    } else if (model && this.servedModel !== null && model !== this.servedModel) {
      // An approved plan hands the turn to another model mid-turn; only a response says so.
      this.writePromptCacheOnce(promptCache)
      this.modelMayHaveChanged(observedAt)
      return
    }
    this.servedModel = model ?? this.servedModel
    const dedupe = JSON.stringify([this.turn.id, usage])
    if (dedupe === this.lastResponse) {
      return
    }
    this.lastResponse = dedupe
    this.promptCacheTurn = this.turn.id
    const windowIfNoneHeld = !window && this.journalMayLackWindow ? hint : null
    if (window || windowIfNoneHeld) {
      this.journalMayLackWindow = false
    }
    this.write(
      {
        used: { kind: 'estimate', usage, capturedAt: observedAt },
        promptCache,
        ...(window ? { window } : {})
      },
      windowIfNoneHeld ?? undefined
    )
  }

  /** End the turn a root result settles, with the window its per-model usage
   *  reports and the session's cost so far, then ask for the breakdown. */
  settle(message: Record<string, unknown>, reported: ClaudeTurnEnd): void {
    const end =
      this.responded && this.responded.turnId === this.turn.id
        ? { ...reported, model: this.responded.model }
        : reported
    const tokens = this.windowReported
      ? null
      : claudeContextWindowFromResult(message, this.mainModel)
    if (tokens !== null) {
      this.servedModel = null
      this.journalMayLackWindow = false
    }
    const sessionCost = this.sessionCost(message, end.completedAt)
    const facts: AgentSessionContextUsage | undefined =
      tokens === null && !sessionCost
        ? undefined
        : {
            ...(tokens === null ? {} : { window: { tokens, capturedAt: end.completedAt } }),
            ...(sessionCost ? { sessionCost } : {})
          }
    const settled = this.turn.identity
    if (settled === null) {
      this.turn.settle(end)
      if (facts) {
        this.write(facts)
      }
    } else {
      this.turn.settle(end, facts)
    }
    this.requestReport(settled)
  }

  /** The CLI's running total. A zero only says that nothing was counted, as after a crash. */
  private sessionCost(
    message: Record<string, unknown>,
    capturedAt: number
  ): AgentSessionCost | null {
    // Such a total also holds what the earlier conversation cost, and no frame says how much.
    if (this.startedFromEarlierConversation()) {
      return null
    }
    const usd = message.total_cost_usd
    return typeof usd === 'number' && Number.isFinite(usd) && usd > 0
      ? { usd, capturedAt, quality: 'estimated' }
      : null
  }

  /** Record a requested report on the turn it was asked for; its window serves later estimates.
   *  `window` keeps only the window, for an answer the conversation moved past. */
  recordReport(
    target: ClaudeContextReportTarget,
    report: AgentSessionContextReport,
    part: ClaudeContextReportPart
  ): void {
    const window = { tokens: report.windowTokens, capturedAt: report.capturedAt }
    this.servedModel = null
    this.windowReported = true
    // A chat with no turn row yet drops this write, so the first response still needs the window.
    this.windowHint = report.windowTokens
    const contextUsage: AgentSessionContextUsage =
      part === 'report' ? { used: { kind: 'report', ...report }, window } : { window }
    writeAgentJournalTurnRow(
      this.sink,
      target === null ? { newest: true } : { identity: target },
      { contextUsage },
      { publish: true }
    )
  }

  subscribeReportRequests(listener: (target: ClaudeContextReportTarget) => void): () => void {
    this.requestListeners.add(listener)
    return () => this.requestListeners.delete(listener)
  }

  dispose(): void {
    this.requestListeners.clear()
  }

  /** While estimates are held the turn still needs the cache fact its header countdown reads. */
  private writePromptCacheOnce(promptCache: AgentSessionPromptCache): void {
    if (this.promptCacheTurn !== this.turn.id) {
      this.promptCacheTurn = this.turn.id
      this.write({ promptCache })
    }
  }

  /** The open turn's row, else the newest turn the journal holds when the write runs. */
  private write(
    contextUsage: AgentSessionContextUsage,
    windowIfNoneHeld?: AgentSessionContextWindow
  ): void {
    const identity = this.turn.identity
    const target: AgentJournalTurnRowTarget = identity ? { identity } : { newest: true }
    // A context fact often lands with no later frame to publish it, so it publishes itself.
    writeAgentJournalTurnRow(
      this.sink,
      target,
      { contextUsage, ...(windowIfNoneHeld ? { windowIfNoneHeld } : {}) },
      { publish: true }
    )
  }

  /** The context no longer holds what the journal says; a report asked for before now describes the old one. */
  private forget(observedAt: number, requestReport: boolean): void {
    this.markActivity()
    this.lastResponse = null
    this.write({ used: { kind: 'unknown', capturedAt: observedAt } })
    if (requestReport) {
      this.requestReport(this.turn.identity)
    }
  }

  private requestReport(target: ClaudeContextReportTarget): void {
    for (const listener of this.requestListeners) {
      listener(target)
    }
  }
}
