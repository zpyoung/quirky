const AMBIENT_HERMES_ENV = [
  'HERMES_YOLO_MODE',
  'HERMES_ACP_AUTO_APPROVE',
  'HERMES_ACCEPT_HOOKS',
  'HERMES_CRON_SESSION',
  'HERMES_SINGLE_QUERY_SESSION',
  'HERMES_SESSION_KEY',
  'HERMES_SESSION_PLATFORM',
  'HERMES_GATEWAY_SESSION',
  'HERMES_INTERACTIVE',
  'HERMES_EXEC_ASK',
  'OPENROUTER_API_KEY',
  'NOUS_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'COPILOT_GITHUB_TOKEN',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_ENTERPRISE_TOKEN',
  'GITHUB_ENTERPRISE_TOKEN',
  'HF_TOKEN',
  'AWS_BEARER_TOKEN_BEDROCK',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AWS_WEB_IDENTITY_TOKEN_FILE',
  'AWS_PROFILE',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'VERTEX_CREDENTIALS_PATH',
  'AZURE_ANTHROPIC_KEY',
  'AZURE_CLIENT_SECRET',
  'AZURE_CLIENT_CERTIFICATE_PATH',
  'AZURE_FEDERATED_TOKEN_FILE'
] as const

const PROVIDER_KEY = /(?:^|_)API_(?:KEYS?|TOKEN)$/u

// The pinned profile may load its own keys; the app's inherited environment must not supply them.
export function scrubHermesAcpEnvironment(
  env: Record<string, string>,
  inherited: NodeJS.ProcessEnv
): string[] {
  const removed = new Set<string>(AMBIENT_HERMES_ENV)
  for (const source of [env, inherited]) {
    for (const key of Object.keys(source)) {
      if (PROVIDER_KEY.test(key)) {
        removed.add(key)
      }
    }
  }
  for (const key of removed) {
    delete env[key]
  }
  return [...removed]
}
