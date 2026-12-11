import { pollCodexTranscriptStatus } from '../../../shared/agent-hook-listener/providers/codex-transcript-poll'
import { normalizeHookPayload } from '../../../shared/agent-hook-listener'
import {
  hasPendingAgentResultText,
  preparePendingGrokResultDiscovery
} from '../../../shared/agent-hook-listener/grok-result-discovery'
import { AGENT_DONE_QUIET_MS } from '../../../shared/agent-transitions'
import { readNewCopilotReply } from '../../../shared/agent-hook-listener/transcript-reader'
import { parseHookBodyPayloadRecord } from '../../../shared/agent-hook-listener/request-body'
import { normalizeCopilotEventName } from '../../../shared/agent-hook-listener/providers/copilot-tool-fields'
import type { AgentHookSource } from '../../../shared/agent-hook-relay'
import { pickHostTurnEnd } from '../../../shared/agent-status-types'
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
  private readonly transcriptPollScheduler = new AgentTranscriptPollScheduler<TranscriptPoll>(
    CODEX_SUBAGENT_POLL_MS,
    (paneKey, poll) => this.runTranscriptPoll(paneKey, poll)
  )

  protected clearAllTranscriptPolls(): void {
    this.transcriptPollScheduler.clearAll()
  }

  protected clearAssistantMessageRetry(paneKey: string): void {
    const timer = this.assistantMessageRetryTimers.get(paneKey)
    if (!timer) {
      return
    }
    clearTimeout(timer)
    this.assistantMessageRetryTimers.delete(paneKey)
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
    if (source === 'copilot') {
      if (normalizeCopilotEventName(original.hookEventName) === 'Stop') {
        const payload = parseHookBodyPayloadRecord(body)
        const path = payload?.transcript_path ?? payload?.transcriptPath
        if (typeof path === 'string' && path.trim()) {
          this.scheduleCopilotReplyRetry(original, path)
        }
      }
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

  private scheduleCopilotReplyRetry(original: EnrichedAgentHookEventPayload, path: string): void {
    const { paneKey } = original
    const cutoff = Date.now() + AGENT_DONE_QUIET_MS
    const scan: { mtimeMs?: number; size?: number } = {}
    const currentEnd = () => {
      const current = this.state.lastStatusByPaneKey.get(paneKey)
      return this.server &&
        current?.source === 'copilot' &&
        current.payload.state === 'done' &&
        !current.payload.lastAssistantMessage &&
        current.payload.prompt === original.payload.prompt &&
        current.launchToken === original.launchToken &&
        current.providerSession?.id === original.providerSession?.id &&
        current.turnEndedAt === original.turnEndedAt
        ? current
        : undefined
    }
    const arm = (): void => {
      if (Date.now() + ASSISTANT_MESSAGE_RETRY_MS >= cutoff || !currentEnd()) {
        return
      }
      const timer = setTimeout(() => {
        this.assistantMessageRetryTimers.delete(paneKey)
        if (!currentEnd()) {
          return
        }
        void readNewCopilotReply(path, scan)
          .then((text) => {
            const current = currentEnd()
            if (!current || Date.now() >= cutoff || this.assistantMessageRetryTimers.has(paneKey)) {
              return
            }
            if (text) {
              this.applyNormalizedStatus({
                ...current,
                payload: {
                  ...current.payload,
                  lastAssistantMessage: text,
                  lastAssistantMessageIsToolOutput: undefined
                }
              })
            } else {
              arm()
            }
          })
          .catch((error: unknown) => {
            console.error('[agent-hooks] Copilot reply retry failed:', error)
          })
      }, ASSISTANT_MESSAGE_RETRY_MS)
      this.assistantMessageRetryTimers.set(paneKey, timer)
      timer.unref()
    }
    this.clearAssistantMessageRetry(paneKey)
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
