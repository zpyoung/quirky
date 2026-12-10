import { describe, expect, it, vi } from 'vitest'
import type { CookieClearIdentity } from './browser-cookie-import-clear'
import type { SourcePartitionRead } from './browser-cookie-source-partition'
import { writeImportedCookies, type SourceCookieToWrite } from './browser-cookie-import-write'

const PARTITION_KEY = { topLevelSite: 'https://top.example', hasCrossSiteAncestor: true }

function sourceCookie(
  overrides: Partial<SourceCookieToWrite> & { name: string; partition: SourcePartitionRead }
): SourceCookieToWrite {
  return {
    url: 'https://app.example/',
    value: 'v',
    domain: '.app.example',
    path: '/',
    secure: true,
    httpOnly: false,
    sameSite: 'no_restriction',
    expirationDate: undefined,
    ...overrides
  }
}

function recordingStore() {
  const writeCookieIdentity = vi.fn<(identity: CookieClearIdentity) => Promise<void>>(
    async () => undefined
  )
  return { writeCookieIdentity }
}

describe('writeImportedCookies', () => {
  it('writes a partitioned cookie through the identity store with its partition key intact', async () => {
    const store = recordingStore()

    const phase = await writeImportedCookies(store, [
      sourceCookie({
        name: 'chips',
        partition: { status: 'partitioned', partitionKey: PARTITION_KEY }
      })
    ])

    // Why: assert the write was ATTEMPTED, not just that the counters look right — a store mock
    // missing this method would throw a TypeError the catch swallows, and every counter below
    // would still be reachable through the rejected path.
    expect(store.writeCookieIdentity).toHaveBeenCalledTimes(1)
    expect(store.writeCookieIdentity.mock.calls[0][0]).toMatchObject({
      name: 'chips',
      partitionKey: PARTITION_KEY
    })
    expect(phase.importedCount).toBe(1)
    expect(phase.partitionSkipped).toBe(0)
    expect(phase.writeRejected).toBe(0)
  })

  it('writes an ordinary cookie with no partitionKey attribute at all', async () => {
    const store = recordingStore()

    await writeImportedCookies(store, [
      sourceCookie({ name: 'plain', partition: { status: 'unpartitioned' } })
    ])

    expect(store.writeCookieIdentity).toHaveBeenCalledTimes(1)
    expect(store.writeCookieIdentity.mock.calls[0][0]).not.toHaveProperty('partitionKey')
  })

  // Why (STA-4300): the whole point of the change — an unreadable partition must never reach the
  // store as an unpartitioned write.
  it('never writes a cookie whose partition could not be read, and counts it', async () => {
    const store = recordingStore()

    const phase = await writeImportedCookies(store, [
      sourceCookie({ name: 'chips', partition: { status: 'unreadable', reason: 'no ancestor' } }),
      sourceCookie({ name: 'plain', partition: { status: 'unpartitioned' } })
    ])

    expect(store.writeCookieIdentity).toHaveBeenCalledTimes(1)
    expect(store.writeCookieIdentity.mock.calls[0][0].name).toBe('plain')
    expect(phase.partitionSkipped).toBe(1)
    expect(phase.importedCount).toBe(1)
  })

  it('writes __Host- cookies host-only at the root path so Chromium accepts them', async () => {
    const store = recordingStore()

    await writeImportedCookies(store, [
      sourceCookie({
        name: '__Host-session',
        path: '/deep',
        partition: { status: 'partitioned', partitionKey: PARTITION_KEY }
      })
    ])

    expect(store.writeCookieIdentity.mock.calls[0][0]).toMatchObject({
      hostOnly: true,
      path: '/',
      // A host-prefixed cookie can still be partitioned; the prefix must not drop the partition.
      partitionKey: PARTITION_KEY
    })
  })

  it('keeps going past a rejection and counts only successful writes', async () => {
    const store = recordingStore()
    store.writeCookieIdentity.mockRejectedValueOnce(new Error('rejected'))

    const phase = await writeImportedCookies(store, [
      sourceCookie({ name: 'first', partition: { status: 'unpartitioned' } }),
      sourceCookie({ name: 'second', partition: { status: 'unpartitioned' } })
    ])

    expect(store.writeCookieIdentity).toHaveBeenCalledTimes(2)
    expect(phase.writeRejected).toBe(1)
    expect(phase.importedCount).toBe(1)
  })

  it.each([
    ['app.example', true],
    ['.app.example', false]
  ])('preserves the source scope for %s', async (domain, hostOnly) => {
    const store = recordingStore()
    await writeImportedCookies(store, [
      sourceCookie({ domain, name: 'sid', partition: { status: 'unpartitioned' } })
    ])
    expect(store.writeCookieIdentity.mock.calls[0][0].hostOnly).toBe(hostOnly)
  })
  it('never dispatches an expired cookie, which would delete the existing coordinate', async () => {
    const store = recordingStore()
    const result = await writeImportedCookies(store, [
      sourceCookie({
        name: 'sid',
        expirationDate: 1,
        partition: { status: 'unpartitioned' }
      })
    ])
    expect(result).toMatchObject({ importedCount: 0, expired: 1, writeRejected: 0 })
    expect(store.writeCookieIdentity).not.toHaveBeenCalled()
  })

  it('passes source values and SameSite through without silently changing cookie policy', async () => {
    const store = recordingStore()
    await writeImportedCookies(store, [
      sourceCookie({
        name: 'legacy',
        value: 'café',
        secure: false,
        partition: { status: 'unpartitioned' }
      }),
      sourceCookie({ name: 'secure', partition: { status: 'unpartitioned' } })
    ])
    expect(
      store.writeCookieIdentity.mock.calls.map(([cookie]) => [cookie.value, cookie.sameSite])
    ).toEqual([
      ['café', 'no_restriction'],
      ['v', 'no_restriction']
    ])
  })
})
