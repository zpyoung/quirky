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

/** What the gate needs from this host to message and read the people at its own agents. */
export type AvatarAgentPort = {
  presence(target: AgentTarget, now: number): Promise<AvatarAgentPresence>
  /** `speaker` is set only for a bot's message; absent, the chat sees the avatar. */
  sendChat(sessionId: string, text: string, speaker?: AgentSpeaker): Promise<void>
  /** Records the avatar's write to a local terminal before it happens, so it isn't read as typing. */
  noteTerminalWrite(handle: string, at: number): void
}

const STATUS = z.looseObject({
  capabilities: z.array(z.string()).optional(),
  appVersion: z.string().optional()
})
const PRESENCE = z.looseObject({ lastPersonInputAt: z.number().nullable(), focused: z.boolean() })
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
    private readonly deps: { rpc: AvatarRpcPort; agent: AvatarAgentPort; now: () => number }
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
    speaker?: AgentSpeaker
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
        if (speaker === undefined) {
          if (local) {
            await sendAvatarTerminalPrompt({
              handle: target.handle,
              text,
              now: this.deps.now,
              noteWrite: (handle, at) => agent.noteTerminalWrite(handle, at),
              send: (params) => rpc.call(hostId, 'terminal.send', params)
            })
            return
          }
          try {
            await rpc.call(hostId, 'avatarAgent.message', {
              terminal: target.handle,
              text,
              operationId: mintAvatarOperationId(this.deps.now())
            })
            return
          } catch (error) {
            // older hosts reject the terminal shape before entering the message handler
            if (!(error instanceof AvatarRpcCallError) || error.code !== 'invalid_argument') {
              throw terminalSubmissionError(error, target.handle)
            }
          }
        }
        if (local) {
          agent.noteTerminalWrite(target.handle, this.deps.now())
        }
        if (
          speaker === undefined &&
          (local ||
            STATUS.parse(await rpc.call(hostId, 'status.get', {})).capabilities?.includes(
              TERMINAL_GUARDED_PROMPT_CAPABILITY
            ) === true)
        ) {
          await this.sendGuardedTerminal(hostId, target.handle, {
            text: avatarAgentMessageText(text),
            enter: true,
            agentPrompt: true
          })
        } else {
          await this.sendGuardedTerminal(hostId, target.handle, {
            text: avatarAgentMessageText(text, speaker?.header)
          })
          await this.sendGuardedTerminal(hostId, target.handle, { enter: true })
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
