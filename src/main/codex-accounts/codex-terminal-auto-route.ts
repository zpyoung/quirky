import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { z } from 'zod'
import { isDefinitiveAbsence } from '../../shared/definitive-filesystem-absence'
import type { GlobalSettings } from '../../shared/global-settings-types'
import type { CodexManagedAccount } from '../../shared/managed-account-types'
import { tokenizeStartupCommand } from '../../shared/tui-agent-startup-shell'
import { isTerminalAutoSwitchEnabled } from '../antigravity/native-account-host'
import { hasCustomCodexHomeOverrideForLaunch } from '../codex/codex-real-home-path'
import { isCodexStateDbBackfillPending } from '../codex/codex-state-db'
import { compareSavedAccounts } from '../provider-account-presentation'
import { codexBackendAuthHeadersFromContents } from '../rate-limits/codex-backend-auth'
import { readCodexTerminalQuota } from '../rate-limits/codex-terminal-quota'
import { codexAuthMatchesManagedAccount } from './codex-auth-identity'
import { CodexManagedHomePath } from './codex-managed-home-path'
import { normalizeCodexRuntimeSelection } from './runtime-selection'

const LAUNCH_READ_BUDGET_MS = 2_000
const MAX_AUTH_BYTES = 256 * 1024
const ownedHomes = new CodexManagedHomePath()
const storedAuthSchema = z.object({
  auth_mode: z.literal('chatgpt').optional(),
  OPENAI_API_KEY: z.null().optional(),
  agent_identity: z.null().optional(),
  personal_access_token: z.null().optional(),
  bedrock_api_key: z.null().optional(),
  tokens: z.object({
    account_id: z.string().min(1),
    access_token: z.string().min(1),
    refresh_token: z.string().min(1),
    id_token: z.string().min(1)
  })
})

function readPrivateAuth(path: string): string | null {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    return stat.isFile() &&
      (!process.getuid || stat.uid === process.getuid()) &&
      (stat.mode & 0o077) === 0 &&
      stat.size > 0 &&
      stat.size <= MAX_AUTH_BYTES
      ? readFileSync(fd, 'utf8')
      : null
  } finally {
    closeSync(fd)
  }
}

function readStoredLogin(account: CodexManagedAccount) {
  if (account.managedHomeRuntime === 'wsl' || !account.providerAccountId) {
    return null
  }
  try {
    const home = ownedHomes.assertHostOwnership(account.managedHomePath, account.id)
    const configPath = join(home, 'config.toml')
    let config: string
    try {
      config = readFileSync(configPath, 'utf8')
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        return null
      }
      config = ''
    }
    const settings = parseToml(config)
    if (
      (settings.model_provider !== undefined && settings.model_provider !== 'openai') ||
      (settings.cli_auth_credentials_store !== undefined &&
        settings.cli_auth_credentials_store !== 'file') ||
      settings.model_providers !== undefined ||
      settings.profile !== undefined ||
      settings.openai_base_url !== undefined ||
      settings.chatgpt_base_url !== undefined ||
      settings.forced_chatgpt_workspace_id !== undefined
    ) {
      return null
    }
    const contents = readPrivateAuth(join(home, 'auth.json'))
    if (!contents) {
      return null
    }
    const parsed = storedAuthSchema.safeParse(JSON.parse(contents))
    if (
      !parsed.success ||
      parsed.data.tokens.account_id !== account.providerAccountId ||
      !codexAuthMatchesManagedAccount(contents, account, null)
    ) {
      return null
    }
    const headers = codexBackendAuthHeadersFromContents(contents)
    return headers ? { home, config, contents, headers } : null
  } catch {
    return null
  }
}

function hasProjectCodexConfig(cwd: string): boolean {
  let directory = resolve(cwd)
  for (;;) {
    try {
      lstatSync(join(directory, '.codex', 'config.toml'))
      return true
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        return true
      }
    }
    const parent = dirname(directory)
    if (parent === directory) {
      return false
    }
    directory = parent
  }
}

export type CodexTerminalAutoRoute = { homePath: string; fromAccountId: string }

export async function resolveCodexTerminalAutoRoute(args: {
  command?: string
  launchEnv?: Record<string, string>
  cwd?: string
  selectedHome: string
  getSettings: () => GlobalSettings | undefined
  signal?: AbortSignal
}): Promise<CodexTerminalAutoRoute | null> {
  if (!args.command || !args.cwd || args.signal?.aborted) {
    return null
  }
  const command = tokenizeStartupCommand(args.command, 'posix')
  if (
    !command.ok ||
    command.tokens.length !== 1 ||
    command.tokens[0] !== 'codex' ||
    /[\r\n]/.test(args.command) ||
    hasCustomCodexHomeOverrideForLaunch(args.launchEnv) ||
    ['CODEX_HOME', 'CODEX_API_KEY', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'CODEX_PROFILE'].some(
      (key) => Boolean(args.launchEnv?.[key] || (key !== 'CODEX_HOME' && process.env[key]))
    ) ||
    hasProjectCodexConfig(args.cwd)
  ) {
    return null
  }
  if (!(await isTerminalAutoSwitchEnabled()) || args.signal?.aborted) {
    return null
  }
  const settings = args.getSettings()
  if (!settings) {
    return null
  }
  const activeId = normalizeCodexRuntimeSelection(settings).host
  const active = settings.codexManagedAccounts.find((account) => account.id === activeId)
  if (
    !active ||
    active.managedHomePath !== args.selectedHome ||
    settings.codexManagedAccounts.length < 2
  ) {
    return null
  }
  const source = readStoredLogin(active)
  if (!source) {
    return null
  }
  const budget = AbortSignal.timeout(LAUNCH_READ_BUDGET_MS)
  const signal = args.signal ? AbortSignal.any([budget, args.signal]) : budget
  const reached = await readCodexTerminalQuota(source.headers, signal)
  if (reached?.state !== 'exhausted' || signal.aborted || args.getSettings() !== settings) {
    return null
  }
  for (const account of [...settings.codexManagedAccounts].sort(compareSavedAccounts)) {
    if (signal.aborted || reached.validUntil <= Date.now() || args.getSettings() !== settings) {
      return null
    }
    if (account.id === active.id || account.providerAccountId === active.providerAccountId) {
      continue
    }
    const candidate = readStoredLogin(account)
    if (!candidate || isCodexStateDbBackfillPending(candidate.home)) {
      continue
    }
    const capacity = await readCodexTerminalQuota(candidate.headers, signal)
    if (capacity?.state !== 'available') {
      continue
    }
    const autoSwitchEnabled = await isTerminalAutoSwitchEnabled()
    const currentSource = readStoredLogin(active)
    const currentCandidate = readStoredLogin(account)
    if (
      !signal.aborted &&
      args.getSettings() === settings &&
      autoSwitchEnabled &&
      reached.validUntil > Date.now() &&
      capacity.validUntil > Date.now() &&
      currentSource?.contents === source.contents &&
      currentSource.home === source.home &&
      currentSource.config === source.config &&
      currentCandidate?.contents === candidate.contents &&
      currentCandidate.home === candidate.home &&
      currentCandidate.config === candidate.config &&
      !hasProjectCodexConfig(args.cwd)
    ) {
      return { homePath: account.managedHomePath, fromAccountId: active.id }
    }
    return null
  }
  return null
}
