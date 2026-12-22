import { describe, expect, it } from 'vitest'
import { normalizeLedgerLocation, ledgerLocationKey } from './ledger-locations'

const context = {
  base: { kind: 'project' as const, id: 'p1', host: 'builder' },
  rootPath: '/repo',
  platform: 'posix' as const,
  host: 'builder'
}
describe('ledger locations', () => {
  it('rejects invalid raw line suffixes and preserves explicit structured lines', () => {
    expect(() => normalizeLedgerLocation('src/a.ts:0', context)).toThrow()
    expect(
      normalizeLedgerLocation({ path: 'src/a.ts', line: 9, base: context.base }, context)
    ).toMatchObject({ path: 'src/a.ts', line: 9 })
    expect(normalizeLedgerLocation('/repo/src/a.ts:12', context)).toMatchObject({
      path: 'src/a.ts',
      line: 12,
      external: false
    })
  })
  it('marks paths outside the root as external on the owning host', () => {
    expect(normalizeLedgerLocation('/other/a.ts:7', context)).toMatchObject({
      path: '/other/a.ts',
      line: 7,
      external: true,
      host: 'builder'
    })
    expect(normalizeLedgerLocation('../outside/a.ts:12', context)).toMatchObject({
      path: '/outside/a.ts',
      line: 12,
      external: true,
      host: 'builder'
    })
  })
  it('qualifies workspace locations by host but project locations by project identity', () => {
    const a = { path: 'src/a.ts', base: { kind: 'project' as const, id: 'old' } }
    const b = { path: 'src/a.ts', base: { kind: 'project' as const, id: 'new' } }
    expect(ledgerLocationKey(a, [['old', 'new']])).toBe(ledgerLocationKey(b, [['old', 'new']]))
    expect(ledgerLocationKey({ ...a, path: 'src/A.ts' })).not.toBe(
      ledgerLocationKey({ ...a, path: 'src/a.ts' })
    )
    expect(
      ledgerLocationKey({ ...a, base: { kind: 'project', id: 'a' } }, [
        ['a', 'b'],
        ['b', 'c']
      ])
    ).toBe(
      ledgerLocationKey({ ...a, base: { kind: 'project', id: 'c' } }, [
        ['a', 'b'],
        ['b', 'c']
      ])
    )
    expect(
      ledgerLocationKey({
        path: 'src/a.ts',
        external: true,
        host: 'one',
        base: { kind: 'project', id: 'p1' }
      })
    ).not.toBe(
      ledgerLocationKey({
        path: 'src/a.ts',
        external: true,
        host: 'two',
        base: { kind: 'project', id: 'p1' }
      })
    )
  })
})
