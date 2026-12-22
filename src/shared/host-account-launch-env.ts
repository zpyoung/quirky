/**
 * The account env a desktop pushes to a host it owns the accounts of. Launches the host starts on
 * its own (CLI, orchestration, automations, structured chats, AI commit text, bare commands) take
 * it, so they run the account this desktop selected for that host, as its own launches there do.
 */
import { z } from 'zod'
import { AgentLaunchAccountEnv } from './agent-launch-account-env'

export const HostAccountLaunchEnvParams = z
  .object({
    /** For a `claude` the host starts directly: the selected account's CLAUDE_CONFIG_DIR. */
    claude: AgentLaunchAccountEnv,
    /** For every other process: the pointer a typed `claude` follows, plus CODEX_HOME. */
    terminal: AgentLaunchAccountEnv
  })
  .strict()

export type HostAccountLaunchEnv = z.infer<typeof HostAccountLaunchEnvParams>

/** The env a process for `agent` takes; `null` is a plain shell. */
export function hostAccountLaunchEnvFor(
  launchEnv: HostAccountLaunchEnv | null,
  agent: string | null | undefined
): Readonly<Record<string, string>> {
  if (!launchEnv) {
    return {}
  }
  return agent === 'claude' ? launchEnv.claude : launchEnv.terminal
}

export function hostAccountsManagedByDesktopMessage(): string {
  return 'Accounts for this host are managed in the Quirky desktop app: Settings → AI Provider Accounts.'
}
