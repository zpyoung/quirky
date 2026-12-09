import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from './managed-account-types'

export type HostAccountSignInProvider = 'claude' | 'codex'

export type HostAccountSignInPrompt =
  | { provider: 'claude'; url: string }
  | { provider: 'codex'; url: string; userCode: string }

export type HostAccountSignInChannel = {
  signal: AbortSignal
  onPrompt: (prompt: HostAccountSignInPrompt) => void
  nextCode: Promise<string>
}

export type HostAccountSignInState =
  | { phase: 'starting' | 'finishing' | 'cancelled' | 'failed' }
  | { phase: 'waiting'; prompt: HostAccountSignInPrompt }
  | { phase: 'signed-in'; claude: ClaudeRateLimitAccountsState }
  | { phase: 'signed-in'; codex: CodexRateLimitAccountsState }

export function isHostAccountSignInPage(
  provider: HostAccountSignInProvider,
  link: string
): boolean {
  try {
    const url = new URL(link)
    if (url.protocol !== 'https:' || url.username || url.password || url.port) {
      return false
    }
    if (provider === 'codex') {
      return url.hostname === 'auth.openai.com' && url.pathname === '/codex/device'
    }
    if (
      (url.hostname !== 'claude.com' && url.hostname !== 'claude.ai') ||
      (url.pathname !== '/cai/oauth/authorize' && url.pathname !== '/oauth/authorize') ||
      url.searchParams.get('code') !== 'true'
    ) {
      return false
    }
    const redirect = url.searchParams.get('redirect_uri')
    return (
      redirect === 'https://platform.claude.com/oauth/code/callback' ||
      redirect === 'https://console.anthropic.com/oauth/code/callback'
    )
  } catch {
    return false
  }
}
