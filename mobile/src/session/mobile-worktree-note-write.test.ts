import { describe, expect, it, vi } from 'vitest'
import type { DiffComment } from '../../../src/shared/diff-comment-types'
import { saveMobileWorktreeNotes } from './mobile-session-write-operations'

function note(id: string): DiffComment {
  return {
    id,
    worktreeId: 'workspace-1',
    filePath: 'src/app.ts',
    lineNumber: 1,
    side: 'modified',
    body: id,
    createdAt: 1
  }
}

describe('mobile review note writes', () => {
  it('preserves a newly arrived note when a legacy host ignores a delta', async () => {
    const newNote = note('new')
    const concurrent = note('concurrent')
    let persisted = [note('remove'), concurrent]
    const sendRequest = vi.fn(async (_method: string, params?: unknown) => {
      if (
        params &&
        typeof params === 'object' &&
        'diffComments' in params &&
        Array.isArray(params.diffComments)
      ) {
        persisted = params.diffComments
      }
      return {
        id: 'reply',
        ok: true as const,
        result: { worktree: { id: 'workspace-1', diffComments: persisted } }
      }
    })

    await saveMobileWorktreeNotes(
      { sendRequest },
      'workspace-1',
      { upsert: [newNote], remove: ['remove'] },
      'Save failed'
    )

    expect(persisted).toEqual([concurrent, newNote])
  })

  it('does not replace notes when a legacy host cannot identify the target record', async () => {
    const sendRequest = vi.fn().mockResolvedValue({
      id: 'reply',
      ok: true,
      result: { worktree: { id: 'another-workspace', diffComments: [note('unrelated')] } }
    })

    await expect(
      saveMobileWorktreeNotes(
        { sendRequest },
        'workspace-1',
        { upsert: [note('new')], remove: [] },
        'Save failed'
      )
    ).rejects.toThrow('The workspace host did not return its review notes.')
    expect(sendRequest).toHaveBeenCalledOnce()
  })

  it('never retries a delivered snapshot as an unconditional overwrite on an older host', async () => {
    const sendRequest = vi.fn().mockResolvedValue({
      id: 'reply',
      ok: true,
      result: {
        diffCommentChangesApplied: true,
        worktree: { id: 'workspace-1', diffComments: [note('edited elsewhere')] }
      }
    })
    await expect(
      saveMobileWorktreeNotes(
        { sendRequest },
        'workspace-1',
        { upsert: [], remove: [], removeDelivered: [note('sent')] },
        'Save failed'
      )
    ).rejects.toThrow('could not safely clear')
    expect(sendRequest).toHaveBeenCalledOnce()
  })
})
