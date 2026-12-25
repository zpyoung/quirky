import { describe, expect, it } from 'vitest'
import { lookupOwnership } from '../packages/plugin-sdk/ownership'
import { OWNERSHIP_FIXTURES } from '../packages/plugin-sdk/ownership-fixtures'

const lookupFixture = (name: string) => {
  const found = OWNERSHIP_FIXTURES.find((entry) => entry.name === name)
  if (!found) {
    throw new Error(`Missing fixture ${name}`)
  }
  return lookupOwnership(found.query, found.context)
}

describe('ownership lookup', () => {
  it.each(OWNERSHIP_FIXTURES)('$name', ({ query, context, expected }) => {
    expect(lookupOwnership(query, context)).toMatchObject(expected)
  })

  it('names the writer, its published lookup and its consumer for a competing retry loop', () => {
    expect(lookupFixture('retry loops proposed in Issues and Pipelines')).toMatchObject({
      mechanisms: [
        {
          id: 'pipelines.launch-receipt',
          authority: { provider: { plugin: 'quirky.pipelines', version: 1 } },
          readers: [{ domain: 'issues' }, { domain: 'pipelines' }],
          freshness: { state: 'current', reasons: [] }
        }
      ]
    })
  })

  it('says nothing beyond the refusal when access is missing', () => {
    for (const name of [
      'lost remote grant',
      'same checkout on an ungranted host',
      'project outside the grant'
    ]) {
      expect(lookupFixture(name), name).toEqual({ version: 1, status: 'denied' })
    }
    expect(lookupFixture('granted project without a map of its own')).toEqual(
      lookupFixture('pilot turned off')
    )
  })

  it('keeps the mechanism but not the review basis across a reconnect', () => {
    const before = lookupFixture('one writer with Issues as a consumer')
    const after = lookupFixture('remote member after a reconnect')

    expect(before).toMatchObject({
      changes: [{ matches: [{ mechanism: 'pipelines.launch-receipt' }] }, {}],
      basis: { grant: { id: 'grant-1' } }
    })
    expect(after).toMatchObject({
      changes: [{ matches: [{ mechanism: 'pipelines.launch-receipt' }] }],
      basis: { grant: { id: 'grant-2' } }
    })
  })
})
