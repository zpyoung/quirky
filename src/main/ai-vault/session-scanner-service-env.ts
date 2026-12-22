/**
 * Environments for the AI Vault service children.
 *
 * Deliberately allowlists, never `...process.env` (the plugin worker takes the
 * same stance): an ambient NODE_OPTIONS would override the Node heap cap or
 * `--require` code straight into the child.
 * Shell-exported secrets have no business in a transcript reader either.
 */
import { isBunCompiledExecutable } from '../../shared/bun-compiled-executable'

// What Node and libuv need to start and resolve a home, temp dir and locale.
// Exported for sibling plain-node forks.
export const RUNTIME_ENV_ALLOWLIST = [
  'PATH',
  'HOME',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'TMPDIR',
  'TEMP',
  'TMP'
] as const

// Why: the desktop child resolves agent roots from its own environment, so
// dropping one hides every session of a user who relocated that agent's home.
const AGENT_ROOT_ENV_ALLOWLIST = [
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'CLINE_SESSION_DATA_DIR',
  'COPILOT_HOME',
  'DEVIN_HOME',
  'GROK_HOME',
  'HERMES_HOME',
  'KIMI_CODE_HOME',
  'KIRO_HOME',
  'OMP_CODING_AGENT_DIR',
  'OMP_PROFILE',
  'OPENCLAW_STATE_DIR',
  'OPENCODE_DB',
  'PI_CODING_AGENT_DIR',
  'PI_CONFIG_DIR',
  'PI_PROFILE',
  'PRIME_AGENT_CODING_AGENT_DIR',
  'PRIME_AGENT_CODING_AGENT_SESSION_DIR',
  'PRIME_AGENT_SESSION_DIR',
  // Why: OpenCode and migrated OMP session stores use the XDG data dir,
  // so this one is an agent root here rather than generic runtime state.
  'XDG_DATA_HOME'
] as const

export function pickAllowedEnv(
  keys: readonly string[],
  baseEnv: NodeJS.ProcessEnv
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const key of keys) {
    const value = baseEnv[key]
    if (value !== undefined) {
      env[key] = value
    }
  }
  return env
}

/** Desktop: forked from the Electron binary, so it also needs run-as-node. */
export function buildAiVaultServiceEnv(
  baseEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const env = pickAllowedEnv([...RUNTIME_ENV_ALLOWLIST, ...AGENT_ROOT_ENV_ALLOWLIST], baseEnv)
  if (isBunCompiledExecutable()) {
    env.BUN_BE_BUN = '1'
  } else {
    env.ELECTRON_RUN_AS_NODE = '1'
  }
  return env
}

/** Relay: home comes from init; OpenCode also supports host-side data overrides. */
export function buildRelayAiVaultServiceEnv(
  baseEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  return pickAllowedEnv(
    [...RUNTIME_ENV_ALLOWLIST, 'XDG_DATA_HOME', 'OPENCODE_DB', 'KIRO_HOME', 'HERMES_HOME'],
    baseEnv
  )
}
