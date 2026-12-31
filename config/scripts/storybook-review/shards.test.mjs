import { describe, expect, it } from 'vitest'
import { assembleParts, shardIndices, storiesForShard } from './shards.mjs'

const jpeg = 'data:image/jpeg;base64,/9j/2Q=='
const shots = { dark: jpeg, light: jpeg }
const source = '1'.repeat(40)
const binding = 'plan-digest'

function fixture(hasBaseline = true) {
  const stories = Array.from({ length: 181 }, (_, i) => ({
    id: `button--${i}`,
    title: 'Button',
    name: `Variant ${i}`,
    status: i === 0 ? 'new' : i === 180 ? 'removed' : 'modified'
  }))
  const plan = {
    source,
    base: '2'.repeat(40),
    head: '3'.repeat(40),
    hasBaseline,
    stories,
    shards: shardIndices(stories.length)
  }
  const parts = plan.shards.map((index) => ({
    index,
    source,
    binding,
    stories: storiesForShard(plan, index).map((story) => ({
      ...story,
      before: hasBaseline && story.status !== 'new' ? shots : null,
      after: story.status === 'removed' ? null : shots
    }))
  }))
  return { plan, parts }
}

it('uses one lane for empty plans and caps large plans at six', () => {
  expect(shardIndices(0)).toEqual([0])
  expect(shardIndices(180)).toEqual([0])
  expect(shardIndices(181)).toEqual([0, 1])
  expect(shardIndices(1318)).toEqual([0, 1, 2, 3, 4, 5])
})

it('interleaves lanes and restores plan order regardless of part arrival order', async () => {
  const { plan, parts } = fixture()
  expect(parts[0].stories.map(({ id }) => id)).toEqual(
    plan.stories.filter((_, i) => i % 2 === 0).map(({ id }) => id)
  )
  expect(parts[1].stories.map(({ id }) => id)).toEqual(
    plan.stories.filter((_, i) => i % 2 === 1).map(({ id }) => id)
  )
  const assembled = await assembleParts(plan, binding, source, parts.toReversed())
  expect(assembled.map(({ id, title, name, status }) => ({ id, title, name, status }))).toEqual(
    plan.stories
  )
  expect(assembled[0]).toMatchObject({ before: null, after: shots })
  expect(assembled[1]).toMatchObject({ before: shots, after: shots })
  expect(assembled.at(-1)).toMatchObject({ before: shots, after: null })
})

describe('rejects incomplete or mismatched captures', () => {
  it.each([
    ['missing part', (parts) => parts.pop(), /missing capture part 1/i],
    ['duplicate part', (parts) => parts.push(parts[0]), /duplicate capture part 0/i],
    ['wrong plan', (parts) => (parts[0].binding = 'old-plan'), /does not match/i],
    ['wrong source', (parts) => (parts[0].source = 'old-source'), /does not match/i],
    ['missing story', (parts) => parts[0].stories.pop(), /expected 91 stories/i],
    ['wrong story', (parts) => (parts[0].stories[0].id = 'button--1'), /expected button--0/i],
    ['duplicate story', (parts) => (parts[0].stories[1].id = 'button--0'), /invalid/i],
    ['missing before', (parts) => (parts[1].stories[0].before = null), /before screenshot/i],
    ['unexpected after', (parts) => (parts[0].stories.at(-1).after = shots), /invalid/i],
    ['missing theme', (parts) => (parts[1].stories[0].after = { dark: jpeg }), /invalid/i]
  ])('%s', async (_label, mutate, error) => {
    const { plan, parts } = fixture()
    mutate(parts)
    await expect(assembleParts(plan, binding, source, parts)).rejects.toThrow(error)
  })

  it('requires the checked-out source, not the PR parent', async () => {
    const { plan, parts } = fixture()
    await expect(assembleParts(plan, binding, plan.head, parts)).rejects.toThrow(
      /checked-out source/i
    )
  })

  it('allows null before screenshots only without a baseline or for new stories', async () => {
    const { plan, parts } = fixture(false)
    const stories = await assembleParts(plan, binding, source, parts)
    expect(stories.every(({ before }) => before === null)).toBe(true)
    parts[1].stories[0].before = shots
    await expect(assembleParts(plan, binding, source, parts)).rejects.toThrow(/before screenshot/i)
  })
})
