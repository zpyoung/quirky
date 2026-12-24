import { z } from 'zod'
import {
  AVATAR_MESSAGE_HEADER,
  AVATAR_USER_TALKING_WINDOW_MS,
  type AgentTarget,
  type AvatarAgentPresence
} from '../../shared/avatar/avatar-agent-contract'
import { AVATAR_AGENT_CAPABILITY } from '../../shared/avatar/avatar-capability'
import { readTerminalSendAcknowledgment } from '../../shared/terminal-send-acknowledgment'
import { TERMINAL_GUARDED_PROMPT_CAPABILITY } from '../../shared/terminal-guarded-prompt-capability'
import { avatarAgentMessageText, type AgentSpeaker } from './avatar-agent-send'
import { avatarTerminalReportPrompt } from './avatar-terminal-report'
import {
  avatarTerminalReportKey,
  endAvatarChatReportWait,
  waitForAvatarChatReport
} from './avatar-chat-follow-up'
import { AvatarGateError } from './avatar-gate-contract'
import { mintAvatarOperationId } from './avatar-host-turns'
import { AVATAR_LOCAL_HOST_ID, AvatarRpcCallError, type AvatarRpcPort } from './avatar-rpc-port'
import type { TuiAgent } from '../../shared/tui-agent'

/** What the gate needs from this host to message and read the people at its own agents. */
export type AvatarAgentPort = {
  presence(target: AgentTarget, now: number): Promise<AvatarAgentPresence>
  /** `speaker` is set only for a bot's message; absent, the chat sees the avatar. */
  sendChat(sessionId: string, text: string, speaker?: AgentSpeaker): Promise<void>
  /** Records the avatar's write to a local terminal before it happens, so it isn't read as typing. */
  noteTerminalWrite(handle: string, at: number): void
  /** The pane to wake when agent sleep stopped the agent behind `handle`; null when awake. */
  sleepingAgent?(handle: string): { worktreeId: string; paneKey: string; agent: TuiAgent } | null
  /** Asks this host's window to wake the worktree's sleeping agents; false when no window can. */
  wakeSleepingAgents?(worktreeId: string): boolean
  /** The handle of the process running in the pane now; a wake issues a new one. */
  liveHandleForPane?(paneKey: string): string | null
  /** True once the agent a wake started in `handle` can take a message, within `timeoutMs`. */
  waitForWokenAgent?(handle: string, agent: TuiAgent, timeoutMs: number): Promise<boolean>
}

/** What a send to a slept agent checks while it waits for the wake. */
export type AvatarAgentSendOptions = {
  /** Throws to stop the send; runs during the wake's wait and again just before the text goes in. */
  assertStillWanted?: () => void | Promise<void>
}

const STATUS = z.looseObject({
  capabilities: z.array(z.string()).optional(),
  appVersion: z.string().optional()
})
const PRESENCE = z.looseObject({ lastPersonInputAt: z.number().nullable(), focused: z.boolean() })
const WAKE_TIMEOUT_MS = 60_000
const WAKE_POLL_MS = 1_000
const ASLEEP_WITHOUT_WINDOW =
  "That agent is asleep: Quirky's agent sleep stopped it after it went idle. No Quirky window is open to wake it, so nothing was sent. Opening its worktree wakes it with its history."
const WAKE_NOT_STARTED =
  "That agent was asleep. I asked Quirky to wake it, but it hadn't started again within a minute, so nothing was sent. Find it with agent.list before trying again."
const WAKE_TYPED_IN =
  'That agent was asleep. I woke it, but someone typed in its terminal while it started, so nothing was sent and their text was left alone.'

function wakeNotReady(handle: string): string {
  return `That agent was asleep. I woke it, but it wasn't ready for a message within a minute, so nothing was sent. It now runs as terminal ${handle}; send to that handle to try again.`
}
const UNCONFIRMED_TERMINAL_SUBMISSION =
  "The agent hasn't confirmed submission. The message may still be in its input box; inspect the terminal before retrying. Don't start another agent to resend it."

/**
 * Refuses `not_on_host` when a paired host lacks `capability`, by default the avatar's agent methods, naming its
 * version. A host whose status can't be read is refused too: nothing falls back to an unlabeled send.
 */
export async function requireAgentCapability(
  rpc: AvatarRpcPort,
  hostId: string,
  capability: string = AVATAR_AGENT_CAPABILITY,
  what = 'do this'
): Promise<void> {
  if (hostId === AVATAR_LOCAL_HOST_ID) {
    return
  }
  let status: z.infer<typeof STATUS> | null = null
  try {
    const parsed = STATUS.safeParse(await rpc.call(hostId, 'status.get', {}))
    status = parsed.success ? parsed.data : null
  } catch {
    status = null
  }
  if (status?.capabilities?.includes(capability) !== true) {
    const version = status?.appVersion
    throw new AvatarGateError(
      'not_on_host',
      `That host can't ${what} yet${version === undefined ? '' : ` (Quirky ${version})`}; it needs an update.`,
      { hostId, ...(version === undefined ? {} : { appVersion: version }) }
    )
  }
}

/**
 * Messages agents for the avatar and says whether their person is mid-conversation. A chat's
 * message carries the avatar's attribution; a terminal's carries the header line and goes through
 * the agent-only send guard, so a bare shell never receives it.
 */
export class AvatarAgentMessenger {
  constructor(
    private readonly deps: {
      rpc: AvatarRpcPort
      agent: AvatarAgentPort
      now: () => number
      delay?: (ms: number) => Promise<void>
    }
  ) {}

  /** True when a person typed to the agent lately or is viewing it. Unreadable counts as talking. */
  async userTalking(hostId: string, target: AgentTarget): Promise<boolean> {
    const now = this.deps.now()
    let presence: AvatarAgentPresence
    try {
      presence =
        hostId === AVATAR_LOCAL_HOST_ID
          ? await this.deps.agent.presence(target, now)
          : PRESENCE.parse(await this.deps.rpc.call(hostId, 'avatarAgent.presence', { target }))
    } catch {
      return true
    }
    return (
      presence.focused ||
      (presence.lastPersonInputAt !== null &&
        now - presence.lastPersonInputAt < AVATAR_USER_TALKING_WINDOW_MS)
    )
  }

  /**
   * Sends `text` under the speaker's header, the avatar's unless `speaker` names a bot. This is
   * the only place the header is added, so callers pass the bare text. Bots reach only this host.
   */
  async send(
    hostId: string,
    target: AgentTarget,
    text: string,
    speaker?: AgentSpeaker,
    options: AvatarAgentSendOptions = {}
  ): Promise<void> {
    const { rpc, agent } = this.deps
    const local = hostId === AVATAR_LOCAL_HOST_ID
    if (speaker !== undefined && (!local || target.kind === 'worker')) {
      throw new AvatarGateError(
        'avatar_verb_refused',
        'A bot can message only agents on this computer.'
      )
    }
    switch (target.kind) {
      case 'chat':
        if (local) {
          await (speaker === undefined
            ? agent.sendChat(target.sessionId, text)
            : agent.sendChat(target.sessionId, text, speaker))
          return
        }
        await rpc.call(hostId, 'avatarAgent.message', {
          sessionId: target.sessionId,
          text,
          operationId: mintAvatarOperationId(this.deps.now())
        })
        return
      case 'terminal': {
        const handle = local ? await this.awakeHandle(target.handle, options) : target.handle
        if (speaker === undefined) {
          if (local) {
            await sendAvatarTerminalPrompt({
              handle,
              text,
              now: this.deps.now,
              noteWrite: (written, at) => agent.noteTerminalWrite(written, at),
              send: (params) => rpc.call(hostId, 'terminal.send', params)
            })
            return
          }
          try {
            await rpc.call(hostId, 'avatarAgent.message', {
              terminal: handle,
              text,
              operationId: mintAvatarOperationId(this.deps.now())
            })
            return
          } catch (error) {
            // older hosts reject the terminal shape before entering the message handler
            if (!(error instanceof AvatarRpcCallError) || error.code !== 'invalid_argument') {
              throw terminalSubmissionError(error, handle)
            }
          }
        }
        if (local) {
          agent.noteTerminalWrite(handle, this.deps.now())
        }
        if (
          speaker === undefined &&
          (local ||
            STATUS.parse(await rpc.call(hostId, 'status.get', {})).capabilities?.includes(
              TERMINAL_GUARDED_PROMPT_CAPABILITY
            ) === true)
        ) {
          await this.sendGuardedTerminal(hostId, handle, {
            text: avatarAgentMessageText(text),
            enter: true,
            agentPrompt: true
          })
        } else {
          await this.sendGuardedTerminal(hostId, handle, {
            text: avatarAgentMessageText(text, speaker?.header)
          })
          await this.sendGuardedTerminal(hostId, handle, { enter: true })
        }
        return
      }
      case 'worker':
        await rpc.call(hostId, 'orchestration.send', {
          to: `dispatch:${target.workerId}`,
          run: target.runId,
          type: 'status',
          subject: AVATAR_MESSAGE_HEADER,
          body: text
        })
    }
  }

  /**
   * The handle to message on this host. An agent that agent sleep stopped is woken in the
   * background, and its new handle comes back once the runtime reads it ready for input, so the
   * message is sent once, to the same session. Nothing is sent when someone typed in the woken
   * pane meanwhile. Any other handle is returned unchanged, never swapped for a later pane process.
   */
  private async awakeHandle(handle: string, options: AvatarAgentSendOptions): Promise<string> {
    const { agent } = this.deps
    const asleep = agent.sleepingAgent?.(handle) ?? null
    if (asleep === null) {
      return handle
    }
    if (agent.wakeSleepingAgents?.(asleep.worktreeId) !== true) {
      throw new AvatarGateError('avatar_state_changed', ASLEEP_WITHOUT_WINDOW, {
        terminal: handle,
        asleep: true
      })
    }
    const delay = this.deps.delay ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms)))
    const wakeStartedAt = this.deps.now()
    const deadline = wakeStartedAt + WAKE_TIMEOUT_MS
    // a wake drops the slept handle, so only the pane leads to the new one
    let woken = agent.liveHandleForPane?.(asleep.paneKey) ?? null
    while (woken === null && this.deps.now() < deadline) {
      await options.assertStillWanted?.()
      await delay(WAKE_POLL_MS)
      woken = agent.liveHandleForPane?.(asleep.paneKey) ?? null
    }
    if (woken === null) {
      throw new AvatarGateError('avatar_state_changed', WAKE_NOT_STARTED, {
        terminal: handle,
        asleep: true
      })
    }
    await options.assertStillWanted?.()
    const ready =
      (await agent
        .waitForWokenAgent?.(woken, asleep.agent, Math.max(1, deadline - this.deps.now()))
        .catch(() => false)) === true
    const current = agent.liveHandleForPane?.(asleep.paneKey) ?? woken
    if (!ready || current !== woken) {
      throw new AvatarGateError('avatar_state_changed', wakeNotReady(current), {
        terminal: current,
        asleep: true
      })
    }
    const presence = await agent
      .presence({ kind: 'terminal', handle: woken }, this.deps.now())
      .catch(() => null)
    if (presence === null || (presence.lastPersonInputAt ?? 0) >= wakeStartedAt) {
      throw new AvatarGateError('avatar_state_changed', WAKE_TYPED_IN, { terminal: woken })
    }
    await options.assertStillWanted?.()
    return woken
  }

  /** Refuses an unconfirmed write or submission without retrying text that may already be present. */
  private async sendGuardedTerminal(
    hostId: string,
    handle: string,
    part:
      | { text: string }
      | { enter: true }
      | {
          text: string
          enter: true
          agentPrompt: true
        }
  ): Promise<void> {
    await sendGuardedTerminalPart(handle, part, () =>
      this.deps.rpc.call(hostId, 'terminal.send', {
        terminal: handle,
        ...part,
        requireAgentStatus: 'sendable'
      })
    )
  }
}

type TerminalPrompt = {
  terminal: string
  text: string
  enter: true
  agentPrompt: true
  requireAgentStatus: 'sendable'
}

/** Submits an attributed terminal message with the execution host's existing report wait. */
export async function sendAvatarTerminalPrompt(deps: {
  handle: string
  text: string
  operationId?: string
  now(): number
  noteWrite(handle: string, at: number): void
  send(params: TerminalPrompt): Promise<unknown>
}): Promise<void> {
  const requestedAt = deps.now()
  const wait = waitForAvatarChatReport(
    avatarTerminalReportKey(deps.handle),
    deps.operationId ?? mintAvatarOperationId(requestedAt),
    requestedAt,
    { retainEarlier: true }
  )
  const part = {
    text: avatarAgentMessageText(avatarTerminalReportPrompt(deps.text, wait)),
    enter: true,
    agentPrompt: true
  } as const
  try {
    deps.noteWrite(deps.handle, requestedAt)
    await sendGuardedTerminalPart(deps.handle, part, () =>
      deps.send({ terminal: deps.handle, ...part, requireAgentStatus: 'sendable' })
    )
  } catch (error) {
    endAvatarChatReportWait(wait)
    throw error
  }
}

function terminalSubmissionError(error: unknown, handle: string): unknown {
  const unconfirmed =
    (error instanceof AvatarRpcCallError &&
      (error.code === 'agent_prompt_stalled' || error.code === 'agent_prompt_blocked')) ||
    (error instanceof Error &&
      (error.message === 'agent_prompt_stalled' || error.message === 'agent_prompt_blocked'))
  return unconfirmed
    ? new AvatarGateError('avatar_state_changed', UNCONFIRMED_TERMINAL_SUBMISSION, {
        terminal: handle
      })
    : error
}

async function sendGuardedTerminalPart(
  handle: string,
  part: { text?: string; enter?: true; agentPrompt?: true },
  send: () => Promise<unknown>
): Promise<void> {
  let result: unknown
  try {
    result = await send()
  } catch (error) {
    throw terminalSubmissionError(error, handle)
  }
  if (readTerminalSendAcknowledgment(result) !== 'accepted') {
    throw new AvatarGateError(
      'avatar_state_changed',
      'agentPrompt' in part
        ? UNCONFIRMED_TERMINAL_SUBMISSION
        : "That agent isn't taking input any more, so the message wasn't delivered.",
      { terminal: handle }
    )
  }
}
