import type { AgentStatus } from '../../../shared/agent-detection'
import { AGENT_MENTION_ERROR_CODES as CODES } from '../../../shared/agent-mention-types'
import { TERMINAL_INPUT_TOO_LARGE_ERROR } from '../../../shared/terminal-input'
import type { RuntimeAgentPromptWriteOptions } from '../runtime-terminal-contracts'
import { AgentMentionError } from './agent-mention-error'
import type {
  AgentMentionTerminalAgent,
  AgentMentionTerminalDelivery,
  AgentMentionTerminalFate,
  AgentMentionTerminalSource
} from './agent-mention-terminal-source'

/** A live pane running an agent the host has identified, as the runtime sees it right now. */
export type AgentMentionTerminalPane = AgentMentionTerminalAgent & {
  tabId: string
  leafId: string
  ptyId: string
  agent: string
  /** Null when neither a live title nor a hook reports one; the settled gate alone decides then. */
  status: AgentStatus | null
  /** `host`: only hook, process or launch evidence shows the agent, so it is re-checked before typing. */
  liveness: 'title' | 'host'
}

export type AgentMentionTerminalPingDeps = {
  /** Panes whose agent identity the host published, never from a title. */
  listPanes(): readonly AgentMentionTerminalPane[]
  /** The same settled-to-type gate mailbox pointer delivery uses. */
  isSettledForDelivery(pane: AgentMentionTerminalPane): boolean
  /** A fresh host check that the agent still runs in a `host`-liveness pane, made just before typing. */
  confirmAgentRunning(pane: AgentMentionTerminalPane): Promise<boolean>
  /** Types `text` into the agent's composer as one prompt and submits it, honoring `options`. */
  typePrompt(input: {
    terminalHandle: string
    text: string
    options: RuntimeAgentPromptWriteOptions
  }): Promise<unknown>
  now?: () => number
  log?: (message: string, detail: Record<string, unknown>) => void
}

type PaneIdentity = Pick<AgentMentionTerminalPane, 'paneKey' | 'owner' | 'ptyId' | 'agent'>

type HeldPing = PaneIdentity & {
  pingId: string
  text: string
  /** Held attempts refused before any write; `retryAt` backs the next one off. */
  refusals: number
  retryAt: number
  onSettled?: (fate: AgentMentionTerminalFate) => void
}

type TerminalState = {
  held: HeldPing[]
  typing: boolean
  lastTypedAt: number | null
  sawBusySinceTyped: boolean
}

export const AGENT_MENTION_TERMINAL_POLL_MS = 1_000
/** After typing, the next ping waits for the agent to have shown a turn, or this long at most. */
export const AGENT_MENTION_TERMINAL_TURN_FALLBACK_MS = 15_000
const TYPED_PING_MEMORY = 1_000
/** A held ping refused this many times before any write is dropped, with a warning. */
export const AGENT_MENTION_HELD_PING_MAX_ATTEMPTS = 5
const PERMANENT_REFUSALS = new Set([TERMINAL_INPUT_TOO_LARGE_ERROR])
const PANE_REPLACED = 'terminal_mention_target_changed'
const AGENT_NOT_RUNNING = 'agent_not_running'

/** How a ping is typed: the agent-prompt path, so multi-line text arrives as one bracketed paste. */
export function agentMentionPingPromptOptions(pingId: string): RuntimeAgentPromptWriteOptions {
  return {
    inputKind: 'orchestration',
    acceptQueued: true,
    observationTimeoutMs: 0,
    requestId: pingId
  }
}

/**
 * Terminal agents as ping targets. A ping is typed only into an idle, settled agent; otherwise it is
 * held, in order, until that agent is idle again, and dropped if the pane or its agent goes away so
 * it can never land in a shell or in a different agent. Each ping id is typed at most once; a
 * refusal that came before any byte was written does not count, so a retry can still type it, and
 * a held ping refused that way goes back to the head of its queue for a bounded, backed-off retry.
 */
export class AgentMentionTerminalPings implements AgentMentionTerminalSource {
  private readonly terminals = new Map<string, TerminalState>()
  private readonly typed = new Set<string>()
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(private readonly deps: AgentMentionTerminalPingDeps) {}

  list(): readonly AgentMentionTerminalAgent[] {
    return this.currentPanes()
  }

  private currentPanes(): readonly AgentMentionTerminalPane[] {
    const panes = this.deps.listPanes()
    const seen = new Set<string>()
    const ambiguous = new Set<string>()
    for (const { paneKey, terminalHandle } of panes) {
      if (seen.has(terminalHandle)) {
        ambiguous.add(terminalHandle)
      }
      seen.add(terminalHandle)
      if (paneKey) {
        if (seen.has(paneKey)) {
          ambiguous.add(paneKey)
        }
        seen.add(paneKey)
      }
    }
    return ambiguous.size === 0
      ? panes
      : panes.filter(
          ({ paneKey, terminalHandle }) =>
            !ambiguous.has(terminalHandle) && (!paneKey || !ambiguous.has(paneKey))
        )
  }

  async deliver(input: {
    terminalHandle: string
    text: string
    pingId: string
    onSettled?: (fate: AgentMentionTerminalFate) => void
  }): Promise<AgentMentionTerminalDelivery> {
    if (this.typed.has(input.pingId)) {
      return 'accepted'
    }
    const existing = this.terminals.get(input.terminalHandle)
    if (existing?.held.some((ping) => ping.pingId === input.pingId)) {
      return 'pending'
    }
    const pane = this.paneFor(input.terminalHandle)
    if (!pane) {
      throw new AgentMentionError(
        CODES.targetUnreachable,
        `Terminal ${input.terminalHandle} is no longer running an agent. Nothing was sent.`
      )
    }
    const state = existing ?? this.stateFor(input.terminalHandle)
    if (state.held.some((held) => !samePaneOwner(held, pane))) {
      this.dropHeld(input.terminalHandle, state, 'agent replaced')
    }
    const ping: HeldPing = {
      pingId: input.pingId,
      text: input.text,
      paneKey: pane.paneKey,
      owner: pane.owner,
      ptyId: pane.ptyId,
      agent: pane.agent,
      refusals: 0,
      retryAt: 0,
      onSettled: input.onSettled
    }
    state.held.push(ping)
    if (state.held[0] === ping && this.canTypeNow(state, pane)) {
      try {
        await this.typeHead(input.terminalHandle, state, 'direct', pane)
      } catch (error) {
        throw new AgentMentionError(
          CODES.undelivered,
          `The ping could not be typed into ${input.terminalHandle}: ${errorText(error)}`
        )
      }
      this.ensurePolling()
      return 'accepted'
    }
    this.ensurePolling()
    return 'pending'
  }

  /** Offers held pings to every terminal that has some; the poll calls it, tests may too. */
  async flushHeld(): Promise<void> {
    const panes = new Map(this.currentPanes().map((pane) => [pane.terminalHandle, pane]))
    for (const [terminalHandle, state] of this.terminals) {
      if (state.typing) {
        continue
      }
      const pane = panes.get(terminalHandle)
      if (pane && isBusy(pane)) {
        state.sawBusySinceTyped = true
      }
      if (state.held.length === 0) {
        if (!this.isHoldingAfterTyping(state)) {
          this.terminals.delete(terminalHandle)
        }
        continue
      }
      const head = state.held[0]
      if (!pane || !samePaneOwner(head, pane)) {
        this.dropHeld(terminalHandle, state, pane ? 'agent replaced' : 'agent gone')
        continue
      }
      if (this.now() < head.retryAt || !this.canTypeNow(state, pane)) {
        continue
      }
      await this.typeHead(terminalHandle, state, 'held', pane).catch((error: unknown) => {
        this.deps.log?.('[agent-mention] held ping could not be typed', {
          terminalHandle,
          error: errorText(error)
        })
      })
    }
    this.stopPollingIfIdle()
  }

  private canTypeNow(state: TerminalState, pane: AgentMentionTerminalPane): boolean {
    if (state.typing || isBusy(pane)) {
      return false
    }
    if (this.isHoldingAfterTyping(state)) {
      return false
    }
    return this.deps.isSettledForDelivery(pane)
  }

  private isHoldingAfterTyping(state: TerminalState): boolean {
    return (
      state.lastTypedAt !== null &&
      !state.sawBusySinceTyped &&
      this.now() - state.lastTypedAt < AGENT_MENTION_TERMINAL_TURN_FALLBACK_MS
    )
  }

  /**
   * Types the head ping. A `direct` pre-write refusal is the sender's to retry, so it is thrown; a
   * `held` one is re-held instead, because that sender was already told `pending`.
   */
  private async typeHead(
    terminalHandle: string,
    state: TerminalState,
    origin: 'direct' | 'held',
    pane: AgentMentionTerminalPane
  ): Promise<void> {
    const ping = state.held.shift()
    if (!ping) {
      return
    }
    state.typing = true
    this.rememberTyped(ping.pingId)
    let mayHaveWritten = false
    const base = agentMentionPingPromptOptions(ping.pingId)
    const options: RuntimeAgentPromptWriteOptions = {
      ...base,
      beforeWrite: async (ptyId) => {
        const current = this.paneFor(terminalHandle)
        if (ptyId !== ping.ptyId || !current || !samePaneOwner(ping, current)) {
          throw new Error(PANE_REPLACED)
        }
        mayHaveWritten = true
        await base.beforeWrite?.(ptyId)
      }
    }
    try {
      if (pane.liveness === 'host' && !(await this.deps.confirmAgentRunning(pane))) {
        throw new Error(AGENT_NOT_RUNNING)
      }
      await this.deps.typePrompt({ terminalHandle, text: ping.text, options })
      mayHaveWritten = true
    } catch (error) {
      // beforeWrite runs just ahead of the first pty write, so a refusal before it typed nothing
      if (!mayHaveWritten) {
        this.typed.delete(ping.pingId)
        if (origin === 'held') {
          this.reholdRefused(terminalHandle, state, ping, error)
          return
        }
      }
      throw error
    } finally {
      // a held write that failed midway may still have landed and is never retried, so it counts
      if (origin === 'held' && mayHaveWritten) {
        this.settle(ping, 'accepted')
      }
      state.typing = false
      if (mayHaveWritten) {
        state.lastTypedAt = this.now()
        state.sawBusySinceTyped = false
      }
    }
  }

  private reholdRefused(
    terminalHandle: string,
    state: TerminalState,
    ping: HeldPing,
    error: unknown
  ): void {
    const refusal = errorText(error)
    const refusals = ping.refusals + 1
    if (
      refusal === PANE_REPLACED ||
      PERMANENT_REFUSALS.has(refusal) ||
      refusals >= AGENT_MENTION_HELD_PING_MAX_ATTEMPTS
    ) {
      this.deps.log?.('[agent-mention] dropped a held ping it could not type', {
        terminalHandle,
        pingId: ping.pingId,
        refusal,
        attempts: refusals
      })
      this.settle(ping, 'dropped')
      return
    }
    const backoffMs = AGENT_MENTION_TERMINAL_POLL_MS * 2 ** refusals
    state.held.unshift({ ...ping, refusals, retryAt: this.now() + backoffMs })
  }

  private dropHeld(terminalHandle: string, state: TerminalState, reason: string): void {
    this.deps.log?.('[agent-mention] dropped held pings', {
      terminalHandle,
      reason,
      pingIds: state.held.map((ping) => ping.pingId)
    })
    const dropped = state.held
    state.held = []
    for (const ping of dropped) {
      this.settle(ping, 'dropped')
    }
  }

  private settle(ping: HeldPing, fate: AgentMentionTerminalFate): void {
    const onSettled = ping.onSettled
    ping.onSettled = undefined
    try {
      onSettled?.(fate)
    } catch (error) {
      this.deps.log?.('[agent-mention] a held ping settle callback threw', {
        pingId: ping.pingId,
        fate,
        error: errorText(error)
      })
    }
  }

  private paneFor(terminalHandle: string): AgentMentionTerminalPane | null {
    return this.currentPanes().find((pane) => pane.terminalHandle === terminalHandle) ?? null
  }

  private stateFor(terminalHandle: string): TerminalState {
    const state: TerminalState = {
      held: [],
      typing: false,
      lastTypedAt: null,
      sawBusySinceTyped: false
    }
    this.terminals.set(terminalHandle, state)
    return state
  }

  private rememberTyped(pingId: string): void {
    this.typed.add(pingId)
    if (this.typed.size > TYPED_PING_MEMORY) {
      const oldest = this.typed.values().next().value
      if (oldest !== undefined) {
        this.typed.delete(oldest)
      }
    }
  }

  private ensurePolling(): void {
    if (this.timer) {
      return
    }
    this.timer = setInterval(() => void this.flushHeld(), AGENT_MENTION_TERMINAL_POLL_MS)
    this.timer.unref?.()
  }

  private stopPollingIfIdle(): void {
    if (this.timer && this.terminals.size === 0) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }
}

function samePaneOwner(expected: PaneIdentity, current: AgentMentionTerminalPane): boolean {
  return (
    expected.paneKey === current.paneKey &&
    expected.ptyId === current.ptyId &&
    expected.agent === current.agent &&
    expected.owner?.key === current.owner?.key &&
    (!expected.owner?.persisted || current.owner?.persisted === true)
  )
}

function isBusy(pane: AgentMentionTerminalPane): boolean {
  return pane.status !== null && pane.status !== 'idle'
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
