import { expect, it } from 'vitest'
import { needsYouSourceHref, needsYouSourceTarget } from './needs-you-source-target'

it('opens a decision or escalation on its paired owner without needing a worktree', () => {
  for (const kind of ['workstream-decision', 'workstream-escalation'] as const) {
    const target = needsYouSourceTarget(
      {
        hostId: 'build box',
        item: {
          id: 'item-1',
          kind,
          source: { kind, id: 'question', workstreamId: 'ws/one' },
          hostId: 'local'
        }
      },
      true
    )
    if (target === null) {
      throw new Error('Expected a source link for the workstream')
    }
    expect(needsYouSourceHref(target)).toBe('/h/build%20box/workstream/ws%2Fone')
  }
})

it('focuses a workspaceless watcher item on its own paired host from the avatar tab', () => {
  const row = {
    hostId: 'build box',
    item: {
      id: 'watcher:approval',
      kind: 'heimdall-approval',
      source: { kind: 'watcher', id: 'watcher-1' },
      hostId: 'local'
    }
  } as const
  const target = needsYouSourceTarget(row, true)
  if (target === null) {
    throw new Error('Expected a source link for the watcher')
  }
  expect(needsYouSourceHref(target)).toBe('/needs-you?hostId=build%20box&itemId=watcher%3Aapproval')
  expect(needsYouSourceTarget(row)).toBeNull()
})
