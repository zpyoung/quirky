import { z } from 'zod'
import { AGENT_LAUNCH_PICKER_RUNTIME_CAPABILITY } from '../../shared/agent-launch-picker-defaults'
import { requireAgentCapability } from './avatar-agent-message'
import { AvatarGateError } from './avatar-gate-contract'
import type { AvatarGateServices, CallFrame } from './avatar-gate-services'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'

const LAUNCH_VERBS: ReadonlySet<string> = new Set(['agent.launch', 'worktree.create'])
const ASKS_BEFORE_COMMANDS = z.looseObject({ permissionMode: z.literal('ask') })

/**
 * Refuses `not_on_host` when a launch asks to start an agent in ask mode on a paired host that
 * can't honour a per-launch permission choice. Such a host drops the choice and would start the
 * agent with whatever access the settings give, so nothing is held or sent.
 */
export async function requireAskBeforeCommandsHost(
  svc: AvatarGateServices,
  frame: CallFrame,
  verbName: string,
  rawArgs: unknown
): Promise<void> {
  if (
    !LAUNCH_VERBS.has(verbName) ||
    frame.hostId === AVATAR_LOCAL_HOST_ID ||
    !ASKS_BEFORE_COMMANDS.safeParse(rawArgs).success
  ) {
    return
  }
  await requireAgentCapability(
    svc.deps.rpc,
    frame.hostId,
    AGENT_LAUNCH_PICKER_RUNTIME_CAPABILITY,
    'start an agent that asks before it runs commands'
  ).catch((error: unknown) => {
    throw error instanceof AvatarGateError
      ? svc.refuse(frame, error.code, error.message, error.detail)
      : error
  })
}
