import { describe, expect, it } from 'vitest'
import { mergeTagCatalogs } from './merge-tag-catalogs'

describe('mergeTagCatalogs', () => {
  it('joins hosts by normalized name and lets the local host decide casing and color', () => {
    const merged = mergeTagCatalogs([
      { hostKey: 'env-1', tags: [{ name: 'Urgent', color: 'blue', createdAt: 5 }] },
      {
        hostKey: 'local',
        tags: [
          { name: 'urgent', color: 'red', createdAt: 9 },
          { name: 'docs', color: null, createdAt: 1 }
        ]
      }
    ])
    expect(merged).toEqual([
      { key: 'docs', name: 'docs', color: null, createdAt: 1, hostKeys: ['local'] },
      { key: 'urgent', name: 'urgent', color: 'red', createdAt: 5, hostKeys: ['local', 'env-1'] }
    ])
  })

  it('takes a remote-only tag as that host names it', () => {
    expect(
      mergeTagCatalogs([
        { hostKey: 'env-1', tags: [{ name: 'Flaky CI', color: 'amber', createdAt: 2 }] }
      ])
    ).toEqual([
      { key: 'flaky ci', name: 'Flaky CI', color: 'amber', createdAt: 2, hostKeys: ['env-1'] }
    ])
  })
})
