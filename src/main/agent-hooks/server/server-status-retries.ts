import { pollCodexTranscriptStatus } from '../../../shared/agent-hook-listener/providers/codex-transcript-poll'
import { normalizeHookPayload } from '../../../shared/agent-hook-listener'
import {
  hasPendingAgentResultText,
  preparePendingGrokResultDiscovery
} from '../../../shared/agent-hook-listener/grok-result-discovery'
import { AGENT_DONE_QUIET_MS } from '../../../shared/agent-transitions'
import {
  readNewCopilotReply,
  type CopilotStopTranscript
} from '../../../shared/agent-hook-listener/transcript-reader'
import type { AgentHookSource } from '../../../shared/agent-hook-relay'
import {
  AGENT_STATUS_ASSISTANT_MESSAGE_MAX_LENGTH,
  pickHostTurnEnd
} from '../../../shared/agent-status-types'
import { normalizeOptionalMultilineField } from '../../../shared/agent-status-field-normalization'
import {
  museHookPollPane,
  museLogOffset,
  nextMusePollDelay,
  shouldPollHookTranscript,
  hookTranscriptWatchPath,
  transcriptPollUpdate
} from '../../../shared/agent-hook-listener/transcript-poll-policy'
import { AgentTranscriptPollScheduler } from '../../../shared/agent-transcript-poll-scheduler'
import type { EnrichedAgentHookEventPayload } from './server-types'
import {
  ASSISTANT_MESSAGE_RETRY_ATTEMPTS,
  ASSISTANT_MESSAGE_RETRY_MS,
  CODEX_SUBAGENT_POLL_MS
} from './server-constants'
import { AgentHookServerStatusUpdate } from './server-status-update'

type TranscriptPoll = {
  source: AgentHookSource
  body: unknown
  original: EnrichedAgentHookEventPayload
  delayMs?: number
}

export abstract class AgentHookServerStatusRetries extends AgentHookServerStatusUpdate {
  private readonly cancelCopilotReplyByPane = new Map<string, () => void>()
  private readonly transcriptPollScheduler = new AgentTranscriptPollScheduler<TranscriptPoll>(
    CODEX_SUBAGENT_POLL_MS,
    (paneKey, poll) => this.runTranscriptPoll(paneKey, poll)
  )

  protected clearAllTranscriptPolls(): void {
    this.transcriptPollScheduler.clearAll()
  }

  protected clearAllAssistantMessageRetries(): void {
    for (const cancel of this.cancelCopilotReplyByPane.values()) {
      cancel()
    }
    for (const timer of this.assistantMessageRetryTimers.values()) {
      clearTimeout(timer)
    }
    this.assistantMessageRetryTimers.clear()
  }

  protected clearAssistantMessageRetry(paneKey: string): void {
    this.cancelCopilotReplyByPane.get(paneKey)?.()
    const timer = this.assistantMessageRetryTimers.get(paneKey)
    if (timer) {
      clearTimeout(timer)
      this.assistantMessageRetryTimers.delete(paneKey)
    }
  }

  protected clearTranscriptPoll(paneKey: string): void {
    this.transcriptPollScheduler.clear(paneKey)
  }

  protected scheduleTranscriptPoll(
    source: AgentHookSource,
    body: unknown,
    original: EnrichedAgentHookEventPayload,
    delayMs?: number
  ): void {
    // Why: a nested CLI of another kind inherits QUIRKY_PANE_KEY, so clearing here would silently end a live poll.
    if (source !== 'codex' && source !== 'muse') {
      return
    }
    if (!shouldPollHookTranscript(this.state, source, original)) {
      this.transcriptPollScheduler.clear(original.paneKey)
      return
    }
    // Codex keeps the scheduler's cadence; a Muse poll without a delay is a fresh hook's 1s poll.
    const museDelayMs = source === 'muse' ? (delayMs ?? nextMusePollDelay()) : undefined
    this.transcriptPollScheduler.schedule(
      original.paneKey,
      { source, body, original, delayMs: museDelayMs },
      hookTranscriptWatchPath(this.state, source, original.paneKey),
      museDelayMs
    )
  }

  protected rearmIgnoredMuseHook(body: unknown): void {
    const paneKey = museHookPollPane(this.state, body, this.env)
    if (!paneKey) {
      return
    }
    const poll = this.transcriptPollScheduler.peek(paneKey)
    if (poll?.source === 'muse' && this.state.lastStatusByPaneKey.get(paneKey) === poll.original) {
      this.scheduleTranscriptPoll('muse', poll.body, poll.original)
    }
  }

  private runTranscriptPoll(paneKey: string, poll: TranscriptPoll): void {
    const { source, body, original } = poll
    // Keep the identity check at callback time: a newer event supersedes this
    // payload even when its pane still has transcript children.
    if (
      paneKey !== original.paneKey ||
      !this.server ||
      this.state.lastStatusByPaneKey.get(original.paneKey) !== original
    ) {
      return
    }
    const logOffset = source === 'muse' ? museLogOffset(this.state, paneKey) : undefined
    const normalized =
      source === 'codex'
        ? pollCodexTranscriptStatus(this.state, original, body, this.env)
        : normalizeHookPayload(this.state, source, body, this.env)
    if (!normalized) {
      return
    }
    const update = transcriptPollUpdate(source, original, normalized)
    const next = update ? this.applyNormalizedStatus(update) : original
    if (next) {
      const quiet = !update && museLogOffset(this.state, paneKey) === logOffset
      const delayMs = source === 'muse' ? nextMusePollDelay(poll.delayMs, quiet) : undefined
      this.scheduleTranscriptPoll(source, body, next, delayMs)
    }
  }

  protected scheduleAssistantMessageRetry(
    source: AgentHookSource,
    body: unknown,
    original: EnrichedAgentHookEventPayload,
    attempt = 1,
    discoveryReady = false
  ): void {
    if (
      original.payload.lastAssistantMessage ||
      !hasPendingAgentResultText(source, body) ||
      attempt > ASSISTANT_MESSAGE_RETRY_ATTEMPTS
    ) {
      return
    }
    this.clearAssistantMessageRetry(original.paneKey)
    if (!discoveryReady) {
      const discovery = preparePendingGrokResultDiscovery(source, body)
      if (discovery) {
        // Why: slug-group discovery can outlive the bounded flush timers; its completion must drive the first retry deterministically.
        void discovery
          .then(() => {
            if (this.server) {
              this.applyAssistantMessageRetry(source, body, original, 1, true)
            }
          })
          .catch((err) => {
            console.error('[agent-hooks] Grok result discovery failed:', err)
          })
        return
      }
    }
    const timer = setTimeout(() => {
      try {
        this.assistantMessageRetryTimers.delete(original.paneKey)
        this.applyAssistantMessageRetry(source, body, original, attempt + 1, discoveryReady)
      } catch (err) {
        console.error('[agent-hooks] assistant message retry failed:', err)
      }
    }, ASSISTANT_MESSAGE_RETRY_MS)
    this.assistantMessageRetryTimers.set(original.paneKey, timer)
    if (typeof timer.unref === 'function') {
      timer.unref()
    }
  }

  protected scheduleCopilotReplyRetry(
    original: EnrichedAgentHookEventPayload,
    scan: CopilotStopTranscript
  ): void {
    const { paneKey, hostTurn, launchToken, terminalHandle, worktreeId, turnEndedAt } = original
    if (
      original.source !== 'copilot' ||
      original.hookEventName !== 'Stop' ||
      original.connectionId !== null ||
      original.isReplay ||
      original.payload.lastAssistantMessage ||
      original.turnEndDisposition !== 'identified' ||
      !hostTurn ||
      (!launchToken && !terminalHandle) ||
      original.providerSession?.id !== scan.sessionId ||
      this.cancelCopilotReplyByPane.has(paneKey)
    ) {
      return
    }
    const abort = new AbortController()
    const cutoff = performance.now() + AGENT_DONE_QUIET_MS
    let timer: ReturnType<typeof setTimeout> | undefined
    const cancel = () => {
      this.cancelCopilotReplyByPane.delete(paneKey)
      clearTimeout(timer)
      clearTimeout(expiry)
      abort.abort()
    }
    const expiry = setTimeout(cancel, AGENT_DONE_QUIET_MS)
    expiry.unref()
    this.cancelCopilotReplyByPane.set(paneKey, cancel)
    const currentEnd = () => {
      const current = this.state.lastStatusByPaneKey.get(paneKey)
      // A same-turn restatement may replace the row, but never its host turn record.
      return !abort.signal.aborted &&
        performance.now() < cutoff &&
        this.statusHooksEnabled &&
        this.server &&
        current?.source === 'copilot' &&
        current.connectionId === null &&
        current.hostTurn === hostTurn &&
        current.launchToken === launchToken &&
        current.terminalHandle === terminalHandle &&
        current.worktreeId === worktreeId &&
        current.providerSession?.id === scan.sessionId &&
        current.turnEndedAt === turnEndedAt &&
        current.payload.state === 'done' &&
        !current.payload.interrupted &&
        !current.payload.lastAssistantMessage
        ? current
        : undefined
    }
    const poll = async (): Promise<void> => {
      if (!currentEnd()) {
        cancel()
        return
      }
      try {
        const reply = await readNewCopilotReply(scan, abort.signal)
        if (abort.signal.aborted) {
          return
        }
        const current = currentEnd()
        if (current && reply === undefined) {
          arm()
          return
        }
        cancel()
        const text = normalizeOptionalMultilineField(
          reply,
          AGENT_STATUS_ASSISTANT_MESSAGE_MAX_LENGTH
        )
        if (current && text) {
          this.applyNormalizedStatus({
            ...current,
            ...pickHostTurnEnd(original),
            payload: {
              ...current.payload,
              lastAssistantMessage: text,
              lastAssistantMessageIsToolOutput: undefined
            }
          })
        }
      } catch {
        // Abort and read errors retire this attempt without publishing a reply or exposing its path.
        if (!abort.signal.aborted) {
          cancel()
        }
      }
    }
    const arm = () => {
      if (performance.now() + ASSISTANT_MESSAGE_RETRY_MS < cutoff) {
        timer = setTimeout(() => void poll(), ASSISTANT_MESSAGE_RETRY_MS)
        timer.unref()
      }
    }
    arm()
  }

  protected applyAssistantMessageRetry(
    source: AgentHookSource,
    body: unknown,
    original: EnrichedAgentHookEventPayload,
    nextAttempt: number,
    requireExactOriginal: boolean
  ): void {
    const current = this.state.lastStatusByPaneKey.get(original.paneKey) as
      | EnrichedAgentHookEventPayload
      | undefined
    if (
      !current ||
      (requireExactOriginal && current !== original) ||
      current.payload.agentType !== original.payload.agentType ||
      current.payload.prompt !== original.payload.prompt ||
      current.payload.lastAssistantMessage
    ) {
      return
    }
    const normalized = this.normalizeLocalHookPayload(source, body)
    if (!normalized.event?.payload.lastAssistantMessage) {
      this.scheduleAssistantMessageRetry(source, body, original, nextAttempt, requireExactOriginal)
      return
    }
    // Why: some agents POST Stop before their transcript line is flushed; discovery is event-driven, later content retries stay timed.
    // The retry only adds text to the same turn end, so it restates that end instead of minting one.
    this.applyNormalizedStatus(
      { ...normalized.event, ...pickHostTurnEnd(current) },
      normalized.onAccepted
    )
  }
}
