import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import { resolveNewChatEngine } from '../../../shared/chat-provider'
import type { ExecutionHostId } from '../../../shared/execution-host'
import type { GlobalSettings } from '../../../shared/global-settings-types'
import { isPluginAgentId } from '../../../shared/plugins/plugin-agent-id'
import { PI_BOLT_AGENT_ID } from '../../../shared/plugins/pi-bolt-agent-id'
import type { TuiAgent } from '../../../shared/tui-agent'
import { filterEnabledTuiAgents } from '../../../shared/tui-agent-selection'
import { orderTabLaunchAgents as orderAgents } from '@/components/tab-bar/tab-agent-launch-options'
import { orderChatEngines } from '@/lib/plugin-agent-chat-engines'

/** What the workspace's machine says about opening an agent as a chat, installation aside. */
export type HostChatAnswer = 'yes' | 'not-yet-known' | 'ssh' | 'not-on-host' | 'no-chats'

export type ChatUnavailableReason = 'ssh' | 'browser' | 'not-on-host' | 'check-failed'

export type NewTabAgentMenuRow =
  | {
      kind: 'chat'
      /** Null when no engine can run a chat here; the row still opens a chat that says so. */
      engine: StructuredAgentId | null
      /** A named agent action, independent of the user's generic Chat preference. */
      direct?: true
      model?: string
      executionHostId?: ExecutionHostId
      /** Opens the chat as a new workflow that starts with the first message. */
      workflowCommand?: string
    }
  | { kind: 'chat-unavailable'; reason: ChatUnavailableReason }
  | { kind: 'terminal'; agent: TuiAgent; executionHostId?: ExecutionHostId }

export type NewTabAgentMenuSettings = Partial<
  Pick<
    GlobalSettings,
    'defaultTuiAgent' | 'disabledTuiAgents' | 'nativeChatProviders' | 'newChatEngine'
  >
>

function unavailableReason(
  answer: HostChatAnswer,
  detectedOnHost: readonly TuiAgent[] | null
): ChatUnavailableReason | null {
  if (detectedOnHost === null) {
    return 'check-failed'
  }
  switch (answer) {
    // 'not-on-host' is about one agent's registration, which only narrows the engines.
    case 'yes':
    case 'not-on-host':
      return null
    case 'not-yet-known':
      return 'check-failed'
    case 'no-chats':
      return 'not-on-host'
    case 'ssh':
      return answer
  }
}

/**
 * Chat first, then named agents. The Chat row names the engine and
 * model a new chat starts on; where the host can't run chats at all it stays, disabled, with why.
 */
export function buildNewTabAgentMenuRows(args: {
  settings: NewTabAgentMenuSettings | null | undefined
  /** The agents detected on the workspace's machine. */
  detectedOnHost: readonly TuiAgent[] | null
  /** The agents Quirky can open as a chat. */
  chatAgents: readonly StructuredAgentId[]
  hostChatAnswer: (agent: StructuredAgentId) => HostChatAnswer
  /** The browser client has no host of its own to run a chat on. */
  isBrowserClient?: boolean
}): NewTabAgentMenuRow[] {
  const { settings } = args
  const defaultAgent = settings?.defaultTuiAgent
  const installed = filterEnabledTuiAgents(args.detectedOnHost ?? [], settings?.disabledTuiAgents)
  const terminalRows = orderAgents(defaultAgent, installed).map((agent) => ({
    kind: 'terminal' as const,
    agent
  }))
  // Claude is built in, so its answer is the host's answer for chats as a whole.
  const reason = args.isBrowserClient
    ? 'browser'
    : unavailableReason(args.hostChatAnswer('claude'), args.detectedOnHost)
  if (reason) {
    return [{ kind: 'chat-unavailable', reason }, ...terminalRows]
  }
  const providers = settings?.nativeChatProviders
  const switchedOff: Partial<Record<string, boolean>> = providers ?? {}
  const installedIds: readonly string[] = installed
  const runnable = orderChatEngines(
    defaultAgent,
    args.chatAgents.filter(
      (agent) =>
        // A plugin's agent is not a detected CLI; its host's answer says whether it can run.
        (isPluginAgentId(agent) || installedIds.includes(agent)) &&
        switchedOff[agent] !== false &&
        args.hostChatAnswer(agent) === 'yes'
    )
  )
  const resolved = resolveNewChatEngine({
    settings: {
      ...(settings?.newChatEngine ? { newChatEngine: settings.newChatEngine } : {}),
      ...(providers ? { nativeChatProviders: providers } : {})
    },
    available: runnable
  })
  return [
    {
      kind: 'chat',
      engine: resolved.engine,
      ...(resolved.engine !== null && resolved.model ? { model: resolved.model } : {})
    },
    ...(runnable.includes(PI_BOLT_AGENT_ID)
      ? [{ kind: 'chat', engine: PI_BOLT_AGENT_ID, direct: true } as const]
      : []),
    ...terminalRows
  ]
}

/** The New workflow row: the Chat row's engine, when one can run a chat here. */
export function newWorkflowMenuRows(rows: readonly NewTabAgentMenuRow[]): NewTabAgentMenuRow[] {
  return rows.filter((row) => row.kind === 'chat' && !row.direct && row.engine !== null)
}
