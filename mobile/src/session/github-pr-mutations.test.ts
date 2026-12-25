import { describe, expect, it } from 'vitest'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import {
  fetchAddIssueComment,
  fetchAddPRReviewCommentReply,
  fetchDeleteIssueComment,
  fetchMergePR,
  fetchResolveReviewThread,
  fetchUpdateIssueComment,
  fetchUpdatePRTitle
} from './github-pr-mutations'

const WORKTREE_ID = 'repo-42::/path/to/wt'
const ENTERPRISE_PR_REPO = { owner: 'o', repo: 'r', host: 'github.acme.test' }
const SLUG_COMMENT = { owner: 'o', repo: 'r', commentId: 5 }

const replying = (result: unknown) => rpcTestClient([rpcOk(result)])

const rejecting = (message: string) =>
  rpcTestClient(() => {
    throw new Error(message)
  })

type Client = ReturnType<typeof rpcTestClient>

const resolveThread = (client: Client, resolve = true) =>
  fetchResolveReviewThread(client, WORKTREE_ID, { threadId: 't', resolve })

const updateTitle = (client: Client) =>
  fetchUpdatePRTitle(client, WORKTREE_ID, { prNumber: 1, title: 'New' })

const merge = (client: Client) => fetchMergePR(client, WORKTREE_ID, { prNumber: 1 })

describe('fetchResolveReviewThread / fetchUpdatePRTitle — bare-boolean host result', () => {
  it('treats an explicit true as success', async () => {
    await expect(resolveThread(replying(true))).resolves.toEqual({ ok: true })
    await expect(updateTitle(replying(true))).resolves.toEqual({ ok: true })
  })

  it('treats a missing/undefined result as failure (not success)', async () => {
    await expect(resolveThread(replying(undefined))).resolves.toMatchObject({ ok: false })
    await expect(updateTitle(replying(undefined))).resolves.toMatchObject({ ok: false })
  })

  it('treats false as failure', async () => {
    await expect(resolveThread(replying(false), false)).resolves.toMatchObject({ ok: false })
  })
})

describe('mutation transport rejection normalization', () => {
  it('normalizes a thrown sendRequest into { ok:false, error } (envelope mutations)', async () => {
    await expect(merge(rejecting('socket hung up'))).resolves.toEqual({
      ok: false,
      error: 'socket hung up'
    })
  })

  it('normalizes a thrown sendRequest for bare-boolean mutations', async () => {
    const dropped = { ok: false, error: 'connection dropped' }
    await expect(resolveThread(rejecting('connection dropped'))).resolves.toEqual(dropped)
    await expect(updateTitle(rejecting('connection dropped'))).resolves.toEqual(dropped)
  })

  it('surfaces a transport error message on a failed response', async () => {
    const client = rpcTestClient([rpcFail('permission denied', 'failed')])
    await expect(merge(client)).resolves.toEqual({ ok: false, error: 'permission denied' })
  })
})

describe('Enterprise PR repo forwarding', () => {
  const target = { prNumber: 7, prRepo: ENTERPRISE_PR_REPO }

  it.each<[string, unknown, (client: Client) => Promise<unknown>]>([
    [
      'github.updatePRTitle',
      true,
      (client) => fetchUpdatePRTitle(client, WORKTREE_ID, { ...target, title: 'New title' })
    ],
    [
      'github.addIssueComment',
      { ok: true },
      (client) => fetchAddIssueComment(client, WORKTREE_ID, { ...target, body: 'Root comment' })
    ],
    [
      'github.addPRReviewCommentReply',
      { ok: true },
      (client) =>
        fetchAddPRReviewCommentReply(client, WORKTREE_ID, {
          ...target,
          commentId: 42,
          body: 'Reply'
        })
    ]
  ])('forwards the host through %s', async (method, result, send) => {
    const client = replying(result)
    await send(client)
    expect(client.sendRequest).toHaveBeenCalledWith(
      method,
      expect.objectContaining({ prRepo: ENTERPRISE_PR_REPO })
    )
  })
})

describe('fetchUpdateIssueComment / fetchDeleteIssueComment — slug-addressed envelope', () => {
  it('sends owner/repo/commentId(+body) with the repo whose account edits, and reads the { ok } envelope', async () => {
    const comment = { ...SLUG_COMMENT, host: 'github.acme.test' }
    const editClient = replying({ ok: true })
    await expect(
      fetchUpdateIssueComment(editClient, WORKTREE_ID, { ...comment, body: 'edited' })
    ).resolves.toEqual({ ok: true })
    expect(editClient.sendRequest).toHaveBeenCalledWith('github.project.updateIssueCommentBySlug', {
      ...comment,
      body: 'edited',
      accountRepo: { repo: 'id:repo-42' }
    })

    const deleteClient = replying({ ok: true })
    await expect(fetchDeleteIssueComment(deleteClient, WORKTREE_ID, comment)).resolves.toEqual({
      ok: true
    })
    expect(deleteClient.sendRequest).toHaveBeenCalledWith(
      'github.project.deleteIssueCommentBySlug',
      { ...comment, accountRepo: { repo: 'id:repo-42' } }
    )
  })

  it('surfaces a host object error { type, message } as failure', async () => {
    const client = replying({ ok: false, error: { type: 'permission', message: 'not authorized' } })
    await expect(
      fetchUpdateIssueComment(client, WORKTREE_ID, { ...SLUG_COMMENT, body: 'x' })
    ).resolves.toEqual({
      ok: false,
      error: 'not authorized'
    })
  })

  it('normalizes a transport rejection', async () => {
    await expect(
      fetchDeleteIssueComment(rejecting('offline'), WORKTREE_ID, SLUG_COMMENT)
    ).resolves.toEqual({
      ok: false,
      error: 'offline'
    })
  })
})
