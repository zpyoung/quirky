import { join } from 'node:path'
import { normalizeRuntimePathForComparison } from '../../shared/cross-platform-path'
import { isNativeLocalLocation } from '../../shared/execution-host'
import type { GlobalSettings } from '../../shared/global-settings-types'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import type { LegacyAgentSessionAccountHome } from '../../shared/agent-session-account-home'
import { selectedChatAccountHome } from '../../shared/agent-session-launched-account'
import { getClaudeProfileRouter } from '../claude-accounts/claude-profile-installed-router'
import { normalizeClaudeRuntimeSelection } from '../claude-accounts/runtime-selection'
import { normalizeCodexRuntimeSelection } from '../codex-accounts/runtime-selection'
import { hasStoredCodexCredential } from '../codex-accounts/managed-codex-auth-readiness'
import type { CodexRuntimeHomeService } from '../codex-accounts/runtime-home-service'
import { getSystemCodexHomePath } from '../codex/codex-home-paths'
import { hasCustomCodexHomeOverrideForLaunch } from '../codex/codex-real-home-path'
import { readClaudeOAuthCredentials } from '../rate-limits/claude-oauth-credentials'
import { AgentSessionPreSpawnError } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import type { StructuredChatAccountSelection } from '../native-chat/agent-session-wire/structured-chat-account-selection'
import {
  readAntigravityChatLaunchAccount,
  readSelectedAntigravityChatAccountKey
} from '../antigravity/antigravity-session-process'

const samePath = (left: string, right: string) =>
  normalizeRuntimePathForComparison(left) === normalizeRuntimePathForComparison(right)

const signInRequired = () =>
  new AgentSessionPreSpawnError(new Error('The selected chat account has no usable saved login.'), {
    reason: 'notSignedIn'
  })

export function createStructuredChatAccountSelection(input: {
  settings: () => Partial<
    Pick<
      GlobalSettings,
      | 'claudeManagedAccounts'
      | 'activeClaudeManagedAccountId'
      | 'activeClaudeManagedAccountIdsByRuntime'
      | 'codexManagedAccounts'
      | 'activeCodexManagedAccountId'
      | 'activeCodexManagedAccountIdsByRuntime'
    >
  >
  codex: () => CodexRuntimeHomeService | undefined
  launchEnv: (provider: 'claude' | 'codex') => Record<string, string>
  dataDirectory: string
}): StructuredChatAccountSelection {
  const resolve = (record: AgentSessionRecord): LegacyAgentSessionAccountHome | null => {
    if (!isNativeLocalLocation(record.location) || record.peerOf) {
      return null
    }
    const source = selectedChatAccountHome(record)
    if (!source) {
      return null
    }
    if (record.provider === 'claude' && source.variable === 'CLAUDE_CONFIG_DIR') {
      const router = getClaudeProfileRouter()
      if (!router) {
        return null
      }
      const settings = input.settings()
      const accounts = settings.claudeManagedAccounts
      if (!accounts?.some((account) => account.managedAuthRuntime !== 'wsl')) {
        return null
      }
      const system = router.systemDefaultHome()
      if (
        !samePath(source.path, system) &&
        !accounts.some(
          (account) =>
            account.managedAuthRuntime !== 'wsl' &&
            samePath(source.path, router.accountHome(account.id))
        )
      ) {
        return null
      }
      const env = input.launchEnv('claude')
      if (
        (env.CLAUDE_CONFIG_DIR && !samePath(env.CLAUDE_CONFIG_DIR, system)) ||
        env.ANTHROPIC_API_KEY ||
        env.ANTHROPIC_AUTH_TOKEN ||
        env.ANTHROPIC_BASE_URL
      ) {
        return null
      }
      const selected = normalizeClaudeRuntimeSelection(settings).host
      return {
        variable: source.variable,
        path:
          selected && !router.coveredBySystemDefault(selected)
            ? router.accountHome(selected)
            : system
      }
    }
    if (record.provider !== 'codex' || source.variable !== 'CODEX_HOME') {
      return null
    }
    const runtime = input.codex()
    if (!runtime || hasCustomCodexHomeOverrideForLaunch(input.launchEnv('codex'))) {
      return null
    }
    const settings = input.settings()
    const accounts = settings.codexManagedAccounts?.filter(
      (account) => account.managedHomeRuntime !== 'wsl'
    )
    const system = getSystemCodexHomePath()
    if (!accounts?.length) {
      return null
    }
    const trusted = (account: GlobalSettings['codexManagedAccounts'][number]) => {
      const home = runtime.resolveCodexManagedAccountHomeForInactiveFetch(account)
      return home.kind === 'ready' ? home.homePath : null
    }
    if (!samePath(source.path, system)) {
      const saved = accounts.find((account) => samePath(account.managedHomePath, source.path))
      if (!saved || !trusted(saved)) {
        return null
      }
    }
    const selected = normalizeCodexRuntimeSelection(settings).host
    const saved = accounts.find((account) => account.id === selected)
    const path = selected ? saved && trusted(saved) : system
    if (!path) {
      throw signInRequired()
    }
    return { variable: source.variable, path }
  }
  return {
    resolve,
    antigravity: {
      readLaunched: readAntigravityChatLaunchAccount,
      readSelected: () =>
        readSelectedAntigravityChatAccountKey(input.dataDirectory).catch(() => null)
    },
    async validate(record, home) {
      const ready =
        record.provider === 'codex'
          ? hasStoredCodexCredential(join(home.path, 'auth.json'))
          : await (async () => {
              const router = getClaudeProfileRouter()
              if (!router) {
                return false
              }
              const settings = input.settings()
              const selected = normalizeClaudeRuntimeSelection(settings).host
              const system = samePath(home.path, router.systemDefaultHome())
              const login = system
                ? router.systemDefaultLogin()
                : selected && router.accountLogin(selected)
              if (!login) {
                return false
              }
              const configDir = system ? router.userConfigDir() : home.path
              const credential = await readClaudeOAuthCredentials({
                credentialsFileConfigDir: home.path,
                keychainConfigDir: configDir
              })
              return credential.token !== null || credential.hasRefreshableCredentials
            })()
      if (!ready) {
        throw signInRequired()
      }
      const current = resolve(record)
      if (!current || !samePath(current.path, home.path)) {
        throw new AgentSessionPreSpawnError(new Error('The host account selection changed.'), {
          reason: 'accountSwitchInProgress'
        })
      }
    }
  }
}
