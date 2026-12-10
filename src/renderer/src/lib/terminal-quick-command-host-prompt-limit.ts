import type { AppState } from '@/store/types'
import { TERMINAL_QUICK_COMMAND_LAUNCH_OPTIONS_CAPABILITY } from '../../../shared/terminal-quick-command-capabilities'
import { terminalQuickCommandAgentPromptMaxLength } from '../../../shared/terminal-quick-command-prompt-limit'
import { parseExecutionHostId, type ExecutionHostId } from '../../../shared/execution-host'
import { lastVerifiedRuntimeStatus } from '../../../shared/runtime-host-status'

export function terminalQuickCommandHostSupportsLaunchOptions(
  state: Pick<AppState, 'runtimeStatusByEnvironmentId'>,
  hostId: ExecutionHostId | null
): boolean {
  const host = parseExecutionHostId(hostId)
  return (
    host?.kind !== 'runtime' ||
    lastVerifiedRuntimeStatus(
      state.runtimeStatusByEnvironmentId.get(host.environmentId)
    )?.capabilities?.includes(TERMINAL_QUICK_COMMAND_LAUNCH_OPTIONS_CAPABILITY) === true
  )
}

/** An older host's agent-prompt character cap, read from its live status; `null` for none. */
export function getTerminalQuickCommandHostPromptMaxLength(
  state: Pick<AppState, 'runtimeStatusByEnvironmentId'>,
  hostId: ExecutionHostId
): number | null {
  const parsed = parseExecutionHostId(hostId)
  if (!parsed || parsed.kind !== 'runtime') {
    return null
  }
  return terminalQuickCommandAgentPromptMaxLength(
    lastVerifiedRuntimeStatus(state.runtimeStatusByEnvironmentId.get(parsed.environmentId))
      ?.capabilities
  )
}
