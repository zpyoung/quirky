import { z } from 'zod'
import { newChatPermissionModeForSettings } from '../../shared/agent-chat-permission-mode'
import {
  canPlanInTerminal,
  effectiveTerminalPermission,
  launchPermissionChoices
} from '../../shared/agent-launch-picker-permissions'
import type { GlobalSettings } from '../../shared/global-settings-types'
import type { SessionStart } from '../../shared/plugins/session-operations'
import type { TuiAgent } from '../../shared/tui-agent'
import type { PluginSessionRuntime } from './plugin-session-runtime'

const createSupport = z.object({ supported: z.boolean() })

function chatStart(agent: TuiAgent, settings: GlobalSettings): SessionStart {
  return {
    surface: 'chat',
    permissionMode: newChatPermissionModeForSettings(agent, settings) ?? 'own-settings'
  }
}

function terminalStarts(agent: TuiAgent, settings: GlobalSettings): SessionStart[] {
  const permissionMode = effectiveTerminalPermission(agent, settings)
  return [
    { surface: 'terminal', permissionMode },
    ...(permissionMode !== 'plan' && canPlanInTerminal(agent, settings)
      ? [{ surface: 'terminal' as const, permissionMode: 'plan' as const }]
      : [])
  ]
}

/**
 * Whether this host answered that it can open a structured chat for the agent in the workspace.
 * Undefined when no workspace was resolved or the host did not answer: unknown, not a refusal.
 */
export async function structuredChatSupported(
  host: { call: PluginSessionRuntime['call'] },
  agent: TuiAgent,
  workspace: string | undefined
) {
  if (!workspace) {
    return undefined
  }
  const support = await host.call('agentSession.createSupport', {
    worktree: `id:${workspace}`,
    agent
  })
  return support.ok ? createSupport.safeParse(support.result).data?.supported : undefined
}

/** Each way an agent can start in a workspace now, a chat first when this host can open one. */
export async function agentStarts(
  host: Pick<PluginSessionRuntime, 'call'>,
  agent: TuiAgent,
  workspace: string | undefined,
  settings: GlobalSettings
): Promise<SessionStart[]> {
  const opensChat = (await structuredChatSupported(host, agent, workspace)) === true
  return [...(opensChat ? [chatStart(agent, settings)] : []), ...terminalStarts(agent, settings)]
}

/** Whether the agent still starts as a person reviewed. A chat that can't open is refused later. */
export function startsAsReviewed(
  agent: TuiAgent,
  reviewed: SessionStart,
  settings: GlobalSettings
): boolean {
  const starts =
    reviewed.surface === 'chat' ? [chatStart(agent, settings)] : terminalStarts(agent, settings)
  return starts.some(({ permissionMode }) => permissionMode === reviewed.permissionMode)
}

/** The launch option that holds an agent to the reviewed mode, for agents that take one. */
export function reviewedPermissionOption(
  agent: TuiAgent,
  { surface, permissionMode }: SessionStart
): { permissionMode?: string } {
  const isOffered = launchPermissionChoices(agent, surface === 'chat', true).some(
    ({ value }) => value === permissionMode
  )
  return isOffered ? { permissionMode } : {}
}
