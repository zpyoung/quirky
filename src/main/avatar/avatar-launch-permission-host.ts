import { z } from 'zod'
import { AGENT_LAUNCH_PICKER_RUNTIME_CAPABILITY } from '../../shared/agent-launch-picker-defaults'
import {
  askBeforeCommandsRefusal,
  type AskBeforeCommandsLaunch
} from '../../shared/avatar/avatar-ask-before-commands'
import { requireAgentCapability } from './avatar-agent-message'
import { AvatarGateError } from './avatar-gate-contract'
import type { AvatarGateServices, CallFrame } from './avatar-gate-services'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'

// read from the params that will be sent, so the check judges the launch exactly as the host will
const ASKING_AGENT_LAUNCH = z.looseObject({
  agent: z.string(),
  engine: z.string().optional(),
  surface: z.enum(['chat', 'terminal']).optional(),
  sessionOptions: z.looseObject({ permissionMode: z.literal('ask') })
})
const ASKING_WORKTREE_CREATE = z.looseObject({
  startupAgent: z.string(),
  startupLaunchOverrides: z.looseObject({
    optionValues: z.looseObject({ permissionMode: z.literal('ask') })
  })
})
const LAUNCH_SETTINGS = z.looseObject({
  settings: z.looseObject({
    agentCmdOverrides: z.record(z.string(), z.string()).optional(),
    agentDefaultArgs: z.record(z.string(), z.string()).optional()
  })
})

/**
 * Refuses a launch that asks to start an agent asking before it runs commands when the host that
 * would run it can't keep that promise: a paired host that drops a per-launch permission choice
 * (`not_on_host`), or settings that would leave the agent with no less access than they give.
 * Decided from that host's own settings, before anything is held or sent.
 */
export async function requireAskBeforeCommandsHost(
  svc: AvatarGateServices,
  frame: CallFrame,
  verbName: string,
  params: unknown
): Promise<void> {
  const launch = askingLaunch(verbName, params)
  if (launch === null) {
    return
  }
  if (frame.hostId !== AVATAR_LOCAL_HOST_ID) {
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
  const settings = LAUNCH_SETTINGS.safeParse(
    await svc.deps.rpc.call(frame.hostId, 'settings.getAgentLaunch', null).catch(() => null)
  )
  if (!settings.success) {
    throw svc.refuse(
      frame,
      'avatar_verb_refused',
      'Couldn’t read that host’s agent settings, so nothing was started asking before it runs commands.'
    )
  }
  const refusal = askBeforeCommandsRefusal(launch, settings.data.settings)
  if (refusal !== null) {
    throw svc.refuse(frame, 'avatar_verb_refused', refusal)
  }
}

function askingLaunch(verbName: string, params: unknown): AskBeforeCommandsLaunch | null {
  if (verbName === 'worktree.create') {
    const create = ASKING_WORKTREE_CREATE.safeParse(params)
    // worktree.create starts its agent in the workspace's startup terminal, never a chat
    return create.success ? { agent: create.data.startupAgent, surface: 'terminal' } : null
  }
  if (verbName !== 'agent.launch') {
    return null
  }
  const launch = ASKING_AGENT_LAUNCH.safeParse(params)
  if (!launch.success) {
    return null
  }
  return {
    agent: launch.data.agent,
    ...(launch.data.engine === undefined ? {} : { engine: launch.data.engine }),
    surface: launch.data.surface
  }
}
