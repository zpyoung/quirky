// Isolated sealed storage, lifecycle, and serialized refresh for Avatar-owned OAuth accounts.

import { randomBytes, randomUUID } from 'node:crypto'
import { asRecord } from './mercury-provider-wire'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type {
  MercuryAccount,
  MercuryLogin,
  MercuryProvider
} from '../../shared/mercury-connections'
import {
  MercuryCredentialProtectionError,
  type MercuryProviderCredentials
} from './mercury-provider-credentials'
import { initiateDeviceFlow, pollDeviceFlow, type PendingLogin } from './mercury-oauth-flows'
import {
  refreshDeviceToken,
  type DeviceProvider,
  type SealedTokenState
} from './mercury-oauth-refresh'
import type { MercuryFetch } from './mercury-upstream'

const ACCOUNTS_FILE = 'mercury-accounts.json'

const accountEntrySchema = z.strictObject({
  provider: z.enum(['openai-codex', 'nous', 'minimax-oauth', 'xai-oauth']),
  id: z.string().min(1),
  label: z.string().min(1),
  credentialRef: z.string().regex(/^[0-9a-f]{32}$/),
  inferenceBaseUrl: z.string().optional(),
  tokenEndpoint: z.string().optional(),
  codexAccountId: z.string().nullable().optional(),
  updatedAt: z.number()
})
type AccountEntry = z.infer<typeof accountEntrySchema>

const accountsFileSchema = z.strictObject({
  version: z.literal(1),
  accounts: z.array(accountEntrySchema)
})
type AccountsFile = z.infer<typeof accountsFileSchema>

export class MercuryAccountsUnreadableError extends Error {
  constructor() {
    super("Quirky couldn't read its saved Mercury accounts.")
  }
}

function isDeviceProvider(provider: MercuryProvider): provider is DeviceProvider {
  return (
    provider === 'openai-codex' ||
    provider === 'nous' ||
    provider === 'minimax-oauth' ||
    provider === 'xai-oauth'
  )
}

async function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new Error('Sign-in cancelled.')
  }
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  const onAbort = (): void => {
    clearTimeout(timer)
    reject(new Error('Sign-in cancelled.'))
  }
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', onAbort)
    resolve()
  }, ms)
  signal?.addEventListener('abort', onAbort, { once: true })
  await promise
}

export class MercuryOAuthManager {
  private readonly pending = new Map<string, PendingLogin>()
  private readonly refreshLocks = new Map<string, Promise<unknown>>()

  constructor(
    private readonly credentials: MercuryProviderCredentials,
    private readonly root: string,
    private readonly fetchFn: MercuryFetch,
    private readonly nowMs: () => number,
    private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void> = defaultSleep
  ) {}

  listAccounts(provider: MercuryProvider): MercuryAccount[] {
    if (!isDeviceProvider(provider)) {
      return []
    }
    return this.readFile()
      .accounts.filter(
        (entry) =>
          entry.provider === provider && this.credentials.summary(entry.credentialRef) !== null
      )
      .map((entry) => ({ id: entry.id, label: entry.label }))
  }

  async beginLogin(provider: MercuryProvider): Promise<MercuryLogin> {
    if (provider === 'qwen-oauth') {
      throw new Error('Qwen uses the Qwen CLI (`qwen`) rather than in-app device login.')
    }
    if (!isDeviceProvider(provider)) {
      throw new Error(`Provider ${provider} does not use account sign-in.`)
    }
    if (!this.credentials.protectionAvailable()) {
      throw new MercuryCredentialProtectionError()
    }
    const nowMs = this.nowMs()
    const initiated = await initiateDeviceFlow(provider, this.fetchFn, nowMs)
    const id = randomUUID()
    this.pending.set(id, {
      id,
      provider,
      url: initiated.url,
      code: initiated.code,
      secret: initiated.secret,
      expiresAtMs: nowMs + initiated.ttlSec * 1000,
      intervalSec: initiated.intervalSec,
      abortController: new AbortController(),
      cancelled: false
    })
    return { id, url: initiated.url, code: initiated.code }
  }

  async finishLogin(id: string): Promise<MercuryAccount> {
    const login = this.pending.get(id)
    if (!login) {
      throw new Error('Sign-in session was not found or already ended.')
    }
    try {
      const completed = await pollDeviceFlow(login, this.fetchFn, this.nowMs, this.sleepFn)
      if (login.cancelled || login.abortController.signal.aborted) {
        throw new Error('Sign-in cancelled.')
      }
      if (!this.credentials.protectionAvailable()) {
        throw new MercuryCredentialProtectionError()
      }
      const credentialRef = randomBytes(16).toString('hex')
      const accountId = `avatar:${randomUUID()}`
      this.credentials.save(credentialRef, JSON.stringify(completed.tokenState))
      try {
        const file = this.readFile()
        const entry: AccountEntry = {
          provider: login.provider,
          id: accountId,
          label: completed.label,
          credentialRef,
          ...(completed.tokenState.inferenceBaseUrl
            ? { inferenceBaseUrl: completed.tokenState.inferenceBaseUrl }
            : {}),
          ...(completed.tokenState.tokenEndpoint
            ? { tokenEndpoint: completed.tokenState.tokenEndpoint }
            : {}),
          ...(completed.codexAccountId ? { codexAccountId: completed.codexAccountId } : {}),
          updatedAt: this.nowMs()
        }
        this.writeFile({ version: 1, accounts: [...file.accounts, entry] })
      } catch (error) {
        this.credentials.remove(credentialRef)
        throw error
      }
      return { id: accountId, label: completed.label }
    } finally {
      this.pending.delete(id)
    }
  }

  cancelLogin(id: string): void {
    const login = this.pending.get(id)
    if (!login) {
      return
    }
    login.cancelled = true
    login.abortController.abort(new Error('Sign-in cancelled.'))
    this.pending.delete(id)
  }

  disconnect(provider: MercuryProvider, accountId: string): void {
    const file = this.readFile()
    const target = file.accounts.find(
      (entry) => entry.provider === provider && entry.id === accountId
    )
    if (!target) {
      return
    }
    this.writeFile({
      version: 1,
      accounts: file.accounts.filter((entry) => entry !== target)
    })
    this.credentials.remove(target.credentialRef)
  }

  async resolveAvatarCredential(
    provider: MercuryProvider,
    accountId: string
  ): Promise<{
    accessToken: string
    inferenceBaseUrl?: string
    codexAccountId?: string | null
  } | null> {
    if (!isDeviceProvider(provider)) {
      return null
    }
    const entry = this.readFile().accounts.find(
      (item) => item.provider === provider && item.id === accountId
    )
    if (!entry) {
      return null
    }
    const state = this.openSealedState(entry.credentialRef)
    if (state.expiresAt > Math.floor(this.nowMs() / 1000) + 120) {
      return {
        accessToken: state.accessToken,
        inferenceBaseUrl: state.inferenceBaseUrl ?? entry.inferenceBaseUrl,
        codexAccountId: entry.codexAccountId ?? null
      }
    }
    return this.serializeRefresh(`${provider}\0${accountId}`, async () => {
      const currentEntry = this.readFile().accounts.find(
        (item) =>
          item.provider === provider &&
          item.id === accountId &&
          item.credentialRef === entry.credentialRef
      )
      if (!currentEntry) {
        throw new Error('This account was disconnected.')
      }
      const currentState = this.openSealedState(currentEntry.credentialRef)
      if (currentState.expiresAt > Math.floor(this.nowMs() / 1000) + 120) {
        return {
          accessToken: currentState.accessToken,
          inferenceBaseUrl: currentState.inferenceBaseUrl ?? currentEntry.inferenceBaseUrl,
          codexAccountId: currentEntry.codexAccountId ?? null
        }
      }
      if (!currentState.refreshToken) {
        throw new Error('The session expired. Sign in again.')
      }
      const renewed = await refreshDeviceToken(provider, currentState, this.fetchFn, this.nowMs())
      const postEntry = this.readFile().accounts.find(
        (item) =>
          item.provider === provider &&
          item.id === accountId &&
          item.credentialRef === currentEntry.credentialRef
      )
      if (!postEntry) {
        throw new Error('Account was disconnected while renewing its session.')
      }
      this.credentials.save(postEntry.credentialRef, JSON.stringify(renewed))
      const updatedBase = renewed.inferenceBaseUrl ?? postEntry.inferenceBaseUrl
      if (updatedBase && updatedBase !== postEntry.inferenceBaseUrl) {
        const latestFile = this.readFile()
        this.writeFile({
          version: 1,
          accounts: latestFile.accounts.map((item) =>
            item.provider === provider &&
            item.id === accountId &&
            item.credentialRef === postEntry.credentialRef
              ? { ...item, inferenceBaseUrl: updatedBase, updatedAt: this.nowMs() }
              : item
          )
        })
      }
      return {
        accessToken: renewed.accessToken,
        inferenceBaseUrl: updatedBase,
        codexAccountId: postEntry.codexAccountId ?? null
      }
    })
  }

  private openSealedState(credentialRef: string): SealedTokenState {
    const raw = this.credentials.open(credentialRef)
    if (!raw) {
      throw new Error('This account has no usable sign-in credential.')
    }
    const record = asRecord(JSON.parse(raw))
    if (!record) {
      throw new Error('The saved account session is unreadable.')
    }
    if (
      typeof record.accessToken !== 'string' ||
      !record.accessToken ||
      typeof record.refreshToken !== 'string' ||
      typeof record.expiresAt !== 'number'
    ) {
      throw new Error('The saved account session is unreadable.')
    }
    return {
      accessToken: record.accessToken,
      refreshToken: record.refreshToken,
      expiresAt: record.expiresAt,
      scope: typeof record.scope === 'string' ? record.scope : undefined,
      inferenceBaseUrl:
        typeof record.inferenceBaseUrl === 'string' ? record.inferenceBaseUrl : undefined,
      tokenEndpoint: typeof record.tokenEndpoint === 'string' ? record.tokenEndpoint : undefined
    }
  }

  private async serializeRefresh<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.refreshLocks.get(key) ?? Promise.resolve()
    const current = previous.then(fn, fn)
    const marker = current.then(
      () => undefined,
      () => undefined
    )
    this.refreshLocks.set(key, marker)
    try {
      return await current
    } finally {
      if (this.refreshLocks.get(key) === marker) {
        this.refreshLocks.delete(key)
      }
    }
  }

  private readFile(): AccountsFile {
    let text: string | null = null
    try {
      text = readFileSync(join(this.root, ACCOUNTS_FILE), 'utf8')
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw new MercuryAccountsUnreadableError()
      }
    }
    if (text === null) {
      return { version: 1, accounts: [] }
    }
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      throw new MercuryAccountsUnreadableError()
    }
    const parsed = accountsFileSchema.safeParse(json)
    if (!parsed.success) {
      throw new MercuryAccountsUnreadableError()
    }
    return parsed.data
  }

  private writeFile(file: AccountsFile): void {
    mkdirSync(this.root, { recursive: true, mode: 0o700 })
    const temporary = join(this.root, `.${ACCOUNTS_FILE}.${randomUUID()}`)
    writeFileSync(temporary, JSON.stringify(file), { mode: 0o600 })
    renameSync(temporary, join(this.root, ACCOUNTS_FILE))
  }
}
