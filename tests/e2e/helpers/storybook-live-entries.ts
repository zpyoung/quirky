import { z } from 'zod'

const nonProductionTags = [
  'prototype',
  'native-capture',
  'capture',
  'colab-collection',
  'test-only'
]

const storyEntry = z.object({
  id: z.string(),
  title: z.string(),
  type: z.string(),
  subtype: z.string().optional(),
  tags: z.array(z.string())
})

export const storyIndex = z.object({ entries: z.record(z.string(), storyEntry) })

export function isLiveStoryEntry(entry: z.infer<typeof storyEntry>): boolean {
  return (
    entry.type === 'story' &&
    entry.subtype !== 'test' &&
    !entry.tags.some((tag) => nonProductionTags.includes(tag))
  )
}
