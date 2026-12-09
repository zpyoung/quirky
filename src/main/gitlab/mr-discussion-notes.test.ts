import { expect, it } from 'vitest'
import { flattenDiscussions } from './mr-discussion-notes'

function textPosition(fields: {
  old_path: string
  new_path: string
  old_line: number | null
  new_line: number | null
}) {
  return {
    base_sha: 'base',
    start_sha: 'start',
    head_sha: 'head',
    position_type: 'text',
    ...fields
  }
}

it('places inline notes on removed lines by their old-file line', () => {
  const comments = flattenDiscussions([
    {
      id: 'removed',
      notes: [
        {
          id: 1,
          body: 'why remove this?',
          created_at: '2026-01-01T00:00:00Z',
          position: textPosition({
            old_path: 'a.ts',
            new_path: 'a.ts',
            old_line: 42,
            new_line: null
          })
        }
      ]
    },
    {
      id: 'added',
      notes: [
        {
          id: 2,
          body: 'nice',
          created_at: '2026-01-02T00:00:00Z',
          position: textPosition({ old_path: 'b.ts', new_path: 'b.ts', old_line: 3, new_line: 9 })
        }
      ]
    }
  ])

  expect(comments.map(({ id, path, line }) => ({ id, path, line }))).toEqual([
    { id: 1, path: 'a.ts', line: 42 },
    { id: 2, path: 'b.ts', line: 9 }
  ])
})
