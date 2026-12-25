import { describe, expect, it } from 'vitest'
import { hostsForRecolor, mergeHostTagCatalogs, searchTags } from './workspace-tag-catalog'

const SERVER = 'runtime:env-1' as const
const catalog = mergeHostTagCatalogs([
  {
    host: SERVER,
    tags: [
      { name: 'backend', color: 'red' },
      { name: 'Server only', color: 'teal' }
    ]
  },
  { host: undefined, tags: [{ name: 'Backend', color: 'blue' }] }
])

describe('tags joined across hosts', () => {
  it("keeps the paired computer's casing and color for a name two hosts hold", () => {
    expect(catalog).toEqual([
      { key: 'backend', name: 'Backend', color: 'blue', hosts: [undefined, SERVER] },
      { key: 'server only', name: 'Server only', color: 'teal', hosts: [SERVER] }
    ])
  })

  it('recolors a tag on a host a waiting edit is still adding it to', () => {
    expect(
      hostsForRecolor(catalog[1]!, [
        {
          kind: 'assign',
          host: undefined,
          rowIdentity: 'row',
          target: { worktreeId: 'wt' },
          name: 'server ONLY',
          assigned: true
        }
      ])
    ).toEqual([SERVER, undefined])
  })

  it('offers to create only a valid name no tag has', () => {
    expect(searchTags(catalog, ' BACKEND ')).toMatchObject({ creatable: null, exact: catalog[0] })
    expect(searchTags(catalog, ' Back ')).toMatchObject({
      creatable: 'Back',
      matches: [catalog[0]]
    })
    expect(searchTags(catalog, '  ').creatable).toBeNull()
  })
})
