import { expect, it } from 'vitest'
import { selectPublishedWireBaseline } from './wire-compat-baseline.mjs'

function release(tag_name, published_at, draft = false) {
  return { tag_name, published_at, draft }
}

it('uses the newest publication outside the candidate, ignoring drafts, invalid tags and candidate aliases', () => {
  const releases = [
    release('v2026.1224.0', '2026-12-24T01:00:00Z'),
    release('v2026.1229.0', '2026-12-29T01:00:00Z', true),
    release('nightly', '2026-12-29T02:00:00Z'),
    release('v2026.1228.0-rc.2.zy01', '2026-12-28T01:00:00Z'),
    release('v2026.1228.0', '2026-12-28T02:00:00Z')
  ]
  const commitForTag = (tag) => (tag === 'v2026.1228.0' ? 'candidate' : tag)
  expect(selectPublishedWireBaseline(releases, 'candidate', commitForTag)).toEqual({
    tag: 'v2026.1228.0-rc.2.zy01',
    sha: 'v2026.1228.0-rc.2.zy01'
  })
})

it('fails if published release evidence is missing or only points at the candidate', () => {
  const releases = [
    release('v1.9.0', '2026-12-23T01:00:00Z'),
    release('v2026.1229.0', '2026-12-29T01:00:00Z'),
    release('v2026.1230.0', null)
  ]
  expect(() => selectPublishedWireBaseline(releases, 'candidate', () => 'candidate')).toThrow(
    /no published .* outside candidate/i
  )
})
