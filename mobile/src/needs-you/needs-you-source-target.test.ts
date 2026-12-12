import { expect, it } from 'vitest'
import {
  needsYouSourceHref,
  needsYouSourceTarget,
  needsYouSourceUnavailable
} from './needs-you-source-target'

it('does not open a workstream or watcher mirrored from another paired owner by its bare id', () => {
  const owned = { hostId: 'runtime:other-owner' }
  const decision = {
    hostId: 'build box',
    item: {
      id: 'item-2',
      kind: 'workstream-decision',
      source: { kind: 'workstream-decision', id: 'question', workstreamId: 'ws-one' },
      ...owned
    }
  } as const
  const watcher = {
    hostId: 'build box',
    item: {
      id: 'watcher:approval',
      kind: 'heimdall-approval',
      source: { kind: 'watcher', id: 'watcher-1' },
      ...owned
    }
  } as const
  expect(needsYouSourceTarget(decision, true)).toBeNull()
  expect(needsYouSourceTarget(watcher, true)).toBeNull()
  expect(needsYouSourceUnavailable(decision, true)).toBe(true)
  expect(needsYouSourceUnavailable(watcher, true)).toBe(true)
})

it('keeps a worktree-linked item from another owner opening on that execution host', () => {
  const target = needsYouSourceTarget({
    hostId: 'build box',
    item: {
      id: 'item-3',
      kind: 'workstream-decision',
      source: {
        kind: 'workstream-decision',
        id: 'question',
        workstreamId: 'ws-one',
        worktreeId: 'wt-1'
      },
      hostId: 'runtime:other-owner'
    }
  })
  expect(target).toMatchObject({ kind: 'workspace', worktreeId: 'wt-1' })
})

it('reports an unavailable source for a legacy item without a workstream id', () => {
  expect(
    needsYouSourceUnavailable({
      hostId: 'build box',
      item: {
        id: 'item-4',
        kind: 'workstream-decision',
        source: { kind: 'workstream-decision', id: 'question' },
        hostId: 'local'
      }
    })
  ).toBe(true)
})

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
