import { execLocalPreflightCommandOrThrow } from '../ipc/preflight-command-exec'
import type { AskGateHostKey } from './claude-ask-suppression-gate'

/** The settings fields that decide which binary a managed local Claude launch actually runs. */
export type LocalClaudeHostSettings = {
  agentCmdOverrides?: Partial<Record<string, string>> | null
}

/** Changing any of these changes the answer, so the cached verdict must be discarded with them. */
export const LOCAL_CLAUDE_HOST_SETTINGS_KEYS = ['agentCmdOverrides'] as const

/**
 * Describes the host a managed local Claude launch will run on, with a probe that reaches the same
 * binary that launch will.
 */
export function buildLocalClaudeAskGateHost(settings: LocalClaudeHostSettings): AskGateHostKey {
  const commandOverride = settings.agentCmdOverrides?.claude?.trim()
  return {
    kind: 'local',
    shell: 'posix',
    ...(commandOverride ? { commandOverride } : {}),
    probe: async (argv) => {
      const [command, ...rest] = argv
      const { stdout } = await execLocalPreflightCommandOrThrow(command, [...rest])
      return stdout
    }
  }
}
