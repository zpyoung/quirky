import { quoteStartupArg } from '../../../src/shared/tui-agent-startup-shell'

/** An `agentCmdOverrides` value that launches the fake agent at `executablePath`. */
export function buildFakeAgentCommandOverride(executablePath: string): string {
  return quoteStartupArg(executablePath)
}
