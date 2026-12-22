import { describe, expect, it, vi } from 'vitest'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { MobileDiffReviewQueueItem } from './mobile-diff-review-queue'
import { loadMobileDiffReviewDiff } from './mobile-diff-review-loaders'
import * as diffLines from './mobile-diff-lines'

const DELETED_ITEM: MobileDiffReviewQueueItem = {
  key: 'unstaged\0unstaged\0\0deleted.ts',
  scope: 'unstaged',
  area: 'unstaged',
  filePath: 'deleted.ts',
  status: 'deleted',
  title: 'deleted.ts',
  subtitle: 'Unstaged',
  canStage: true,
  canUnstage: false,
  canDiscard: true,
  isGeneratedOrLockFile: false,
  diffIdentity: 'deleted-diff',
  noteCount: 0,
  unsentNoteCount: 0,
  staleNoteCount: 0,
  isReviewed: false,
  changedSinceReview: false
}

function load(
  client: ReturnType<typeof rpcTestClient>,
  item: MobileDiffReviewQueueItem = DELETED_ITEM,
  signal?: AbortSignal
) {
  return loadMobileDiffReviewDiff({
    client,
    worktreeId: 'wt-1',
    item,
    branchCompare: null,
    ...(signal ? { signal } : {})
  })
}

describe('loadMobileDiffReviewDiff', () => {
  it.each([
    [
      'shows the too-large state for an oversized deleted diff',
      'diff_too_large',
      'Diff too large',
      'too-large'
    ],
    [
      'keeps the deleted fallback for hosts that cannot return deleted content',
      'internal_error',
      'Unable to read deleted file',
      'deleted'
    ]
  ])('%s', async (_name, code, message, kind) => {
    const client = rpcTestClient([rpcFail(message, code)])
    await expect(load(client)).resolves.toEqual({ kind, itemKey: DELETED_ITEM.key })
  })

  it('uses the selected commit and first parent to preview a deleted image', async () => {
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/l8sm7wAAAABJRU5ErkJggg=='
    const commit = { oid: '1'.repeat(40), parentOid: '2'.repeat(40) }
    const client = rpcTestClient([
      rpcOk({
        kind: 'binary',
        isImage: true,
        mimeType: 'image/png',
        originalContent: png,
        modifiedContent: ''
      })
    ])
    await expect(
      load(client, {
        ...DELETED_ITEM,
        filePath: 'deleted.png',
        scope: 'branch',
        area: 'branch',
        commit
      })
    ).resolves.toEqual({
      kind: 'image',
      itemKey: DELETED_ITEM.key,
      dataUri: `data:image/png;base64,${png}`
    })
    expect(client.sendRequest).toHaveBeenCalledWith('git.commitDiff', {
      worktree: 'id:wt-1',
      filePath: 'deleted.png',
      commitOid: commit.oid,
      parentOid: commit.parentOid
    })
  })

  it('skips projection for a reply whose load was abandoned', async () => {
    const buildDiff = vi.spyOn(diffLines, 'buildMobileDiffLines')
    const controller = new AbortController()
    controller.abort()
    const reply = rpcOk({ kind: 'text', originalContent: 'old', modifiedContent: 'new' })
    await expect(
      load(rpcTestClient([reply]), { ...DELETED_ITEM, status: 'modified' }, controller.signal)
    ).resolves.toEqual({ kind: 'idle' })
    expect(buildDiff).not.toHaveBeenCalled()
  })
})
