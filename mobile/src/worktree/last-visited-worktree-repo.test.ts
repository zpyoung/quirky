import { describe, expect, it, vi } from 'vitest'

type StorageDouble = { rejection: unknown; written: string[] }

const storage = vi.hoisted((): StorageDouble => ({ rejection: null, written: [] }))

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    setItem: async (_key: string, value: string) => {
      if (storage.rejection !== null) {
        throw storage.rejection
      }
      storage.written.push(value)
    },
    removeItem: async () => undefined
  }
}))

import {
  readLastVisitedWorktreeRecord,
  readLastVisitedWorktreeRepoId,
  writeLastVisitedWorktree
} from './last-visited-worktree-repo'

/** Node reports an unhandled rejection at the end of a microtask checkpoint, so one macrotask is
 *  long enough to see it, and a listener is the only way to observe one from inside a test. */
async function unhandledRejectionsWhile(run: () => void): Promise<unknown[]> {
  const seen: unknown[] = []
  const listener = (reason: unknown) => seen.push(reason)
  process.on('unhandledRejection', listener)
  try {
    run()
    await new Promise<void>((resolve) => setImmediate(resolve))
    await new Promise<void>((resolve) => setImmediate(resolve))
  } finally {
    process.off('unhandledRejection', listener)
  }
  return seen
}

// Nothing above the write holds a catch, so a rejection must be handled where it is made.
describe('writeLastVisitedWorktree', () => {
  it('handles a store that refuses the write instead of leaving the rejection loose', async () => {
    storage.rejection = new Error('quota exceeded')
    const loose = await unhandledRejectionsWhile(() => {
      writeLastVisitedWorktree({ hostId: 'host-1', worktreeId: 'repo-2::/tmp/worktree' })
    })
    storage.rejection = null
    expect(loose).toEqual([])
  })

  it('still persists the record when the store takes it', async () => {
    storage.written.length = 0
    writeLastVisitedWorktree({ hostId: 'host-1', worktreeId: 'repo-2::/tmp/worktree' })
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(storage.written).toEqual([
      JSON.stringify({ hostId: 'host-1', worktreeId: 'repo-2::/tmp/worktree' })
    ])
  })
})

describe('last visited worktree repo', () => {
  it('extracts the repo id for the current host', () => {
    const raw = JSON.stringify({ hostId: 'host-1', worktreeId: 'repo-2::/tmp/worktree' })

    expect(readLastVisitedWorktreeRepoId(raw, 'host-1')).toBe('repo-2')
  })

  it('ignores records for another host', () => {
    const raw = JSON.stringify({ hostId: 'host-2', worktreeId: 'repo-2::/tmp/worktree' })

    expect(readLastVisitedWorktreeRepoId(raw, 'host-1')).toBeNull()
  })

  it('ignores malformed stored values', () => {
    expect(readLastVisitedWorktreeRepoId('{', 'host-1')).toBeNull()
    expect(readLastVisitedWorktreeRepoId(JSON.stringify({ hostId: 'host-1' }), 'host-1')).toBeNull()
  })
})

// Home's Resume card navigates off this record, so anything it accepts becomes a route.
describe('readLastVisitedWorktreeRecord', () => {
  const stored = (hostId: string, worktreeId?: unknown) => JSON.stringify({ hostId, worktreeId })

  it('reads a well-formed record', () => {
    expect(readLastVisitedWorktreeRecord(stored('host-1', 'repo-2::/tmp/worktree'))).toEqual({
      hostId: 'host-1',
      worktreeId: 'repo-2::/tmp/worktree'
    })
  })

  it.each([
    [
      'reads absent, truncated, and wrong-shaped payloads as no history',
      [null, '', '{"hostId":"host-1"', 'null', '"a string"', stored('host-1'), stored('host-1', 42)]
    ],
    [
      'rejects empty ids that would build a route to nowhere',
      [stored('', 'repo::/wt'), stored('host-1', '')]
    ]
  ])('%s', (_name, payloads) => {
    for (const raw of payloads) {
      expect(readLastVisitedWorktreeRecord(raw), String(raw)).toBeNull()
    }
  })
})
