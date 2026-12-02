// What an ACP launch gets for Quirky's skills: the chat's visuals folder and skill plugin, the
// shared-skill bundle, and whatever its agent needs to load them. Best effort: a chat whose agent
// can't load them starts without.

import type { StructuredAgentSessionLogger } from '../native-chat/agent-session-wire/structured-agent-session-logger'
import type { SharedSkillBundle } from '../../shared/native-chat-shared-skills'
import type { PrepareNativeChatVisuals } from '../native-chat/native-chat-visuals-delivery'
import type { NativeChatVisualsSkillLocation } from '../native-chat/native-chat-visuals-skill-location'
import type { AcpLaunchSpec } from './acp-launch-specs'
import type { AcpVisualsSkillLaunch } from './acp-visuals-skill'

export type AcpLaunchVisualsDeps = {
  /** Prepares a chat's scratch folder for inline visuals; absent, no chat gets visuals. */
  prepareVisuals?: PrepareNativeChatVisuals
  logger?: StructuredAgentSessionLogger
}

/** The environment the child will see: what it inherits, the launch's laid over, then the strips. */
function childEnvironmentView(
  env: Readonly<Record<string, string>>,
  inherited: NodeJS.ProcessEnv,
  envToDelete: readonly string[]
): Record<string, string> {
  const view: Record<string, string> = {}
  for (const [key, value] of Object.entries(inherited)) {
    if (value !== undefined) {
      view[key] = value
    }
  }
  Object.assign(view, env)
  for (const key of envToDelete) {
    delete view[key]
  }
  return view
}

/** How this launch's agent loads the skills for Quirky's own `quirkySkills` (as this chat is
 *  delivered them) and the shared-skill `bundle`; null leaves the chat without either. Never
 *  throws. */
export async function loadAcpVisualsSkill(
  spec: AcpLaunchSpec,
  deps: AcpLaunchVisualsDeps,
  input: {
    sessionId: string
    quirkySkills: NativeChatVisualsSkillLocation | null
    bundle: SharedSkillBundle | null
    version: string | null
    env: Readonly<Record<string, string>>
    envToDelete: readonly string[]
    inherited: NodeJS.ProcessEnv
  }
): Promise<AcpVisualsSkillLaunch | null> {
  const { visualsSkill } = spec
  if (!visualsSkill) {
    return null
  }
  try {
    const skill = await visualsSkill({
      skill: input.quirkySkills,
      bundle: input.bundle,
      version: input.version,
      env: childEnvironmentView(input.env, input.inherited, input.envToDelete)
    })
    if (!skill) {
      deps.logger?.warn(
        `${spec.agent} cannot load skills by path; the chat has no visuals or shared skills`,
        {
          scope: 'nativeChatVisuals.acp',
          sessionId: input.sessionId,
          version: input.version
        }
      )
    }
    return skill
  } catch (error) {
    deps.logger?.warn(`${spec.agent} skills could not be prepared`, {
      scope: 'nativeChatVisuals.acp',
      sessionId: input.sessionId,
      error
    })
    return null
  }
}
