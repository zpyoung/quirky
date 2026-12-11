import { describe, expect, it, vi } from 'vitest'
import { AntigravityAccountService } from './native-account-service'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import { credential, harness } from './native-account-test-fixtures'
import type { ProviderRateLimits } from '../../shared/rate-limit-types'

const limits: ProviderRateLimits = {
  provider: 'antigravity',
  status: 'ok',
  updatedAt: 1000,
  error: null,
  session: null,
  weekly: null,
  buckets: [
    {
      name: 'Gemini Models',
      windowMinutes: 10_080,
      usedPercent: 31,
      resetsAt: null,
      resetDescription: null
    }
  ]
}

describe('Antigravity native account identity and selection', () => {
  it('saves an unsnapshotted native login and fences late refreshes from two isolated chats', async () => {
    const h = harness()
    const first = await h.service.resolveNativeChatLogin(credential('a'))
    expect(first.accountId).toBeTruthy()
    const a = first.accountId!
    const parallel = await h.service.readSelectedChatLogin()
    expect(parallel).toEqual(first)
    h.setNative(credential('b'))
    const second = await h.service.resolveNativeChatLogin(credential('b'))
    expect(second.accountId).not.toBe(a)
    await h.service.saveChatLoginRefresh(a, first.contents, credential('a', 2))
    await h.service.saveChatLoginRefresh(a, first.contents, credential('a', 3))
    await h.service.saveChatLoginRefresh(a, credential('a', 2), credential('b', 4))
    expect(h.getVault().accounts.find(({ id }) => id === a)?.credentials).toBe(credential('a', 2))
    expect(await h.service.readSelectedChatLogin()).toEqual(second)
    expect(h.getNative()).toBe(credential('b'))
    expect(h.backend.write).not.toHaveBeenCalled()
  })

  it('lists saved accounts without asking the execution host for its native login', async () => {
    const h = harness()
    const saved = await h.service.addCurrentAccount()
    expect(saved.activeAccountId).not.toBeNull()
    vi.mocked(h.backend.read).mockRejectedValue(new Error('native credential unavailable'))

    const snapshot = await h.service.listSavedAccounts()
    expect(snapshot.accounts).toEqual(saved.accounts)
    expect(snapshot.nativeLoginUnverified).toBe(true)
    expect(snapshot.activeAccountId).toBeNull()
    expect(snapshot.currentAccount).toBeNull()
  })

  it('continues the same selected login after a native rewrite without replacing the saved snapshot', async () => {
    const h = harness()
    const lookup = vi.fn().mockResolvedValue({
      issuer: 'https://accounts.google.com',
      subject: 'a',
      email: 'different@example.invalid'
    })
    const service = new AntigravityAccountService(h.store, h.backend, Date.now, lookup)
    const saved = await service.addCurrentAccount()
    const id = saved.activeAccountId!
    await service.selectAccount(id)
    h.setNative(
      JSON.stringify({
        auth_method: 'consumer',
        token: { access_token: 'rewritten-access', refresh_token: 'rewritten-refresh' }
      })
    )

    await service.prepareForLaunch()
    expect((await service.listAccounts()).activeAccountId).toBe(id)
    expect(lookup).toHaveBeenCalledWith('rewritten-access')
    expect(h.getVault().accounts[0].credentials).toBe(credential('a'))
    expect(h.backend.write).not.toHaveBeenCalled()
  })

  it('keeps one stable account through access, refresh, expiry, ID-token and email rotation', async () => {
    const h = harness()
    const first = await h.service.addCurrentAccount()
    const id = first.activeAccountId
    const updated = credential('a', 2, 'renamed@example.invalid')
    h.setNative(updated)
    const refreshed = await h.service.listAccounts()
    expect(refreshed.accounts).toHaveLength(1)
    expect(refreshed.activeAccountId).toBe(id)
    expect(refreshed.accounts[0].email).toBe('renamed@example.invalid')
    expect(h.getVault().accounts[0].credentials).toBe(updated)
    expect((await h.service.addCurrentAccount()).accounts).toHaveLength(1)
    expect(JSON.stringify(refreshed)).not.toContain('synthetic-2')
    expect(JSON.stringify(refreshed)).not.toContain('refresh-2')
  })

  it('ignores an older automatic switch setting without touching the native login', async () => {
    const h = harness()
    const a = (await h.service.addCurrentAccount()).activeAccountId!
    h.setNative(credential('b'))
    const b = (await h.service.addCurrentAccount()).activeAccountId!
    await h.service.selectAccount(a)
    h.store.write({ ...h.getVault(), terminalAutoSwitch: true })
    vi.mocked(h.backend.write).mockClear()

    await expect(h.service.setTerminalAutoSwitch(true)).rejects.toThrow('unavailable')
    await h.service.prepareForLaunch(a)
    expect(h.getNative()).toBe(credential('a'))
    expect(h.getVault().selectedAccountId).toBe(a)
    expect((await h.service.listSavedAccounts()).terminalAutoSwitch).toBeUndefined()
    expect(h.backend.write).not.toHaveBeenCalled()

    await h.service.selectAccount(b)
    await expect(h.service.prepareForLaunch(a)).rejects.toThrow(
      'native Antigravity account changed'
    )
    await expect(h.service.setTerminalAutoSwitch(false)).resolves.toEqual({ enabled: false })
    expect(h.getVault().terminalAutoSwitch).toBeUndefined()
    expect(h.getNative()).toBe(credential('b'))
  })

  it('reconciles before switching away, and never restores a stale token on selecting the active account', async () => {
    const h = harness()
    const a = (await h.service.addCurrentAccount()).activeAccountId!
    h.setNative(credential('b'))
    const b = (await h.service.addCurrentAccount()).activeAccountId!
    h.setNative(credential('b', 2))
    await h.service.selectAccount(b)
    expect(h.backend.write).not.toHaveBeenCalled()
    expect(h.getVault().accounts.find((account) => account.id === b)?.credentials).toBe(
      credential('b', 2)
    )
    await h.service.selectAccount(a)
    expect(h.getNative()).toBe(credential('a'))
    await h.service.selectAccount(b)
    expect(h.getNative()).toBe(credential('b', 2))
  })

  it('persists selection and verifies it across service restart before launch', async () => {
    const h = harness()
    const id = (await h.service.addCurrentAccount()).activeAccountId!
    await h.service.selectAccount(id)
    const restarted = new AntigravityAccountService(h.store, h.backend)
    await restarted.prepareForLaunch()
    h.setNative(credential('another'))
    const state = await restarted.listAccounts()
    expect(state.selectedAccountId).toBe(id)
    expect(state.activeAccountId).toBeNull()
    await expect(restarted.prepareForLaunch()).rejects.toThrow('native Antigravity account changed')
    expect(h.backend.write).not.toHaveBeenCalled()
  })

  it('protects the live login but clears stale selection when its snapshot is removed', async () => {
    const h = harness()
    const id = (await h.service.addCurrentAccount()).activeAccountId!
    await expect(h.service.removeAccount(id)).rejects.toThrow('Select another')
    await h.service.selectAccount(id)
    h.setNative(null)
    await expect(h.service.prepareForLaunch()).rejects.toThrow('native Antigravity account changed')
    expect(await h.service.removeAccount(id)).toMatchObject({
      accounts: [],
      currentAccount: null,
      selectedAccountId: null
    })
    await h.service.prepareForLaunch()
    expect(h.getNative()).toBeNull()
  })

  it('does not fabricate a stable identity from rotating secrets or an email', async () => {
    const h = harness(
      JSON.stringify({
        auth_method: 'consumer',
        email: 'a@example.invalid',
        token: { access_token: 'unknown' }
      })
    )
    expect((await h.service.listAccounts()).currentAccount).toEqual({
      email: null,
      subject: null,
      authMethod: 'consumer',
      identityKnown: false
    })
    await expect(h.service.addCurrentAccount()).rejects.toThrow('no stable Google identity')
    expect(h.getVault().accounts).toHaveLength(0)
  })

  it('fails on native conflict without publishing a selection, and recovers the mutation queue', async () => {
    const h = harness()
    const id = (await h.service.addCurrentAccount()).activeAccountId!
    h.setNative(credential('b'))
    vi.mocked(h.backend.write).mockImplementationOnce(async () => {
      throw new Error('native conflict')
    })
    await expect(h.service.selectAccount(id)).rejects.toThrow('native conflict')
    expect(h.getVault().selectedAccountId).toBeNull()
    expect((await h.service.listAccounts()).currentAccount?.identityKnown).toBe(true)
  })

  it('does not trust write success when the native readback differs', async () => {
    const h = harness()
    const id = (await h.service.addCurrentAccount()).activeAccountId!
    h.setNative(credential('b'))
    vi.mocked(h.backend.write).mockResolvedValueOnce()
    await expect(h.service.selectAccount(id)).rejects.toThrow('could not be verified')
    expect(h.getVault().selectedAccountId).toBeNull()
  })

  it('serializes concurrent add, remove, select and external refresh reconciliation', async () => {
    const h = harness()
    const a = (await h.service.addCurrentAccount()).activeAccountId!
    h.setNative(credential('b'))
    const b = (await h.service.addCurrentAccount()).activeAccountId!
    h.setNative(credential('c'))
    const gate = Promise.withResolvers<void>()
    vi.mocked(h.backend.read).mockImplementationOnce(async () => {
      await gate.promise
      return parseAntigravityNativeCredential(credential('c'))
    })
    const add = h.service.addCurrentAccount()
    const remove = h.service.removeAccount(a)
    const select = h.service.selectAccount(b)
    const refresh = h.service.listAccounts()
    gate.resolve()
    const results = await Promise.all([add, remove, select, refresh])
    expect(results[3].accounts).toHaveLength(2)
    expect(results[3].accounts.some((account) => account.subject === 'c')).toBe(true)
    expect(results[3].activeAccountId).toBe(b)
    expect(h.getVault().accounts.some((account) => account.id === a)).toBe(false)
  })

  it('reads the latest vault after a native await so another persisted entry is not lost', async () => {
    const h = harness()
    await h.service.addCurrentAccount()
    const original = h.getVault()
    const gate = Promise.withResolvers<void>()
    vi.mocked(h.backend.read).mockImplementationOnce(async () => {
      await gate.promise
      return parseAntigravityNativeCredential(credential('a', 2))
    })
    const listing = h.service.listAccounts()
    await Promise.resolve()
    original.accounts.push({
      ...original.accounts[0],
      id: 'other',
      subject: 'b',
      credentials: credential('b')
    })
    h.store.write(original)
    gate.resolve()
    expect((await listing).accounts).toHaveLength(2)
    expect(h.getVault().accounts[0].credentials).toBe(credential('a', 2))
  })

  it('guards deletion when an external CLI selects the account during the final native check', async () => {
    const h = harness()
    const id = (await h.service.addCurrentAccount()).activeAccountId!
    h.setNative(credential('b'))
    vi.mocked(h.backend.read)
      .mockResolvedValueOnce(parseAntigravityNativeCredential(credential('b')))
      .mockResolvedValueOnce(parseAntigravityNativeCredential(credential('a', 2)))
    await expect(h.service.removeAccount(id)).rejects.toThrow('Select another')
    expect(h.getVault().accounts).toHaveLength(1)
  })

  it('keeps last-known quota with its saved account after switching and a failed refresh', async () => {
    const h = harness()
    const a = (await h.service.addCurrentAccount()).activeAccountId!
    await h.service.refreshUsage(async () => limits)
    await h.service.refreshUsage(async () => ({ ...limits, status: 'error', updatedAt: 2000 }))
    h.setNative(credential('b'))
    const b = (await h.service.addCurrentAccount()).activeAccountId!
    await h.service.editAccount(b, { kind: 'rename', displayName: 'Work' })
    await h.service.editAccount(b, { kind: 'move', direction: 'up' })

    const restarted = new AntigravityAccountService(h.store, h.backend)
    const state = await restarted.listAccounts()
    expect(state.accounts).toMatchObject([
      { id: b, displayName: 'Work' },
      { id: a, usage: { updatedAt: limits.updatedAt, buckets: limits.buckets } }
    ])
    expect(state.accounts[0]).not.toHaveProperty('usage')
    expect(state.activeAccountId).toBe(b)
    expect(h.getNative()).toBe(credential('b'))
    expect(h.backend.write).not.toHaveBeenCalled()
  })

  it('drops an in-flight read if Quirky switches the native slot away and back', async () => {
    const h = harness()
    const a = (await h.service.addCurrentAccount()).activeAccountId!
    h.setNative(credential('b'))
    const b = (await h.service.addCurrentAccount()).activeAccountId!
    await h.service.selectAccount(a)
    const reading = Promise.withResolvers<ProviderRateLimits>()
    const started = Promise.withResolvers<void>()
    const pending = h.service.refreshUsage(() => {
      started.resolve()
      return reading.promise
    })
    await started.promise
    await h.service.selectAccount(b)
    await h.service.selectAccount(a)
    reading.resolve(limits)
    await expect(pending).rejects.toThrow('native account changed')
    expect((await h.service.listAccounts()).accounts.every((account) => !account.usage)).toBe(true)
  })
})
