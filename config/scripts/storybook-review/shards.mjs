import { validateReview } from './publish.mjs'

export function shardIndices(storyCount) {
  return Array.from({ length: Math.max(1, Math.min(6, Math.ceil(storyCount / 180))) }, (_, i) => i)
}

export function requirePlanSource(plan, source) {
  if (plan.source !== source) {
    throw new Error(
      `Storybook plan source ${plan.source} does not match checked-out source ${source}`
    )
  }
}

export function storiesForShard(plan, index) {
  const stories = []
  for (let i = index; i < plan.stories.length; i += plan.shards.length) {
    stories.push(plan.stories[i])
  }
  return stories
}

export async function assembleParts(plan, binding, source, parts) {
  requirePlanSource(plan, source)
  const stories = []
  const seen = new Set()
  const ids = new Set()
  for await (const part of parts) {
    const { index, stories: captured } = part
    if (!plan.shards.includes(index)) {
      throw new Error(`Unexpected Storybook capture part ${index}`)
    }
    if (seen.has(index)) {
      throw new Error(`Duplicate capture part ${index}`)
    }
    seen.add(index)
    if (part.binding !== binding || part.source !== source) {
      throw new Error(`Storybook capture part ${index} does not match the plan and source`)
    }
    const count = Math.ceil((plan.stories.length - index) / plan.shards.length)
    if (!Array.isArray(captured) || captured.length !== count) {
      throw new Error(`Storybook capture part ${index}: expected ${count} stories`)
    }
    validateReview({ base: plan.base, head: plan.head, stories: captured }, plan.head)
    for (let i = 0; i < captured.length; i++) {
      const position = index + i * plan.shards.length
      const story = captured[i]
      const expected = plan.stories[position]
      if (
        story.id !== expected.id ||
        story.title !== expected.title ||
        story.name !== expected.name ||
        story.status !== expected.status
      ) {
        throw new Error(`Storybook capture part ${index}: expected ${expected.id} at position ${i}`)
      }
      if (ids.has(story.id)) {
        throw new Error(`Duplicate captured story ${story.id}`)
      }
      ids.add(story.id)
      if ((story.before !== null) !== (plan.hasBaseline && story.status !== 'new')) {
        throw new Error(
          `Unexpected before screenshot data for ${story.id} in capture part ${index}`
        )
      }
      stories[position] = story
    }
  }
  for (const index of plan.shards) {
    if (!seen.has(index)) {
      throw new Error(`Missing capture part ${index}`)
    }
  }
  return stories
}
