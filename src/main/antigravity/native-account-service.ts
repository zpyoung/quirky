import { createHash, randomUUID } from 'node:crypto'
import type {
  AntigravityAccountEdit,
  AntigravityAccountState,
  AntigravityAccountUsageRefresh
} from '../../shared/antigravity-account-types'
import type { ProviderRateLimits } from '../../shared/rate-limit-types'
import {
  parseAntigravityNativeCredential,
  type AntigravityCredentialIdentity,
  type AntigravityNativeCredential
} from './native-credential-codec'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  StoredAntigravityAccount
} from './native-account-store'

export type AntigravityCredentialBackend = {
  read(): Promise<AntigravityNativeCredential | null>
  write(contents: string, expected: string | null): Promise<void>
}

function matches(account: StoredAntigravityAccount, current: AntigravityNativeCredential): boolean {
  if (current.identity && account.subject) {
    return account.subject === current.identity.subject && account.authMethod === current.authMethod
  }
  return account.credentials === current.contents
}

export class AntigravityAccountService {
  private mutation: Promise<unknown> = Promise.resolve()
  private nativeSelectionRevision = 0
  private loginIdentityLookup: {
    digest: string
    expiresAt: number
    answer: Promise<AntigravityCredentialIdentity | null>
  } | null = null

  constructor(
    private readonly store: AntigravityAccountStore,
    private readonly backend: AntigravityCredentialBackend,
    private readonly now: () => number = Date.now,
    private readonly lookupNativeIdentity?: (
      token: string
    ) => Promise<AntigravityCredentialIdentity | null>
  ) {}

  listAccounts(): Promise<AntigravityAccountState> {
    return this.serialize(async () => this.state(await this.reconcile()))
  }

  listSavedAccounts(): Promise<AntigravityAccountState> {
    return this.serialize(async () => ({
      ...this.state({ vault: this.store.read(), current: null }),
      nativeLoginUnverified: true
    }))
  }

  addCurrentAccount(): Promise<AntigravityAccountState> {
    return this.serialize(async () => {
      const { vault, current } = await this.reconcile()
      if (!current) {
        throw new Error('Sign in with agy on this execution host, then save the current account.')
      }
      if (!current.identity) {
        throw new Error(
          'The current Antigravity credential has no stable Google identity; it cannot be saved for switching.'
        )
      }
      let account = vault.accounts.find((entry) => matches(entry, current))
      if (!account) {
        if (current.identitySource === 'userinfo') {
          throw new Error(
            'The current agy login has no restorable account snapshot. Sign in again with agy before saving it.'
          )
        }
        const timestamp = this.now()
        account = {
          id: randomUUID(),
          email: current.identity.email,
          subject: current.identity.subject,
          authMethod: current.authMethod,
          credentials: current.contents,
          createdAt: timestamp,
          updatedAt: timestamp
        }
        vault.accounts.push(account)
        this.store.write(vault)
      }
      return this.state({ vault, current })
    })
  }

  selectAccount(id: string): Promise<AntigravityAccountState> {
    this.nativeSelectionRevision++
    return this.serialize(async () => {
      const { vault, current } = await this.reconcile()
      const selected = vault.accounts.find((account) => account.id === id)
      if (!selected) {
        throw new Error('Antigravity account was not found.')
      }
      return this.state(await this.commitSelection(selected, current))
    })
  }

  setTerminalAutoSwitch(enabled: boolean): Promise<{ enabled: boolean }> {
    // Old clients can clear the preference, but a fresh terminal does not own agy's shared login.
    if (enabled) {
      return Promise.reject(new Error('Antigravity terminal automatic switching is unavailable.'))
    }
    return this.serialize(async () => {
      const vault = this.store.read()
      if (vault.terminalAutoSwitch) {
        delete vault.terminalAutoSwitch
        this.store.write(vault)
      }
      return { enabled: false }
    })
  }

  private async commitSelection(
    selected: StoredAntigravityAccount,
    current: AntigravityNativeCredential | null
  ): Promise<{ vault: AntigravityAccountVault; current: AntigravityNativeCredential }> {
    parseAntigravityNativeCredential(selected.credentials)
    if (current?.identitySource === 'userinfo' && !matches(selected, current)) {
      throw new Error(
        'The current agy login cannot be saved for switching. Sign in again with agy before switching accounts.'
      )
    }
    if (!current || !matches(selected, current)) {
      this.nativeSelectionRevision++
      await this.backend.write(selected.credentials, current?.contents ?? null)
    }
    const native = await this.backend.read()
    const readback =
      current?.identitySource === 'userinfo' && current.contents === native?.contents
        ? current
        : native
    if (!readback || !matches(selected, readback)) {
      throw new Error(
        'Antigravity account switching could not be verified; refresh before retrying.'
      )
    }
    const latest = this.store.read()
    if (
      !latest.accounts.some((account) => account.id === selected.id && matches(account, readback))
    ) {
      throw new Error('Antigravity snapshots changed during selection; refresh before retrying.')
    }
    latest.selectedAccountId = selected.id
    this.updateSnapshot(latest, readback)
    this.store.write(latest)
    return { vault: latest, current: readback }
  }

  removeAccount(id: string): Promise<AntigravityAccountState> {
    this.nativeSelectionRevision++
    return this.serialize(async () => {
      const { vault, current } = await this.reconcile()
      const account = vault.accounts.find((entry) => entry.id === id)
      if (!account) {
        throw new Error('Antigravity account was not found.')
      }
      if (current && matches(account, current)) {
        throw new Error('Select another Antigravity account before removing this account.')
      }
      const readback = await this.backend.read()
      const latest = this.store.read()
      const latestAccount = latest.accounts.find((entry) => entry.id === id)
      if (!latestAccount) {
        throw new Error('Antigravity account snapshots changed; refresh before retrying.')
      }
      if (readback && matches(latestAccount, readback)) {
        throw new Error('Select another Antigravity account before removing this account.')
      }
      if (readback) {
        this.updateSnapshot(latest, readback)
      }
      latest.accounts = latest.accounts.filter((entry) => entry.id !== id)
      if (latest.selectedAccountId === id) {
        latest.selectedAccountId = null
      }
      this.store.write(latest)
      return this.state({ vault: latest, current: readback })
    })
  }

  editAccount(id: string, edit: AntigravityAccountEdit): Promise<AntigravityAccountState> {
    return this.serialize(async () => {
      const { vault, current } = await this.reconcile()
      const index = vault.accounts.findIndex((account) => account.id === id)
      const account = vault.accounts[index]
      if (!account) {
        throw new Error('Antigravity account was not found.')
      }
      if (edit.kind === 'rename') {
        if (edit.displayName) {
          account.displayName = edit.displayName
        } else {
          delete account.displayName
        }
      } else {
        const otherIndex = index + (edit.direction === 'up' ? -1 : 1)
        const neighbor = vault.accounts[otherIndex]
        if (!neighbor) {
          return this.state({ vault, current })
        }
        vault.accounts[index] = neighbor
        vault.accounts[otherIndex] = account
      }
      this.store.write(vault)
      return this.state({ vault, current })
    })
  }

  async refreshUsage(
    fetchUsage: () => Promise<ProviderRateLimits>
  ): Promise<AntigravityAccountUsageRefresh> {
    const before = await this.serialize(async () => {
      const { vault, current } = await this.reconcile()
      const state = this.state({ vault, current })
      if (!state.currentAccount?.subject) {
        throw new Error(
          'Sign in with agy on this host before refreshing Antigravity account usage.'
        )
      }
      return {
        identity: state.currentAccount,
        accountId: state.activeAccountId,
        revision: this.nativeSelectionRevision
      }
    })
    const limits = await fetchUsage()
    return this.serialize(async () => {
      const { vault, current } = await this.reconcile()
      if (
        before.revision !== this.nativeSelectionRevision ||
        before.identity.subject !== current?.identity?.subject ||
        before.identity.authMethod !== current?.authMethod
      ) {
        throw new Error('The native account changed while reading usage. Refresh usage again.')
      }
      const account = vault.accounts.find((entry) => entry.id === before.accountId)
      if (
        account &&
        limits.status === 'ok' &&
        limits.buckets?.length &&
        (!account.usage || limits.updatedAt >= account.usage.updatedAt)
      ) {
        account.usage = { buckets: limits.buckets, updatedAt: limits.updatedAt }
        this.store.write(vault)
      }
      return { state: this.state({ vault, current }), limits }
    })
  }

  /** Reads a snapshot for a private child without changing agy's shared login. */
  readSelectedChatLogin(): Promise<{ contents: string; accountId: string } | null> {
    return this.serialize(async () => {
      const vault = this.store.read()
      const selected = vault.accounts.find((account) => account.id === vault.selectedAccountId)
      return selected ? { contents: selected.credentials, accountId: selected.id } : null
    })
  }

  resolveNativeChatLogin(contents: string): Promise<{ contents: string; accountId?: string }> {
    return this.serialize(async () => {
      const native = parseAntigravityNativeCredential(contents)
      // Do not label or save a native login that changed while launch preparation was queued.
      const current = await this.backend.read()
      const vault = this.store.read()
      const selected = vault.accounts.find((account) => account.id === vault.selectedAccountId)
      const fallback = selected
        ? { contents: selected.credentials, accountId: selected.id }
        : { contents }
      if (current?.contents !== native.contents) {
        if (!selected) {
          throw new Error('The native Antigravity login changed. Start the chat again.')
        }
        return fallback
      }
      const holders = vault.accounts.filter((account) => matches(account, native))
      if (holders.length > 1) {
        throw new Error('The native Antigravity login matches more than one saved account.')
      }
      const holder = holders[0]
      if (holder) {
        if (this.updateSnapshot(vault, native)) {
          this.store.write(vault)
        }
        return selected && selected.id !== holder.id ? fallback : { contents, accountId: holder.id }
      }
      if (!native.identity) {
        return fallback
      }
      const accountId = randomUUID()
      const timestamp = this.now()
      vault.accounts.push({
        id: accountId,
        email: native.identity.email,
        subject: native.identity.subject,
        authMethod: native.authMethod,
        credentials: contents,
        createdAt: timestamp,
        updatedAt: timestamp
      })
      vault.selectedAccountId = accountId
      this.nativeSelectionRevision++
      this.store.write(vault)
      return { contents, accountId }
    })
  }

  /** A stale child cannot restore a removed account or overwrite a newer snapshot. */
  saveChatLoginRefresh(accountId: string, expected: string, contents: string): Promise<void> {
    return this.serialize(async () => {
      const vault = this.store.read()
      const account = vault.accounts.find((entry) => entry.id === accountId)
      if (account?.credentials !== expected || contents === expected) {
        return
      }
      const current = parseAntigravityNativeCredential(contents)
      if (matches(account, current) && this.updateSnapshot(vault, current)) {
        this.store.write(vault)
      }
    })
  }

  prepareForLaunch(expectedAccountId?: string): Promise<void> {
    return this.serialize(async () => {
      const { vault, current } = await this.reconcile()
      if (!vault.selectedAccountId && expectedAccountId === undefined) {
        return
      }
      const selected = vault.accounts.find((account) => account.id === vault.selectedAccountId)
      if (
        !selected ||
        (expectedAccountId !== undefined && selected.id !== expectedAccountId) ||
        !current ||
        !matches(selected, current)
      ) {
        throw new Error(
          'The native Antigravity account changed. Select the account again in Accounts before launching agy.'
        )
      }
    })
  }

  private async reconcile() {
    let current = await this.backend.read()
    let vault = this.store.read()
    if (current && !current.identity && vault.accounts.some((account) => account.subject)) {
      const identity = await this.identifyRewrittenLogin(current)
      if (identity) {
        const observed = await this.backend.read()
        current =
          observed?.contents === current.contents
            ? { ...current, identity, identitySource: 'userinfo' }
            : observed
      }
      vault = this.store.read()
    }
    if (current && this.updateSnapshot(vault, current)) {
      this.store.write(vault)
    }
    return { vault, current }
  }

  private identifyRewrittenLogin(
    current: AntigravityNativeCredential
  ): Promise<AntigravityCredentialIdentity | null> {
    if (
      !this.lookupNativeIdentity ||
      !['consumer', 'oauth-personal'].includes(current.authMethod)
    ) {
      return Promise.resolve(null)
    }
    const digest = createHash('sha256').update(current.accessToken).digest('hex')
    const now = this.now()
    if (this.loginIdentityLookup?.digest !== digest || this.loginIdentityLookup.expiresAt <= now) {
      this.loginIdentityLookup = {
        digest,
        expiresAt: now + 30_000,
        answer: this.lookupNativeIdentity(current.accessToken)
      }
    }
    return this.loginIdentityLookup.answer
  }

  private updateSnapshot(
    vault: AntigravityAccountVault,
    current: AntigravityNativeCredential
  ): boolean {
    // Older versions reject a saved credential whose native ID token cannot vouch for the slot.
    if (current.identitySource === 'userinfo') {
      return false
    }
    const account = vault.accounts.find((entry) => matches(entry, current))
    if (!account || account.credentials === current.contents) {
      return false
    }
    account.credentials = current.contents
    account.email = current.identity?.email ?? account.email
    account.updatedAt = this.now()
    return true
  }

  private state({
    vault,
    current
  }: {
    vault: AntigravityAccountVault
    current: AntigravityNativeCredential | null
  }): AntigravityAccountState {
    return {
      accounts: vault.accounts.map(({ credentials: _credentials, ...account }) => account),
      activeAccountId: current
        ? (vault.accounts.find((entry) => matches(entry, current))?.id ?? null)
        : null,
      selectedAccountId: vault.selectedAccountId,
      terminalAccountSettings: true,
      currentAccount: current
        ? {
            email: current.identity?.email ?? null,
            subject: current.identity?.subject ?? null,
            authMethod: current.authMethod,
            identityKnown: current.identity !== null
          }
        : null
    }
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.mutation.then(operation, operation)
    this.mutation = next.catch(() => undefined)
    return next
  }
}
