import type { GlobalSettings } from '../../shared/global-settings-types'
import { resolveTuiAgentLaunchArgs } from '../../shared/tui-agent-launch-defaults'
import { tokenizeStartupCommand } from '../../shared/tui-agent-startup-shell'

/** Use the same grouping rules as terminal launches before the provider filters its owned flags. */
export function structuredAgentConfiguredArgs(
  agent: string,
  settings: Partial<Pick<GlobalSettings, 'agentDefaultArgs'>>
): string[] {
  const parsed = tokenizeStartupCommand(resolveTuiAgentLaunchArgs(agent, settings.agentDefaultArgs))
  if (!parsed.ok) {
    throw new Error(`${agent} Arguments are invalid: ${parsed.error}`)
  }
  return parsed.tokens
}
