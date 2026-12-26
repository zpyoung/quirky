import {
  isClaude,
  launchPermissionChoices,
  terminalLaunchPermissionMode
} from '../agent-launch-picker-permissions'
import type { AgentLaunchOverrides } from '../fork-automation-launch-settings/agent-launch-overrides'
import type { TuiAgent } from '../tui-agent'
import type { LoopAgentBinding } from './loop-agent-plan'

export const FULL_ACCESS = 'full-access'

/** The modes an agent names, from least to most access; most agents name none. */
function namedModes(agent: TuiAgent): string[] {
  return launchPermissionChoices(agent, false, true).map(({ value }) => value)
}

function modeOfArguments(agent: TuiAgent, args: string): string | null {
  const mode = terminalLaunchPermissionMode(agent, args)
  return mode === FULL_ACCESS || namedModes(agent).length > 0 ? mode : null
}

/**
 * The permission mode an agent runs with, or null when it has no name. A loop can switch between its
 * tab and the background, whose launches use different arguments, so both count: the lower one for
 * the agent the person chose, the higher one for an agent that could replace it.
 */
export function launchedPermission(
  agent: TuiAgent,
  launchArguments: { attached: string; detached: string },
  counts: 'lower' | 'higher'
): string | null {
  const modes = namedModes(agent)
  const rank = (mode: string | null): number =>
    mode === null ? -1 : mode === FULL_ACCESS ? Infinity : modes.indexOf(mode)
  const attached = modeOfArguments(agent, launchArguments.attached)
  const detached = modeOfArguments(agent, launchArguments.detached)
  const [lower, higher] =
    rank(attached) <= rank(detached) ? [attached, detached] : [detached, attached]
  return counts === 'lower' ? lower : higher
}

function isSameFamily(agent: TuiAgent, other: TuiAgent): boolean {
  return agent === other || (isClaude(agent) && isClaude(other))
}

/** The mode in which `agent` may do what `main` may; undefined when their modes don't compare. */
export function modeLike(
  main: { agent: TuiAgent; permission: string | null },
  agent: TuiAgent
): string | undefined {
  return isSameFamily(main.agent, agent)
    ? namedModes(agent).find((mode) => mode === main.permission)
    : undefined
}

/** Why an agent may not replace `main`: it could do more, or nothing says whether it could. */
export function permissionProblem(
  main: { agent: TuiAgent; permission: string | null },
  member: { agent: TuiAgent; permission: string | null; chosen: string | undefined }
): 'more-permissions' | 'permissions-unknown' | null {
  const modes = namedModes(member.agent)
  if (member.chosen !== undefined && !modes.includes(member.chosen)) {
    return 'permissions-unknown'
  }
  if (main.permission === FULL_ACCESS) {
    return null
  }
  if (main.permission === null) {
    if (main.agent !== member.agent || modes.length > 0) {
      return 'permissions-unknown'
    }
    return member.permission === null ? null : 'more-permissions'
  }
  if (member.permission === FULL_ACCESS) {
    return 'more-permissions'
  }
  const wanted = member.permission === null ? -1 : modes.indexOf(member.permission)
  if (wanted === -1) {
    return 'permissions-unknown'
  }
  if (isSameFamily(main.agent, member.agent)) {
    const allowed = modes.indexOf(main.permission)
    return allowed === -1 ? 'permissions-unknown' : wanted > allowed ? 'more-permissions' : null
  }
  // only Claude has a mode that can't write
  if (main.permission === 'plan') {
    return 'more-permissions'
  }
  // the same name means different rights in another family, so the person has to pick the mode
  return member.chosen === undefined ? 'permissions-unknown' : null
}

/**
 * The options that start exactly this member. Its mode is always spelled out, because the default is
 * full access for many agents; one without named modes takes none.
 */
export function memberLaunchOverrides(
  { agent, model, effort }: LoopAgentBinding,
  permission: string | null
): AgentLaunchOverrides {
  const optionValues = {
    ...(effort === undefined ? {} : { effort }),
    ...(permission !== null && namedModes(agent).includes(permission)
      ? { permissionMode: permission }
      : {})
  }
  return {
    ...(model === undefined ? {} : { model }),
    ...(Object.keys(optionValues).length > 0 ? { optionValues } : {})
  }
}
