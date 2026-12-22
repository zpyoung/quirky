const SIBLING_APP_HOOK_COMMAND =
  /\/\.orca\/agent-hooks\/|\/orca(?:-dev)?\/agent-hooks\/|ORCA_AGENT_HOOK_ROOT|orca-agent-hook-form/i

/**
 * Whether a hook command was installed by Orca Dev, which runs beside Quirky and writes the same
 * agent config files. Quirky's sweep of stale managed entries must leave these alone.
 */
export function isSiblingAppHookCommand(command: string): boolean {
  return SIBLING_APP_HOOK_COMMAND.test(command)
}
