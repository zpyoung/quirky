import { withClaudeProfileTerminalEnv } from '../../../claude-accounts/claude-profile-installed-router'
import type { ClaudeRuntimeAuthPreparation } from '../../../claude-accounts/runtime-auth-service'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_TERMINAL_CONFIG_DIR_ENV
} from '../../../../shared/claude-profile-routing'
import type { PrepareClaudeAuth } from './types'

export function resolvePtyClaudeAccountEnv(input: {
  args: { env?: Record<string, string>; envToDelete?: string[] }
  target: NonNullable<Parameters<PrepareClaudeAuth>[0]>
  auth: ClaudeRuntimeAuthPreparation | null
  pin: boolean
}): { env: Record<string, string> | undefined; auth: ClaudeRuntimeAuthPreparation | null } {
  const { args, auth, target } = input
  let env = args.env
  if (env && Object.hasOwn(env, CLAUDE_TERMINAL_CONFIG_DIR_ENV)) {
    env = { ...env }
    delete env[CLAUDE_TERMINAL_CONFIG_DIR_ENV]
  }
  if (
    !input.pin ||
    process.platform !== 'darwin' ||
    target.runtime !== 'host' ||
    !auth ||
    auth.terminalConfigDir === undefined
  ) {
    return { env: withClaudeProfileTerminalEnv(env, target), auth }
  }
  if (
    args.envToDelete?.some(
      (key) => key === 'CLAUDE_CONFIG_DIR' || key === CLAUDE_TERMINAL_CONFIG_DIR_ENV
    )
  ) {
    throw new Error('The Claude terminal launch cannot remove its pinned configuration.')
  }
  const config = auth.terminalConfigDir
  return {
    env,
    auth: {
      ...auth,
      envPatch: {
        ...auth.envPatch,
        [CLAUDE_PROFILE_POINTER_ENV]: '',
        [CLAUDE_INJECTED_CONFIG_DIR_ENV]: auth.provenance === 'system' ? '' : config,
        [CLAUDE_TERMINAL_CONFIG_DIR_ENV]: config,
        CLAUDE_CONFIG_DIR: config
      }
    }
  }
}
