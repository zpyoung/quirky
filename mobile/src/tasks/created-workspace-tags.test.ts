import { describe, expect, it } from 'vitest'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import { createBlankWorkspace } from './blank-workspace-create'

const CHECKOUT = 'repo-1::/w/octopus'

async function createTagged(
  replies: RpcResponse[],
  overrides: Partial<Parameters<typeof createBlankWorkspace>[0]> = {}
) {
  const client = rpcTestClient(replies)
  const result = await createBlankWorkspace({
    client,
    repoId: 'repo-1',
    baseName: 'octopus',
    createdWithAgentId: undefined,
    comment: undefined,
    tags: ['Backend', 'Phone'],
    setupDecision: 'inherit',
    nameWasGenerated: false,
    worktreeCreateIdempotency: false,
    agentLaunchSupported: false,
    ...overrides
  })
  return { result, calls: client.sendRequest.mock.calls }
}

const created = (tags?: string[]) => rpcOk({ worktree: { id: CHECKOUT, ...(tags && { tags }) } })
const tagged = (tags: string[]) => rpcOk({ worktree: { id: CHECKOUT, tags } })

describe('tags on a workspace the phone creates', () => {
  it('sends both tags with the create and writes nothing more when the host assigned them', async () => {
    // The host answers in its own casing.
    const { result, calls } = await createTagged([created(['backend', 'Phone'])])

    expect(calls).toHaveLength(1)
    expect(calls[0]?.[1]).toMatchObject({ tags: ['Backend', 'Phone'] })
    expect(result).toEqual({ worktreeId: CHECKOUT, name: 'octopus' })
  })

  it('adds only the tags the host left off, to the checkout it created', async () => {
    const { result, calls } = await createTagged([
      created(['Backend']),
      tagged(['Backend', 'Phone'])
    ])

    expect(calls.map(([method]) => method)).toEqual(['worktree.create', 'worktree.set'])
    expect(calls[1]?.[1]).toEqual({ worktree: `id:${CHECKOUT}`, addTags: ['Phone'] })
    expect(result).toEqual({ worktreeId: CHECKOUT, name: 'octopus' })
  })

  it('confirms tags through the workspace when an agent launch created it', async () => {
    const { result, calls } = await createTagged(
      [
        rpcOk({ worktreeId: CHECKOUT, outcome: { kind: 'structured' } }),
        tagged(['Backend', 'Phone'])
      ],
      { createdWithAgentId: 'claude', agentLaunchSupported: { replay: false } }
    )

    expect(calls[0]?.[0]).toBe('agent.launch')
    expect(calls[0]?.[1]).toMatchObject({ target: { create: { tags: ['Backend', 'Phone'] } } })
    expect(calls[1]?.[1]).toEqual({ worktree: `id:${CHECKOUT}`, addTags: ['Backend', 'Phone'] })
    expect(result).toEqual({ worktreeId: CHECKOUT, name: 'octopus' })
  })

  it.each([
    ['refuses the write', rpcFail('Host is shutting down')],
    ['accepts the write but drops the tags', rpcOk({ worktree: { id: CHECKOUT } })]
  ])('still opens the checkout, with a warning, when the host %s', async (_name, reply) => {
    const { result, calls } = await createTagged([created(), reply])

    expect(calls.filter(([method]) => method === 'worktree.create')).toHaveLength(1)
    expect(result).toEqual({
      worktreeId: CHECKOUT,
      name: 'octopus',
      warning: expect.stringContaining('Backend, Phone')
    })
  })

  it('leaves an untagged create as it was', async () => {
    const { calls } = await createTagged([created()], { tags: [] })

    expect(calls).toHaveLength(1)
    expect(calls[0]?.[1]).not.toHaveProperty('tags')
  })
})
