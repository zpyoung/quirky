import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../shared/claude-profile-routing'

export const CLAUDE_AUTH_ENV_VARS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'AWS_BEARER_TOKEN_BEDROCK'
] as const

export type ClaudeEnvPatch = {
  [CLAUDE_PROFILE_POINTER_ENV]?: string
  [CLAUDE_INJECTED_CONFIG_DIR_ENV]?: string
  [CLAUDE_USER_CONFIG_DIR_ENV]?: string
  CLAUDE_CONFIG_DIR?: string
  ANTHROPIC_CUSTOM_HEADERS?: string
}

export function applyClaudeEnvPatch(
  baseEnv: Record<string, string>,
  patch: ClaudeEnvPatch,
  options?: { stripAuthEnv?: boolean }
): Record<string, string>
export function applyClaudeEnvPatch(
  baseEnv: Record<string, string | undefined>,
  patch: ClaudeEnvPatch,
  options?: { stripAuthEnv?: boolean }
): Record<string, string | undefined>
export function applyClaudeEnvPatch(
  baseEnv: Record<string, string | undefined>,
  patch: ClaudeEnvPatch,
  options?: { stripAuthEnv?: boolean }
): Record<string, string | undefined> {
  if (options?.stripAuthEnv) {
    for (const key of CLAUDE_AUTH_ENV_VARS) {
      delete baseEnv[key]
    }
    for (const key of Object.keys(baseEnv)) {
      if (key === 'ANTHROPIC_CUSTOM_HEADERS' && isAuthLikeCustomHeaders(baseEnv[key])) {
        delete baseEnv[key]
      }
    }
  }

  for (const key of [
    CLAUDE_PROFILE_POINTER_ENV,
    CLAUDE_INJECTED_CONFIG_DIR_ENV,
    CLAUDE_USER_CONFIG_DIR_ENV
  ] as const) {
    const value = patch[key]
    if (value) {
      baseEnv[key] = value
    }
  }
  if (patch.CLAUDE_CONFIG_DIR) {
    baseEnv.CLAUDE_CONFIG_DIR = patch.CLAUDE_CONFIG_DIR
  }
  if (patch.ANTHROPIC_CUSTOM_HEADERS !== undefined) {
    baseEnv.ANTHROPIC_CUSTOM_HEADERS = patch.ANTHROPIC_CUSTOM_HEADERS
  }

  return baseEnv
}

function isAuthLikeCustomHeaders(value: string | undefined): boolean {
  if (!value) {
    return false
  }
  return /authorization|x-api-key|api-key|bearer/i.test(value)
}
