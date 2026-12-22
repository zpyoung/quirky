import { applyClaudeEnvPatch } from '../claude-accounts/environment'
import { CLAUDE_CHILD_SESSION_STAMP_ENV_KEYS } from '../../shared/claude-parent-session-env'
import {
  LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV,
  NATIVE_CHAT_SCRATCH_DIR_ENV
} from '../native-chat/native-chat-visuals-delivery'

function cloneProcessEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined) {
      env[key] = value
    }
  }
  return env
}

function stripEnvKeys(
  env: Record<string, string>,
  keys: readonly string[]
): Record<string, string> {
  for (const key of keys) {
    for (const envKey of Object.keys(env)) {
      if (envKey === key) {
        delete env[envKey]
      }
    }
  }
  return env
}

function stripClaudeChildSessionStamps(env: Record<string, string>): Record<string, string> {
  return stripEnvKeys(env, CLAUDE_CHILD_SESSION_STAMP_ENV_KEYS)
}

export function buildClaudeChildProcessEnv(
  configuredEnv: Record<string, string> = {},
  options: {
    inheritedEnv?: NodeJS.ProcessEnv
    scrubConfiguredChildSessionStamps?: boolean
  } = {}
): Record<string, string> {
  const inheritedEnv = options.inheritedEnv ?? process.env
  const env = applyClaudeEnvPatch(
    cloneProcessEnv(inheritedEnv),
    {},
    {
      stripAuthEnv: true
    }
  )
  // Only the launch names a chat's scratch folder: an inherited one belongs to another chat.
  stripEnvKeys(env, [NATIVE_CHAT_SCRATCH_DIR_ENV, LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV])
  if (options.scrubConfiguredChildSessionStamps) {
    return stripClaudeChildSessionStamps({ ...env, ...configuredEnv })
  }
  stripClaudeChildSessionStamps(env)
  return { ...env, ...configuredEnv }
}
