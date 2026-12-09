import { tuiAgentArgsBypassPermissions } from '../../../../shared/tui-agent-launch-defaults'

/** agy reports PreToolUse(ask_permission) and then auto-approves it when launched with its bypass flag. */
export function isAutoApprovedAntigravityPermission(
  status: { state: string; agentType?: string; toolName?: string } | undefined,
  launch: { launchConfig: { agentArgs?: string }; identity: { agentType?: string } } | undefined
): boolean {
  if (
    status?.state !== 'waiting' ||
    status.agentType !== 'antigravity' ||
    status.toolName !== 'ask_permission' ||
    launch?.identity.agentType !== 'antigravity'
  ) {
    return false
  }
  const args = launch.launchConfig.agentArgs
  return tuiAgentArgsBypassPermissions('antigravity', args, 'posix')
}
