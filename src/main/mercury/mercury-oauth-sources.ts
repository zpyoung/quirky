// Host account discovery and credential borrowing from Quirky's existing Codex, Grok CLI,
// Qwen CLI, and Hermes CLI auth files without mutating or leaking external logins.

import { readFileSync, readdirSync } from 'node:fs'
import { asRecord } from './mercury-provider-wire'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import type { MercuryAccount, MercuryProvider } from '../../shared/mercury-connections'
import { getCodexAccountHomes } from '../codex/codex-account-home-discovery'
import { getSystemCodexHomePath } from '../codex/codex-home-paths'
import { readCodexAuthIdentity } from '../codex-accounts/codex-auth-identity'
import { assertOwnedHostCodexManagedHomePath } from '../codex-accounts/host-codex-managed-home-ownership'
import {
  isGrokAccessTokenFresh,
  readGrokAuthSession,
  type GrokAuthReadResult
} from '../rate-limits/grok-auth'
import { qwenHomeConfigDir } from '../qwen-code/qwen-config-dir'
import { resolveQwenCliToken } from './mercury-oauth-refresh'
import {
  NOUS_PORTAL_ORIGIN,
  assertTrustedNousInferenceUrl,
  jwtExpiryUnix,
  type MercuryFetch
} from './mercury-upstream'

const CODEX_MANAGED_PREFIX = 'codex-managed:'
const CODEX_CLI_ACCOUNT_ID = 'codex-cli:default'
const GROK_CLI_ACCOUNT_ID = 'grok-cli:default'
const QWEN_CLI_ACCOUNT_ID = 'qwen-cli:default'
const HERMES_CLI_PREFIX = 'hermes-cli:'
const MAX_AUTH_FILE_BYTES = 1024 * 1024

export type HostAccountCredential = {
  accessToken: string
  inferenceBaseUrl?: string
  codexAccountId?: string | null
}

export type HostSourcesContext = {
  root: string
  fetch: MercuryFetch
  nowMs: () => number
  env: Record<string, string | undefined>
  codexManagedHomes?: () => string[]
  systemCodexHome?: () => string | null
  readGrokAuth?: () => GrokAuthReadResult
  qwenCredsPath?: () => string | null
  hermesAuthPath?: () => string | null
}

function readJsonFileSafe(path: string): Record<string, unknown> | null {
  try {
    const raw = readFileSync(path, 'utf8')
    if (Buffer.byteLength(raw, 'utf8') > MAX_AUTH_FILE_BYTES) {
      return null
    }
    return asRecord(JSON.parse(raw))
  } catch {
    return null
  }
}

function codexManagedHomeList(ctx: HostSourcesContext): string[] {
  if (ctx.codexManagedHomes) {
    return ctx.codexManagedHomes()
  }
  const seen = new Set<string>()
  const homes: string[] = []
  const pushHome = (candidate: string): void => {
    const resolved = resolve(candidate)
    if (!seen.has(resolved)) {
      seen.add(resolved)
      homes.push(candidate)
    }
  }
  for (const home of getCodexAccountHomes()) {
    pushHome(home)
  }
  const siblingRoot = join(dirname(ctx.root), 'codex-accounts')
  const systemHome = getSystemCodexHomePath()
  try {
    for (const entry of readdirSync(siblingRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue
      }
      const home = join(siblingRoot, entry.name, 'home')
      try {
        pushHome(
          assertOwnedHostCodexManagedHomePath({
            candidatePath: home,
            managedAccountsRoot: siblingRoot,
            systemCodexHomePath: systemHome,
            expectedAccountId: entry.name
          })
        )
      } catch {
        // skip untrusted directory
      }
    }
  } catch {
    // sibling codex-accounts absent
  }
  return homes
}

function systemCodexHomePath(ctx: HostSourcesContext): string | null {
  if (ctx.systemCodexHome) {
    return ctx.systemCodexHome()
  }
  const override = ctx.env.CODEX_HOME?.trim()
  return override || getSystemCodexHomePath()
}

function qwenCredentialsFilePath(ctx: HostSourcesContext): string | null {
  if (ctx.qwenCredsPath) {
    return ctx.qwenCredsPath()
  }
  return join(qwenHomeConfigDir(ctx.env, homedir()), 'oauth_creds.json')
}

function hermesAuthFilePath(ctx: HostSourcesContext): string | null {
  if (ctx.hermesAuthPath) {
    return ctx.hermesAuthPath()
  }
  const home = ctx.env.HERMES_HOME?.trim() || join(homedir(), '.hermes')
  return join(home, 'auth.json')
}

function readCodexHomeToken(authPath: string): {
  accessToken: string
  accountId: string | null
  labelSuffix: string | null
  exp: number | null
} | null {
  let raw: string
  try {
    raw = readFileSync(authPath, 'utf8')
  } catch {
    return null
  }
  let parsed: Record<string, unknown> | null
  try {
    parsed = asRecord(JSON.parse(raw))
  } catch {
    return null
  }
  if (!parsed) {
    return null
  }
  const apiKey = parsed.OPENAI_API_KEY
  if (typeof apiKey === 'string' && apiKey.trim() !== '') {
    return null
  }
  const tokens = asRecord(parsed.tokens)
  const accessToken =
    typeof tokens?.access_token === 'string' && tokens.access_token.trim()
      ? tokens.access_token.trim()
      : null
  if (!accessToken) {
    return null
  }
  const identity = readCodexAuthIdentity(raw)
  const tokenAccountId =
    typeof tokens?.account_id === 'string' && tokens.account_id.trim()
      ? tokens.account_id.trim()
      : null
  const label = identity?.email
    ? identity.workspaceLabel
      ? `${identity.email} (${identity.workspaceLabel})`
      : identity.email
    : null
  const rawExp = tokens?.expires_at
  const exp =
    typeof rawExp === 'number' && Number.isFinite(rawExp)
      ? rawExp > 1_000_000_000_000
        ? Math.floor(rawExp / 1000)
        : rawExp
      : jwtExpiryUnix(accessToken)
  return {
    accessToken,
    accountId: identity?.providerAccountId ?? tokenAccountId,
    labelSuffix: label,
    exp
  }
}

function parseHermesExpiresAt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1_000_000_000_000 ? Math.floor(value / 1000) : value
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null
  }
  return null
}

function readHermesProviderState(
  provider: MercuryProvider,
  ctx: HostSourcesContext
): { accessToken: string; inferenceBaseUrl?: string } | null {
  const path = hermesAuthFilePath(ctx)
  if (!path) {
    return null
  }
  const root = readJsonFileSafe(path)
  const providers = asRecord(root?.providers)
  const state = asRecord(providers?.[provider])
  if (!state) {
    return null
  }
  const nowSec = Math.floor(ctx.nowMs() / 1000)
  if (provider === 'nous') {
    const portalBase =
      typeof state.portal_base_url === 'string'
        ? state.portal_base_url.trim().replace(/\/+$/, '')
        : null
    if (portalBase && portalBase !== NOUS_PORTAL_ORIGIN) {
      return null
    }
    const scope = typeof state.scope === 'string' ? state.scope : ''
    if (!scope.split(/\s+/).includes('inference:invoke')) {
      return null
    }
    if (typeof state.inference_base_url !== 'string') {
      return null
    }
    let inferenceBaseUrl: string
    try {
      inferenceBaseUrl = assertTrustedNousInferenceUrl(state.inference_base_url)
    } catch {
      return null
    }
    const exp = parseHermesExpiresAt(state.expires_at)
    if (exp === null || exp <= nowSec + 60) {
      return null
    }
    const accessToken =
      typeof state.access_token === 'string' && state.access_token.trim()
        ? state.access_token.trim()
        : null
    return accessToken ? { accessToken, inferenceBaseUrl } : null
  }

  const nestedTokens = asRecord(state.tokens)
  const tokenRecord = nestedTokens ?? state
  const accessToken =
    typeof tokenRecord.access_token === 'string' && tokenRecord.access_token.trim()
      ? tokenRecord.access_token.trim()
      : null
  if (!accessToken) {
    return null
  }
  const exp = parseHermesExpiresAt(tokenRecord.expires_at) ?? jwtExpiryUnix(accessToken)
  if (exp !== null && exp <= nowSec + 120) {
    return null
  }
  return { accessToken }
}

export function discoverHostAccounts(
  provider: MercuryProvider,
  ctx: HostSourcesContext
): MercuryAccount[] {
  const accounts: MercuryAccount[] = []
  if (provider === 'openai-codex') {
    for (const home of codexManagedHomeList(ctx)) {
      const info = readCodexHomeToken(join(home, 'auth.json'))
      if (!info) {
        continue
      }
      const dirId = basename(dirname(home))
      if (!dirId) {
        continue
      }
      accounts.push({
        id: `${CODEX_MANAGED_PREFIX}${dirId}`,
        label: info.labelSuffix ?? 'Codex account'
      })
    }
    const systemHome = systemCodexHomePath(ctx)
    if (systemHome) {
      const info = readCodexHomeToken(join(systemHome, 'auth.json'))
      if (info) {
        accounts.push({
          id: CODEX_CLI_ACCOUNT_ID,
          label: info.labelSuffix ? `${info.labelSuffix} (Codex CLI)` : 'Codex CLI'
        })
      }
    }
  } else if (provider === 'qwen-oauth') {
    const qwenPath = qwenCredentialsFilePath(ctx)
    const creds = qwenPath ? readJsonFileSafe(qwenPath) : null
    const hasAccess = typeof creds?.access_token === 'string' && creds.access_token.trim() !== ''
    const hasRefresh = typeof creds?.refresh_token === 'string' && creds.refresh_token.trim() !== ''
    if (hasAccess || hasRefresh) {
      accounts.push({ id: QWEN_CLI_ACCOUNT_ID, label: 'Qwen CLI' })
    }
  } else if (provider === 'xai-oauth') {
    const grokResult = ctx.readGrokAuth ? ctx.readGrokAuth() : readGrokAuthSession()
    if (grokResult.status === 'ok') {
      accounts.push({
        id: GROK_CLI_ACCOUNT_ID,
        label: grokResult.session.email ? `${grokResult.session.email} (Grok CLI)` : 'Grok CLI'
      })
    }
  }

  if (
    provider === 'openai-codex' ||
    provider === 'nous' ||
    provider === 'minimax-oauth' ||
    provider === 'qwen-oauth' ||
    provider === 'xai-oauth'
  ) {
    if (readHermesProviderState(provider, ctx)) {
      accounts.push({
        id: `${HERMES_CLI_PREFIX}${provider}`,
        label: 'Hermes CLI'
      })
    }
  }
  return accounts
}

export async function resolveHostAccountCredential(
  provider: MercuryProvider,
  accountId: string,
  ctx: HostSourcesContext
): Promise<HostAccountCredential | null> {
  if (accountId === `${HERMES_CLI_PREFIX}${provider}`) {
    const state = readHermesProviderState(provider, ctx)
    if (!state) {
      throw new Error('The Hermes CLI sign-in has expired or is missing.')
    }
    return state
  }

  if (provider === 'openai-codex') {
    const nowSec = Math.floor(ctx.nowMs() / 1000)
    if (accountId.startsWith(CODEX_MANAGED_PREFIX)) {
      const targetId = accountId.slice(CODEX_MANAGED_PREFIX.length)
      const home = codexManagedHomeList(ctx).find(
        (candidate) => basename(dirname(candidate)) === targetId
      )
      const info = home ? readCodexHomeToken(join(home, 'auth.json')) : null
      if (!info) {
        throw new Error('This Codex account is no longer signed in.')
      }
      if (info.exp !== null && info.exp <= nowSec + 60) {
        throw new Error('This Codex account sign-in expired. Renew it in Codex or sign in again.')
      }
      return { accessToken: info.accessToken, codexAccountId: info.accountId }
    }
    if (accountId === CODEX_CLI_ACCOUNT_ID) {
      const systemHome = systemCodexHomePath(ctx)
      const info = systemHome ? readCodexHomeToken(join(systemHome, 'auth.json')) : null
      if (!info) {
        throw new Error('Codex CLI is not signed in.')
      }
      if (info.exp !== null && info.exp <= nowSec + 60) {
        throw new Error('Codex CLI sign-in expired. Run `codex login` or sign in here.')
      }
      return { accessToken: info.accessToken, codexAccountId: info.accountId }
    }
  }

  if (provider === 'xai-oauth' && accountId === GROK_CLI_ACCOUNT_ID) {
    const grokResult = ctx.readGrokAuth ? ctx.readGrokAuth() : readGrokAuthSession()
    if (grokResult.status === 'missing') {
      throw new Error('Not signed in to Grok CLI.')
    }
    if (grokResult.status === 'error') {
      throw new Error(grokResult.error)
    }
    if (!isGrokAccessTokenFresh(grokResult.session)) {
      throw new Error('Grok CLI sign-in expired. Run `grok` or sign in with xAI here.')
    }
    return { accessToken: grokResult.session.accessToken }
  }

  if (provider === 'qwen-oauth' && accountId === QWEN_CLI_ACCOUNT_ID) {
    return {
      accessToken: await resolveQwenCliToken(qwenCredentialsFilePath(ctx), ctx.fetch, ctx.nowMs)
    }
  }

  return null
}
