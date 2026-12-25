import { describe, expect, it, vi } from 'vitest'
import { dispatchReviewedStart, type LoopStartsPort } from './plugin-reviewed-starts'
import {
  catalog,
  FOLDER,
  OTHER_WORKTREE,
  PLUGIN_KEY,
  PROJECT,
  reviewedStartPlugin,
  WORKTREE
} from './plugin-reviewed-starts.test-support'

const DRAFT = {
  operationId: 'op-1',
  projectKey: PROJECT,
  workspaceId: `worktree:${WORKTREE}`,
  name: 'Fix tests',
  prompt: 'Fix them'
}

function loops(grants = [PROJECT, FOLDER]) {
  const open = vi.fn<LoopStartsPort['open']>(async () => 'opened')
  const read = vi.fn<LoopStartsPort['read']>(async () => ({ state: 'draft' }))
  const current = { grants }
  const call = (
    method: 'sessions.draftLoop' | 'sessions.loopStart',
    input: unknown,
    subject = reviewedStartPlugin()
  ) =>
    dispatchReviewedStart(
      subject,
      method,
      input,
      {
        catalog,
        loopStarts: { open, read },
        projectGrants: () => ({ [PLUGIN_KEY]: current.grants })
      },
      () => {}
    )
  return { open, read, current, call }
}

describe('sessions.draftLoop', () => {
  it.each([
    [PROJECT, `worktree:${WORKTREE}`, WORKTREE],
    [FOLDER, FOLDER, FOLDER]
  ])('opens a draft of %s in its workspace', async (projectKey, workspaceId, worktreeId) => {
    const { call, open } = loops()
    const { operationId, name, prompt } = DRAFT

    expect(await call('sessions.draftLoop', { ...DRAFT, projectKey, workspaceId })).toEqual({
      result: 'opened'
    })
    expect(open).toHaveBeenCalledExactlyOnceWith({
      pluginKey: PLUGIN_KEY,
      projectKey,
      operationId,
      name,
      prompt,
      worktreeId
    })
  })

  it.each([
    ['another project', OTHER_WORKTREE],
    ['another granted project', FOLDER],
    ["the plugin's own folder", `${PLUGIN_KEY}:folder:home`]
  ])('refuses a workspace of %s', async (_where, workspaceId) => {
    const { call, open } = loops()

    await expect(call('sessions.draftLoop', { ...DRAFT, workspaceId })).rejects.toThrow(
      'scope_denied'
    )
    expect(open).not.toHaveBeenCalled()
  })

  it.each([
    ['without the contract', reviewedStartPlugin({ contract: false })],
    ['that cannot check its drafts', reviewedStartPlugin({ draftCheck: false })]
  ])('refuses a plugin %s', async (_which, subject) => {
    const { call, open } = loops()

    await expect(call('sessions.draftLoop', DRAFT, subject)).rejects.toThrow('unsupported_contract')
    expect(open).not.toHaveBeenCalled()
  })
})

describe('sessions.loopStart', () => {
  it('withdraws only when asked, and stops answering once the project is withdrawn', async () => {
    const { call, read, current } = loops()
    const operation = { operationId: DRAFT.operationId, projectKey: PROJECT }

    expect(await call('sessions.loopStart', operation)).toEqual({ state: 'draft' })
    await call('sessions.loopStart', { ...operation, withdraw: true })
    const key = { ...operation, pluginKey: PLUGIN_KEY }
    expect(read.mock.calls).toEqual([
      [key, false],
      [key, true]
    ])

    read.mockImplementationOnce(async () => {
      current.grants = []
      return { state: 'started', loopId: 'loop-1', name: 'Fix tests' }
    })
    await expect(call('sessions.loopStart', operation)).rejects.toThrow('scope_denied')
  })
})
