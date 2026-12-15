import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { MercuryProvider } from '../../shared/mercury-connections'
import {
  readCodexAuthIdentity,
  type CodexAuthIdentity
} from '../codex-accounts/codex-auth-identity'
import type { GrokAuthSession } from '../rate-limits/grok-auth'
import { asRecord } from './mercury-provider-wire'
import { jwtExpiryUnix, parseJwtPayload } from './mercury-upstream'

const HOST_BINDINGS_FILE = 'mercury-host-bindings.json'
export const MAX_AUTH_FILE_BYTES = 1024 * 1024
export const DIGEST_RE = /^[0-9a-f]{32}$/

const hostBindingSchema = z.strictObject({
  provider: z.literal('qwen-oauth'),
  accountId: z.string().regex(/^qwen-cli:[0-9a-f]{32}$/),
  currentDigest: z.string().regex(DIGEST_RE),
  updatedAt: z.number()
})
export type HostBindingEntry = z.infer<typeof hostBindingSchema>

const hostBindingsFileSchema = z.strictObject({
  version: z.literal(1),
  bindings: z.array(hostBindingSchema)
})
type HostBindingsFile = z.infer<typeof hostBindingsFileSchema>

function hashIdentity(parts: readonly string[]): string {
  return createHash('sha256')
    .update('mercury-host-identity-v1\0')
    .update(JSON.stringify(parts))
    .digest('hex')
    .slice(0, 32)
}

export function normalizeClaim(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function normalizeEmail(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().toLowerCase() : null
}

export function readHostBindings(root: string): HostBindingsFile {
  let text: string | null = null
  try {
    text = readFileSync(join(root, HOST_BINDINGS_FILE), 'utf8')
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw new Error("Quirky couldn't read its saved Mercury host bindings.")
    }
  }
  if (text === null) {
    return { version: 1, bindings: [] }
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error("Quirky couldn't read its saved Mercury host bindings.")
  }
  const parsed = hostBindingsFileSchema.safeParse(json)
  if (!parsed.success) {
    throw new Error("Quirky couldn't read its saved Mercury host bindings.")
  }
  return parsed.data
}

export function writeHostBindings(root: string, file: HostBindingsFile): void {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const temporary = join(root, `.${HOST_BINDINGS_FILE}.${randomUUID()}`)
  writeFileSync(temporary, JSON.stringify(file), { mode: 0o600 })
  renameSync(temporary, join(root, HOST_BINDINGS_FILE))
}

function codexIdentityDigest(
  tokens: Record<string, unknown> | null,
  accessToken: string,
  identity: CodexAuthIdentity | null
): { digest: string; providerAccountId: string | null; emailLabel: string | null } {
  const idToken = normalizeClaim(tokens?.id_token) ?? normalizeClaim(tokens?.idToken)
  const idPayload = idToken ? parseJwtPayload(idToken) : null
  const idAuth = asRecord(idPayload?.['https://api.openai.com/auth'])
  const accessPayload = parseJwtPayload(accessToken)
  const accessAuth = asRecord(accessPayload?.['https://api.openai.com/auth'])
  const accessProfile = asRecord(accessPayload?.['https://api.openai.com/profile'])
  const tokenAccountId = normalizeClaim(tokens?.account_id) ?? normalizeClaim(tokens?.accountId)

  const providerAccountId =
    identity?.providerAccountId ??
    normalizeClaim(accessAuth?.chatgpt_account_id) ??
    normalizeClaim(accessPayload?.chatgpt_account_id) ??
    tokenAccountId
  const workspaceAccountId =
    identity?.workspaceAccountId ??
    normalizeClaim(accessAuth?.workspace_account_id) ??
    normalizeClaim(accessPayload?.chatgpt_account_id) ??
    tokenAccountId
  const userId =
    normalizeClaim(idAuth?.chatgpt_user_id) ??
    normalizeClaim(idAuth?.user_id) ??
    normalizeClaim(idPayload?.sub) ??
    normalizeClaim(accessAuth?.chatgpt_user_id) ??
    normalizeClaim(accessAuth?.user_id) ??
    normalizeClaim(accessPayload?.sub)
  const rawEmail =
    identity?.email ?? normalizeClaim(accessPayload?.email) ?? normalizeClaim(accessProfile?.email)
  const email = normalizeEmail(rawEmail)

  if (providerAccountId || workspaceAccountId || userId || email) {
    return {
      digest: hashIdentity([
        'codex',
        'claims',
        providerAccountId ?? '',
        workspaceAccountId ?? '',
        userId ?? '',
        email ?? ''
      ]),
      providerAccountId,
      emailLabel: rawEmail
    }
  }
  const refreshToken = normalizeClaim(tokens?.refresh_token) ?? normalizeClaim(tokens?.refreshToken)
  if (refreshToken) {
    return {
      digest: hashIdentity(['codex', 'refresh', refreshToken]),
      providerAccountId,
      emailLabel: rawEmail
    }
  }
  return {
    digest: hashIdentity(['codex', 'access', accessToken]),
    providerAccountId,
    emailLabel: rawEmail
  }
}

export function readCodexHomeToken(authPath: string): {
  accessToken: string
  accountId: string | null
  labelSuffix: string | null
  exp: number | null
  identityDigest: string
} | null {
  let raw: string
  try {
    raw = readFileSync(authPath, 'utf8')
  } catch {
    return null
  }
  if (Buffer.byteLength(raw, 'utf8') > MAX_AUTH_FILE_BYTES) {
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
  const accessToken = normalizeClaim(tokens?.access_token)
  if (!accessToken) {
    return null
  }
  const identity = readCodexAuthIdentity(raw)
  const { digest, providerAccountId, emailLabel } = codexIdentityDigest(
    tokens,
    accessToken,
    identity
  )
  const label = emailLabel
    ? identity?.workspaceLabel
      ? `${emailLabel} (${identity.workspaceLabel})`
      : emailLabel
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
    accountId: providerAccountId,
    labelSuffix: label,
    exp,
    identityDigest: digest
  }
}

export function grokSessionIdentityDigest(session: GrokAuthSession): string {
  const jwt = parseJwtPayload(session.accessToken)
  const userId =
    normalizeClaim(session.userId) ?? normalizeClaim(jwt?.sub) ?? normalizeClaim(jwt?.user_id)
  const teamId = normalizeClaim(session.teamId) ?? normalizeClaim(jwt?.team_id)
  const email = normalizeEmail(session.email ?? jwt?.email)
  if (userId || teamId || email) {
    return hashIdentity(['grok-cli', 'claims', userId ?? '', teamId ?? '', email ?? ''])
  }
  return hashIdentity(['grok-cli', 'access', session.accessToken.trim()])
}

type QwenIdentity =
  | { mode: 'claims'; digest: string }
  | { mode: 'refresh'; digest: string }
  | { mode: 'access'; digest: string }

export function extractQwenIdentity(creds: Record<string, unknown>): QwenIdentity | null {
  const accessToken = normalizeClaim(creds.access_token)
  const refreshToken = normalizeClaim(creds.refresh_token)
  if (!accessToken && !refreshToken) {
    return null
  }
  const idToken = normalizeClaim(creds.id_token) ?? normalizeClaim(creds.idToken)
  const idPayload = idToken ? parseJwtPayload(idToken) : null
  const accessPayload = accessToken ? parseJwtPayload(accessToken) : null

  const accountId =
    normalizeClaim(creds.account_id) ??
    normalizeClaim(creds.accountId) ??
    normalizeClaim(idPayload?.account_id) ??
    normalizeClaim(accessPayload?.account_id)
  const userId =
    normalizeClaim(creds.user_id) ??
    normalizeClaim(creds.userId) ??
    normalizeClaim(idPayload?.sub) ??
    normalizeClaim(idPayload?.user_id) ??
    normalizeClaim(accessPayload?.sub) ??
    normalizeClaim(accessPayload?.user_id)
  const email = normalizeEmail(creds.email ?? idPayload?.email ?? accessPayload?.email)

  if (accountId || userId || email) {
    return {
      mode: 'claims',
      digest: hashIdentity(['qwen-cli', 'claims', accountId ?? '', userId ?? '', email ?? ''])
    }
  }
  if (refreshToken) {
    return {
      mode: 'refresh',
      digest: hashIdentity(['qwen-cli', 'refresh', refreshToken])
    }
  }
  return {
    mode: 'access',
    digest: hashIdentity(['qwen-cli', 'access', accessToken ?? ''])
  }
}

export function parseHermesExpiresAt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1_000_000_000_000 ? Math.floor(value / 1000) : value
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null
  }
  return null
}

export function hermesProviderIdentity(
  provider: MercuryProvider,
  state: Record<string, unknown>,
  tokenRecord: Record<string, unknown>,
  accessToken: string,
  inferenceBaseUrl?: string
): { digest: string; codexAccountId?: string | null } {
  const idToken =
    normalizeClaim(tokenRecord.id_token) ??
    normalizeClaim(tokenRecord.idToken) ??
    normalizeClaim(state.id_token) ??
    normalizeClaim(state.idToken)
  const idPayload = idToken ? parseJwtPayload(idToken) : null
  const accessPayload = parseJwtPayload(accessToken)

  if (provider === 'openai-codex') {
    const idAuth = asRecord(idPayload?.['https://api.openai.com/auth'])
    const idProfile = asRecord(idPayload?.['https://api.openai.com/profile'])
    const accessAuth = asRecord(accessPayload?.['https://api.openai.com/auth'])
    const accessProfile = asRecord(accessPayload?.['https://api.openai.com/profile'])
    const providerAccountId =
      normalizeClaim(tokenRecord.account_id) ??
      normalizeClaim(tokenRecord.accountId) ??
      normalizeClaim(state.account_id) ??
      normalizeClaim(state.accountId) ??
      normalizeClaim(idAuth?.chatgpt_account_id) ??
      normalizeClaim(idPayload?.chatgpt_account_id) ??
      normalizeClaim(accessAuth?.chatgpt_account_id) ??
      normalizeClaim(accessPayload?.chatgpt_account_id)
    const workspaceAccountId =
      normalizeClaim(idAuth?.workspace_account_id) ??
      normalizeClaim(accessAuth?.workspace_account_id) ??
      providerAccountId
    const userId =
      normalizeClaim(idAuth?.chatgpt_user_id) ??
      normalizeClaim(idAuth?.user_id) ??
      normalizeClaim(idPayload?.sub) ??
      normalizeClaim(accessAuth?.chatgpt_user_id) ??
      normalizeClaim(accessAuth?.user_id) ??
      normalizeClaim(accessPayload?.sub) ??
      normalizeClaim(tokenRecord.user_id) ??
      normalizeClaim(state.user_id)
    const email = normalizeEmail(
      state.email ??
        tokenRecord.email ??
        idPayload?.email ??
        idProfile?.email ??
        accessPayload?.email ??
        accessProfile?.email
    )
    if (providerAccountId || workspaceAccountId || userId || email) {
      return {
        digest: hashIdentity([
          'hermes-cli',
          provider,
          'claims',
          providerAccountId ?? '',
          workspaceAccountId ?? '',
          userId ?? '',
          email ?? ''
        ]),
        codexAccountId: providerAccountId
      }
    }
  } else if (provider === 'xai-oauth') {
    const userId =
      normalizeClaim(tokenRecord.user_id) ??
      normalizeClaim(tokenRecord.userId) ??
      normalizeClaim(state.user_id) ??
      normalizeClaim(state.userId) ??
      normalizeClaim(idPayload?.sub) ??
      normalizeClaim(accessPayload?.sub) ??
      normalizeClaim(accessPayload?.user_id)
    const teamId =
      normalizeClaim(tokenRecord.team_id) ??
      normalizeClaim(tokenRecord.teamId) ??
      normalizeClaim(state.team_id) ??
      normalizeClaim(state.teamId) ??
      normalizeClaim(accessPayload?.team_id)
    const email = normalizeEmail(
      tokenRecord.email ?? state.email ?? idPayload?.email ?? accessPayload?.email
    )
    if (userId || teamId || email) {
      return {
        digest: hashIdentity([
          'hermes-cli',
          provider,
          'claims',
          userId ?? '',
          teamId ?? '',
          email ?? ''
        ])
      }
    }
  } else {
    const accountId =
      normalizeClaim(tokenRecord.account_id) ??
      normalizeClaim(tokenRecord.accountId) ??
      normalizeClaim(state.account_id) ??
      normalizeClaim(state.accountId) ??
      normalizeClaim(tokenRecord.group_id) ??
      normalizeClaim(tokenRecord.groupId) ??
      normalizeClaim(state.group_id) ??
      normalizeClaim(state.groupId) ??
      normalizeClaim(idPayload?.account_id) ??
      normalizeClaim(accessPayload?.account_id) ??
      normalizeClaim(accessPayload?.group_id)
    const userId =
      normalizeClaim(tokenRecord.user_id) ??
      normalizeClaim(tokenRecord.userId) ??
      normalizeClaim(state.user_id) ??
      normalizeClaim(state.userId) ??
      normalizeClaim(idPayload?.sub) ??
      normalizeClaim(idPayload?.user_id) ??
      normalizeClaim(accessPayload?.sub) ??
      normalizeClaim(accessPayload?.user_id)
    const email = normalizeEmail(
      tokenRecord.email ?? state.email ?? idPayload?.email ?? accessPayload?.email
    )
    if (accountId || userId || email) {
      return {
        digest: hashIdentity([
          'hermes-cli',
          provider,
          'claims',
          inferenceBaseUrl ?? '',
          accountId ?? '',
          userId ?? '',
          email ?? ''
        ])
      }
    }
  }

  const refreshToken =
    normalizeClaim(tokenRecord.refresh_token) ??
    normalizeClaim(tokenRecord.refreshToken) ??
    normalizeClaim(state.refresh_token) ??
    normalizeClaim(state.refreshToken)
  if (refreshToken) {
    return {
      digest: hashIdentity([
        'hermes-cli',
        provider,
        'refresh',
        inferenceBaseUrl ?? '',
        refreshToken
      ])
    }
  }
  return {
    digest: hashIdentity(['hermes-cli', provider, 'access', inferenceBaseUrl ?? '', accessToken])
  }
}
