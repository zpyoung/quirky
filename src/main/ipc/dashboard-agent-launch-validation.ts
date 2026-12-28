import {
  DASHBOARD_MAX_LAUNCH_WORKTREES,
  type DashboardSpawnAgentArgs
} from '../../shared/dashboard-snapshot'
import { isTuiAgent } from '../../shared/tui-agent-config'
import { parseExecutionHostId } from '../../shared/execution-host'
import { PI_BOLT_AGENT_ID } from '../../shared/plugins/pi-bolt-agent-id'

const MAX_ID_LENGTH = 4_096
const MAX_AGENTS_PER_WORKTREE = 64

function isBoundedId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH
}

export function isDashboardSpawnAgentArgs(value: unknown): value is DashboardSpawnAgentArgs {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const args = value as Record<string, unknown>
  // Pi-Bolt rides the chat wire only, and only Quirky's own plugin id: no terminal
  // form, no other plugin engine, and no engine on a terminal launch.
  const isPiBoltChat =
    args.agent === 'chat' && args.engine === PI_BOLT_AGENT_ID && args.surface === undefined
  const isTerminalLaunch =
    isTuiAgent(args.agent) && args.engine === undefined && args.surface === undefined
  return (
    isBoundedId(args.worktreeId) &&
    (isTerminalLaunch || isPiBoltChat) &&
    (args.executionHostId === undefined ||
      (isBoundedId(args.executionHostId) && parseExecutionHostId(args.executionHostId) !== null)) &&
    validLaunchOverrides(args.launchOverrides)
  )
}

function validLaunchOverrides(value: unknown): boolean {
  if (value === undefined) {
    return true
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const fields = Object.entries(value)
  return fields.every(([field, contents]) => {
    if (field === 'model') {
      return (
        contents === undefined ||
        (typeof contents === 'string' &&
          contents.length > 0 &&
          contents.length <= 512 &&
          !contents.includes('\0'))
      )
    }
    if (field !== 'optionValues') {
      return false
    }
    if (contents === undefined) {
      return true
    }
    return (
      contents !== null &&
      typeof contents === 'object' &&
      !Array.isArray(contents) &&
      Object.entries(contents).every(([id, option]) =>
        id === 'fastMode'
          ? typeof option === 'boolean'
          : ['effort', 'serviceTier', 'permissionMode'].includes(id) &&
            typeof option === 'string' &&
            option.length <= 128 &&
            !option.includes('\0')
      )
    )
  })
}

export function isDashboardLaunchOptions(value: unknown): boolean {
  if (value === undefined) {
    return true
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const entries = Object.entries(value as Record<string, unknown>)
  return (
    entries.length <= DASHBOARD_MAX_LAUNCH_WORKTREES &&
    entries.every(
      ([worktreeId, agents]) =>
        isBoundedId(worktreeId) &&
        Array.isArray(agents) &&
        agents.length <= MAX_AGENTS_PER_WORKTREE &&
        agents.every(isTuiAgent)
    )
  )
}

export function isDashboardPiBoltLaunchOptions(value: unknown): boolean {
  if (value === undefined) {
    return true
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const entries = Object.entries(value as Record<string, unknown>)
  return (
    entries.length <= DASHBOARD_MAX_LAUNCH_WORKTREES &&
    entries.every(([worktreeId, launchable]) => isBoundedId(worktreeId) && launchable === true)
  )
}
