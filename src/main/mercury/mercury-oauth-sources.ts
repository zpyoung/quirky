// Host account discovery and credential borrowing from Quirky's existing Codex, Grok CLI,
// Qwen CLI, and Hermes CLI auth files without mutating or leaking external logins.

import { readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import {
  MAX_AUTH_FILE_BYTES,
  DIGEST_RE,
  type HostBindingEntry,
  normalizeClaim,
  writeHostBindings,
  readHostBindings,
  readCodexHomeToken,
  grokSessionIdentityDigest,
  extractQwenIdentity,
  parseHermesExpiresAt,
  hermesProviderIdentity
} from './mercury-host-identity'
import type { MercuryAccount, MercuryProvider } from '../../shared/mercury-connections'
import { getCodexAccountHomes } from '../codex/codex-account-home-discovery'
import { getSystemCodexHomePath } from '../codex/codex-home-paths'
import { assertOwnedHostCodexManagedHomePath } from '../codex-accounts/host-codex-managed-home-ownership'
import {
  isGrokAccessTokenFresh,
  readGrokAuthSession,
  type GrokAuthReadResult
} from '../rate-limits/grok-auth'
import { qwenHomeConfigDir } from '../qwen-code/qwen-config-dir'
import { resolveQwenCliToken } from './mercury-oauth-refresh'
import { asRecord } from './mercury-provider-wire'
import {
  NOUS_PORTAL_ORIGIN,
  assertTrustedNousInferenceUrl,
  jwtExpiryUnix,
  type MercuryFetch
} from './mercury-upstream'

const CODEX_MANAGED_PREFIX = 'codex-managed:'
const CODEX_CLI_PREFIX = 'codex-cli:'
const GROK_CLI_PREFIX = 'grok-cli:'
const QWEN_CLI_PREFIX = 'qwen-cli:'
const HERMES_CLI_PREFIX = 'hermes-cli:'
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

function readHermesProviderState(
  provider: MercuryProvider,
  ctx: HostSourcesContext
): {
  accessToken: string
  inferenceBaseUrl?: string
  codexAccountId?: string | null
  identityDigest: string
} | null {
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
    const accessToken = normalizeClaim(state.access_token)
    if (!accessToken) {
      return null
    }
    const { digest } = hermesProviderIdentity(provider, state, state, accessToken, inferenceBaseUrl)
    return { accessToken, inferenceBaseUrl, identityDigest: digest }
  }

  const nestedTokens = asRecord(state.tokens)
  const tokenRecord = nestedTokens ?? state
  const accessToken = normalizeClaim(tokenRecord.access_token)
  if (!accessToken) {
    return null
  }
  const exp = parseHermesExpiresAt(tokenRecord.expires_at) ?? jwtExpiryUnix(accessToken)
  if (exp !== null && exp <= nowSec + 120) {
    return null
  }
  const { digest, codexAccountId } = hermesProviderIdentity(
    provider,
    state,
    tokenRecord,
    accessToken
  )
  return {
    accessToken,
    ...(codexAccountId !== undefined ? { codexAccountId } : {}),
    identityDigest: digest
  }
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
        id: `${CODEX_MANAGED_PREFIX}${dirId}:${info.identityDigest}`,
        label: info.labelSuffix ?? 'Codex account'
      })
    }
    const systemHome = systemCodexHomePath(ctx)
    if (systemHome) {
      const info = readCodexHomeToken(join(systemHome, 'auth.json'))
      if (info) {
        accounts.push({
          id: `${CODEX_CLI_PREFIX}${info.identityDigest}`,
          label: info.labelSuffix ? `${info.labelSuffix} (Codex CLI)` : 'Codex CLI'
        })
      }
    }
  } else if (provider === 'qwen-oauth') {
    const qwenPath = qwenCredentialsFilePath(ctx)
    const creds = qwenPath ? readJsonFileSafe(qwenPath) : null
    const identity = creds ? extractQwenIdentity(creds) : null
    if (identity) {
      let accountId = `${QWEN_CLI_PREFIX}${identity.digest}`
      if (identity.mode === 'refresh') {
        const existing = readHostBindings(ctx.root).bindings.find(
          (item) => item.provider === 'qwen-oauth' && item.currentDigest === identity.digest
        )
        if (existing) {
          accountId = existing.accountId
        }
      }
      accounts.push({ id: accountId, label: 'Qwen CLI' })
    }
  } else if (provider === 'xai-oauth') {
    const grokResult = ctx.readGrokAuth ? ctx.readGrokAuth() : readGrokAuthSession()
    if (grokResult.status === 'ok') {
      accounts.push({
        id: `${GROK_CLI_PREFIX}${grokSessionIdentityDigest(grokResult.session)}`,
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
    const hermesState = readHermesProviderState(provider, ctx)
    if (hermesState) {
      accounts.push({
        id: `${HERMES_CLI_PREFIX}${provider}:${hermesState.identityDigest}`,
        label: 'Hermes CLI'
      })
    }
  }
  return accounts
}

export function disconnectHostAccountBinding(
  provider: MercuryProvider,
  accountId: string,
  ctx: HostSourcesContext
): void {
  if (provider !== 'qwen-oauth' || !accountId.startsWith(QWEN_CLI_PREFIX)) {
    return
  }
  const file = readHostBindings(ctx.root)
  const remaining = file.bindings.filter(
    (entry) => !(entry.provider === 'qwen-oauth' && entry.accountId === accountId)
  )
  if (remaining.length !== file.bindings.length) {
    writeHostBindings(ctx.root, { version: 1, bindings: remaining })
  }
}

export async function resolveHostAccountCredential(
  provider: MercuryProvider,
  accountId: string,
  ctx: HostSourcesContext
): Promise<HostAccountCredential | null> {
  const hermesLegacyId = `${HERMES_CLI_PREFIX}${provider}`
  const hermesPrefix = `${hermesLegacyId}:`
  if (accountId === hermesLegacyId || accountId.startsWith(hermesPrefix)) {
    if (accountId === hermesLegacyId) {
      throw new Error(
        'The Hermes CLI sign-in binding is invalid or outdated. Reconnect in settings.'
      )
    }
    const expectedDigest = accountId.slice(hermesPrefix.length)
    if (!DIGEST_RE.test(expectedDigest)) {
      throw new Error(
        'The Hermes CLI sign-in binding is invalid or outdated. Reconnect in settings.'
      )
    }
    const state = readHermesProviderState(provider, ctx)
    if (!state) {
      throw new Error('The Hermes CLI sign-in has expired or is missing.')
    }
    if (state.identityDigest !== expectedDigest) {
      throw new Error(
        'The Hermes CLI sign-in changed to a different account. Reconnect in settings.'
      )
    }
    return {
      accessToken: state.accessToken,
      ...(state.inferenceBaseUrl ? { inferenceBaseUrl: state.inferenceBaseUrl } : {}),
      ...(state.codexAccountId !== undefined ? { codexAccountId: state.codexAccountId } : {})
    }
  }

  if (provider === 'openai-codex') {
    const nowSec = Math.floor(ctx.nowMs() / 1000)
    if (accountId.startsWith(CODEX_MANAGED_PREFIX)) {
      const suffix = accountId.slice(CODEX_MANAGED_PREFIX.length)
      const sep = suffix.lastIndexOf(':')
      if (sep <= 0) {
        throw new Error(
          'This Codex account binding is invalid or outdated. Reconnect the account in settings.'
        )
      }
      const targetId = suffix.slice(0, sep)
      const expectedDigest = suffix.slice(sep + 1)
      if (!DIGEST_RE.test(expectedDigest)) {
        throw new Error(
          'This Codex account binding is invalid or outdated. Reconnect the account in settings.'
        )
      }
      const home = codexManagedHomeList(ctx).find(
        (candidate) => basename(dirname(candidate)) === targetId
      )
      const info = home ? readCodexHomeToken(join(home, 'auth.json')) : null
      if (!info) {
        throw new Error('This Codex account is no longer signed in.')
      }
      if (info.identityDigest !== expectedDigest) {
        throw new Error('This Codex account sign-in changed. Reconnect the account in settings.')
      }
      if (info.exp !== null && info.exp <= nowSec + 60) {
        throw new Error('This Codex account sign-in expired. Renew it in Codex or sign in again.')
      }
      return { accessToken: info.accessToken, codexAccountId: info.accountId }
    }
    if (accountId.startsWith(CODEX_CLI_PREFIX)) {
      const expectedDigest = accountId.slice(CODEX_CLI_PREFIX.length)
      if (!DIGEST_RE.test(expectedDigest)) {
        throw new Error('Codex CLI sign-in binding is invalid or outdated. Reconnect in settings.')
      }
      const systemHome = systemCodexHomePath(ctx)
      const info = systemHome ? readCodexHomeToken(join(systemHome, 'auth.json')) : null
      if (!info) {
        throw new Error('Codex CLI is not signed in.')
      }
      if (info.identityDigest !== expectedDigest) {
        throw new Error('Codex CLI sign-in changed to a different account. Reconnect in settings.')
      }
      if (info.exp !== null && info.exp <= nowSec + 60) {
        throw new Error('Codex CLI sign-in expired. Run `codex login` or sign in here.')
      }
      return { accessToken: info.accessToken, codexAccountId: info.accountId }
    }
  }

  if (provider === 'xai-oauth' && accountId.startsWith(GROK_CLI_PREFIX)) {
    const expectedDigest = accountId.slice(GROK_CLI_PREFIX.length)
    if (!DIGEST_RE.test(expectedDigest)) {
      throw new Error('Grok CLI sign-in binding is invalid or outdated. Reconnect in settings.')
    }
    const grokResult = ctx.readGrokAuth ? ctx.readGrokAuth() : readGrokAuthSession()
    if (grokResult.status === 'missing') {
      throw new Error('Not signed in to Grok CLI.')
    }
    if (grokResult.status === 'error') {
      throw new Error(grokResult.error)
    }
    if (grokSessionIdentityDigest(grokResult.session) !== expectedDigest) {
      throw new Error('Grok CLI sign-in changed to a different account. Reconnect in settings.')
    }
    if (!isGrokAccessTokenFresh(grokResult.session)) {
      throw new Error('Grok CLI sign-in expired. Run `grok` or sign in with xAI here.')
    }
    return { accessToken: grokResult.session.accessToken }
  }

  if (provider === 'qwen-oauth' && accountId.startsWith(QWEN_CLI_PREFIX)) {
    const expectedDigest = accountId.slice(QWEN_CLI_PREFIX.length)
    if (!DIGEST_RE.test(expectedDigest)) {
      throw new Error('Qwen CLI sign-in binding is invalid or outdated. Reconnect in settings.')
    }
    return {
      accessToken: await resolveQwenCliToken(qwenCredentialsFilePath(ctx), ctx.fetch, ctx.nowMs, {
        verifyCreds: (creds) => {
          const identity = extractQwenIdentity(creds)
          if (!identity) {
            throw new Error('Sign in with the Qwen CLI first (run `qwen` in the terminal).')
          }
          const binding = readHostBindings(ctx.root).bindings.find(
            (entry) => entry.provider === 'qwen-oauth' && entry.accountId === accountId
          )
          if (binding) {
            if (identity.mode !== 'refresh' || identity.digest !== binding.currentDigest) {
              throw new Error(
                'Qwen CLI sign-in changed to a different account. Reconnect in settings.'
              )
            }
            return
          }
          if (identity.digest !== expectedDigest) {
            throw new Error(
              'Qwen CLI sign-in changed to a different account. Reconnect in settings.'
            )
          }
        },
        onRefreshed: (previousCreds, updatedCreds) => {
          const prevId = extractQwenIdentity(previousCreds)
          const nextId = extractQwenIdentity(updatedCreds)
          if (
            prevId?.mode === 'refresh' &&
            nextId?.mode === 'refresh' &&
            prevId.digest !== nextId.digest
          ) {
            const file = readHostBindings(ctx.root)
            const entry: HostBindingEntry = {
              provider: 'qwen-oauth',
              accountId,
              currentDigest: nextId.digest,
              updatedAt: ctx.nowMs()
            }
            writeHostBindings(ctx.root, {
              version: 1,
              bindings: [
                ...file.bindings.filter(
                  (item) => !(item.provider === 'qwen-oauth' && item.accountId === accountId)
                ),
                entry
              ]
            })
          }
        }
      })
    }
  }

  return null
}
