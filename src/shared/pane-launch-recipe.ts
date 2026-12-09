import type { SleepingAgentLaunchConfig } from './agent-session-resume'
import type { TuiAgent } from './tui-agent'

/** A launch recipe for a pane the window was not shown; the reveal otherwise carries it. */
export type PaneLaunchRecipe = {
  tabId: string
  leafId: string
  launchConfig: SleepingAgentLaunchConfig
  launchToken?: string
  launchAgent?: TuiAgent
}
