import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import type { TagEdit } from './workspace-tag-edit'
import {
  TAG_EDIT_RETRY_MS,
  WorkspaceTagEditQueue,
  tagsWithPendingEdits
} from './workspace-tag-edit-queue'

const SERVER = 'runtime:env-1' as const

function assign(
  name: string,
  assigned = true,
  extra: Partial<Extract<TagEdit, { kind: 'assign' }>> = {}
): TagEdit {
  return {
    kind: 'assign',
    host: undefined,
    rowIdentity: 'row',
    target: { worktreeId: 'wt' },
    name,
    assigned,
    ...extra
  }
}
const recolor = (name: string, color: 'red' | 'blue'): TagEdit => ({
  kind: 'recolor',
  host: undefined,
  name,
  color
})

/** A host that applies tag writes as Quirky does. */
function tagHost(tags: string[] = []) {
  const held = new Set(tags)
  return (method: string, params: unknown): RpcResponse => {
    if (method === 'worktree.set') {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the queue's own request, asserted below.
      const change = params as { addTags?: string[]; removeTags?: string[] }
      change.addTags?.forEach((tag) => held.add(tag))
      change.removeTags?.forEach((tag) => held.delete(tag))
      return rpcOk({ worktree: { tags: [...held] } })
    }
    return rpcOk({ tag: { name: 'x', color: null } })
  }
}
const settle = () => vi.advanceTimersByTimeAsync(0)
const calls = (client: ReturnType<typeof rpcTestClient>) =>
  client.sendRequest.mock.calls.map(([method, params]) => [method, params])

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe("the phone's tag edits", () => {
  it('holds edits made offline, sends only the last wish for each tag, and creates before coloring', async () => {
    const queue = new WorkspaceTagEditQueue()
    queue.add(assign('New', true, { createColor: 'blue' }))
    queue.add(recolor('New', 'red'))
    queue.add(assign('Old', false))
    queue.add(assign('Old', true))
    queue.add(assign('Old', false))
    queue.add(assign('New', true, { createColor: 'blue' }))
    expect(tagsWithPendingEdits(['Old'], 'row', queue.getStatus().pending)).toEqual(['New'])

    const client = rpcTestClient(tagHost(['Old']))
    queue.attach(client)
    await settle()
    expect(calls(client)).toEqual([
      ['worktreeTag.create', { name: 'New', color: 'blue' }],
      ['worktree.set', { worktree: 'id:wt', addTags: ['New'] }],
      ['worktreeTag.update', { name: 'New', color: 'red' }],
      ['worktree.set', { worktree: 'id:wt', removeTags: ['Old'] }]
    ])
    expect(queue.getStatus()).toEqual({ pending: [], failure: null })
  })

  it('sends an edit again after its reply was lost, over the same client', async () => {
    const queue = new WorkspaceTagEditQueue()
    let online = false
    const host = tagHost()
    const client = rpcTestClient((method, params) =>
      online ? host(method, params) : Promise.reject(new Error('Connection closed'))
    )
    const release = queue.attach(client)
    queue.add(assign('Backend'))
    await settle()
    release()
    await vi.advanceTimersByTimeAsync(TAG_EDIT_RETRY_MS * 2)
    expect(client.sendRequest).toHaveBeenCalledTimes(1)
    expect(queue.getStatus().pending).toHaveLength(1)

    online = true
    queue.attach(client)
    await settle()
    expect(queue.getStatus().pending).toEqual([])
  })

  it("keeps an unreachable server's edit, retrying it while other hosts' edits land", async () => {
    const queue = new WorkspaceTagEditQueue()
    let serverUp = false
    const host = tagHost()
    const client = rpcTestClient(host)
    client.sendRequest.mockImplementation(async (method, params, options) =>
      options?.envelope?.executionHost === SERVER && !serverUp
        ? rpcFail('Closed.', 'remote_runtime_unavailable')
        : host(method, params)
    )
    queue.add(assign('Backend', true, { host: SERVER, rowIdentity: 'server-row' }))
    queue.add(assign('Phone'))
    queue.attach(client)
    await settle()
    expect(queue.getStatus().pending.map((edit) => edit.name)).toEqual(['Backend'])

    serverUp = true
    await vi.advanceTimersByTimeAsync(TAG_EDIT_RETRY_MS)
    expect(queue.getStatus().pending).toEqual([])
  })

  it('keeps only the last wish for a tag when an earlier edit went unanswered', async () => {
    const queue = new WorkspaceTagEditQueue()
    let online = false
    let dropCall = (): void => {}
    const host = tagHost()
    const client = rpcTestClient((method, params) =>
      online
        ? host(method, params)
        : new Promise((_resolve, reject) => {
            dropCall = () => reject(new Error('Connection closed'))
          })
    )
    const release = queue.attach(client)
    queue.add(assign('Backend'))
    // Made while the first is out, so both wait once its reply is lost.
    queue.add(assign('Backend', false))
    release()
    dropCall()
    await settle()
    expect(queue.getStatus().pending).toHaveLength(2)

    queue.add(assign('Backend'))
    expect(queue.getStatus().pending).toEqual([assign('Backend')])
    online = true
    queue.attach(client)
    await settle()
    expect(calls(client).at(-1)).toEqual([
      'worktree.set',
      { worktree: 'id:wt', addTags: ['Backend'] }
    ])
    expect(queue.getStatus()).toEqual({ pending: [], failure: null })
  })

  it.each<[string, TagEdit, RpcResponse, string]>([
    [
      'an older host refuses the phone',
      recolor('Backend', 'red'),
      rpcFail('no', 'forbidden'),
      'phone'
    ],
    ['a host ignores the tags', assign('Backend'), rpcOk({ worktree: { id: 'wt' } }), 'take'],
    [
      "a host ignores a folder workspace's tags",
      assign('Backend', true, { target: { folderWorkspaceId: 'f1' } }),
      rpcOk({ folderWorkspace: { id: 'f1' } }),
      'take'
    ],
    ['the workspace is gone', assign('Backend'), rpcFail('x', 'selector_not_found'), 'no longer'],
    [
      'the folder workspace is gone',
      assign('Backend', true, { target: { folderWorkspaceId: 'f1' } }),
      rpcOk({ folderWorkspace: null }),
      'Backend: That workspace is no longer'
    ]
  ])('drops the edit and says why when %s', async (_name, edit, reply, message) => {
    const queue = new WorkspaceTagEditQueue()
    queue.attach(rpcTestClient([reply]))
    queue.add(edit)
    await settle()
    expect(queue.getStatus()).toEqual({ pending: [], failure: expect.stringContaining(message) })
  })

  it("removes a folder workspace's last tag, which its host answers without a tag list", async () => {
    const queue = new WorkspaceTagEditQueue()
    const settled = vi.fn()
    queue.onSettled(settled)
    queue.attach(rpcTestClient([rpcOk({ folderWorkspace: { id: 'f1' } })]))
    const removal = assign('Backend', false, { target: { folderWorkspaceId: 'f1' } })
    queue.add(removal)
    await settle()
    expect(settled).toHaveBeenCalledWith(removal, { kind: 'settled', tags: [] })
    expect(queue.getStatus()).toEqual({ pending: [], failure: null })
  })

  it('assigns a tag another device created first, and drops a recolor of a deleted tag', async () => {
    const queue = new WorkspaceTagEditQueue()
    queue.attach(
      rpcTestClient([
        rpcFail('tag_exists', 'tag_exists'),
        rpcOk({ worktree: { tags: ['Backend'] } }),
        rpcFail('tag_not_found', 'tag_not_found')
      ])
    )
    queue.add(assign('Backend', true, { createColor: 'red' }))
    queue.add(recolor('Gone', 'red'))
    await settle()
    expect(queue.getStatus()).toEqual({ pending: [], failure: null })
  })
})
