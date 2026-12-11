import { hasReachedAppVersion, isPrereleaseAppVersion } from './app-version'
import type { TuiAgent } from './tui-agent'
import { isPosixStartupShell, type AgentStartupShell } from './tui-agent-startup-shell'

/**
 * What the host saw when it admitted an unattended fresh launch. `observedVersion` is the release of
 * the executable the launch will run, read on this host; absent means it could not be read.
 */
export type StartupUpdateSuppressionRequest = { observedVersion?: string }

type UpdateSuppressionRule = {
  args?: readonly string[]
  env?: Readonly<Record<string, string>>
  /** First stable release whose source honors the setting; a launch without a read at or past it is not admitted. */
  verifiedFrom?: string
}

/**
 * Providers whose update prompt or check is suppressed for an unattended launch, each pinned to
 * provider source that was read. Every other agent keeps its explicit prompt-handling path.
 */
const UPDATE_SUPPRESSION_RULES: Partial<Record<TuiAgent, UpdateSuppressionRule>> = {
  codex: { args: ['-c', 'check_for_update_on_startup=false'], verifiedFrom: '0.153.0' },
  opencode: { env: { OPENCODE_DISABLE_AUTOUPDATE: 'true' } },
  pi: { env: { PI_SKIP_VERSION_CHECK: '1' } }
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const ENV_VALUE = /^[A-Za-z0-9_.-]+$/

export type ResolvedStartupUpdateSuppression = {
  args: readonly string[]
  /** Assignments the command line applies to the agent process alone. */
  envPrefix: string
}

export function startupUpdateSuppressionNeedsObservedVersion(agent: TuiAgent): boolean {
  return UPDATE_SUPPRESSION_RULES[agent]?.verifiedFrom !== undefined
}

/**
 * The launch-only additions that keep a provider from stopping on its own update prompt, or null
 * where the launch is not exactly one the rule was verified for: a custom command, a remote host,
 * a non-POSIX shell for an env rule, or an unread/unverified provider release.
 */
export function resolveStartupUpdateSuppression(input: {
  agent: TuiAgent
  request: StartupUpdateSuppressionRequest | undefined
  hasCommandOverride: boolean
  isRemote: boolean
  shell: AgentStartupShell
}): ResolvedStartupUpdateSuppression | null {
  const rule = UPDATE_SUPPRESSION_RULES[input.agent]
  if (!input.request || !rule || input.hasCommandOverride || input.isRemote) {
    return null
  }
  if (rule.verifiedFrom !== undefined) {
    const observed = input.request.observedVersion
    if (
      !observed ||
      isPrereleaseAppVersion(observed) ||
      !hasReachedAppVersion(observed, rule.verifiedFrom)
    ) {
      return null
    }
  }
  const env = Object.entries(rule.env ?? {})
  if (env.length > 0 && !isPosixStartupShell(input.shell)) {
    return null
  }
  for (const [name, value] of env) {
    if (!ENV_NAME.test(name) || !ENV_VALUE.test(value)) {
      throw new Error(`Update suppression env ${name} is not a plain assignment.`)
    }
  }
  return {
    args: rule.args ?? [],
    envPrefix: env.map(([name, value]) => `${name}=${value} `).join('')
  }
}
