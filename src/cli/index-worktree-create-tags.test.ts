import { describe, expect, it, vi } from 'vitest'
import {
  callMock,
  calledMethods,
  createParams,
  created,
  expectUsageError,
  lastJson,
  rejectNext,
  reply,
  rpcFailure,
  run,
  useCli,
  worktree
} from './cli-main-fixture'
import { RuntimeClientError } from './runtime/types'

const CREATE = 'worktree create --repo id:repo-1 --name child --no-parent --json'
const CHILD_ID = 'repo-1::/tmp/repo/child'
const TAG_HOST = { runtimeId: 'runtime-1', capabilities: ['worktree-tags.v1'] }
const REPLAY_HOST = {
  runtimeId: 'runtime-1',
  capabilities: ['worktree-tags.v1', 'worktree.create-idempotency.v1'],
  worktreeCreateIdempotency: { dedupeTtlMs: 60_000 }
}
const tagged = (...tags: string[]) => {
  const answer = created()
  return { ...answer, worktree: { ...answer.worktree, tags } }
}

describe('worktree create --tag', () => {
  useCli()

  it('leaves tags out of an untagged create and asks nothing else of the host', async () => {
    reply(created())

    await run(CREATE)

    expect(calledMethods()).toEqual(['worktree.create'])
    expect(callMock.mock.calls[0][1]).not.toHaveProperty('tags')
  })

  it('sends every tag with the create and reports the spelling the host stored', async () => {
    reply(TAG_HOST, tagged('docs', 'Needs Review'))

    await run([...CREATE.split(' '), '--tag', 'docs', '--tag', 'needs review'])

    expect(calledMethods()).toEqual(['status.get', 'worktree.create'])
    expect(callMock).toHaveBeenLastCalledWith(
      'worktree.create',
      createParams('child', { noParent: true, tags: ['docs', 'needs review'] })
    )
    expect(lastJson().result.worktree.tags).toEqual(['docs', 'Needs Review'])
  })

  it('assigns the tags by id when the host created the workspace without them', async () => {
    reply(TAG_HOST, created(), { worktree: { ...worktree('/tmp/repo/child'), tags: ['docs'] } })

    await run(`${CREATE} --tag docs`)

    expect(callMock).toHaveBeenLastCalledWith('worktree.set', {
      worktree: `id:${CHILD_ID}`,
      addTags: ['docs']
    })
    expect(lastJson().result.worktree.tags).toEqual(['docs'])
  })

  it('names the created workspace, and how to finish, when the tags cannot be assigned', async () => {
    reply(TAG_HOST, created())
    rejectNext('runtime_unavailable', 'connection closed')

    await run([...CREATE.split(' '), '--tag', 'needs review'])

    expect(calledMethods()).toEqual(['status.get', 'worktree.create', 'worktree.set'])
    const { error } = lastJson()
    expect(error).toMatchObject({
      code: 'worktree_tags_not_assigned',
      data: { worktreeId: CHILD_ID }
    })
    expect(error.data.nextSteps[0]).toContain(
      `quirky worktree set --worktree id:${CHILD_ID} --tag 'needs review'`
    )
    expect(process.exitCode).toBe(1)
  })

  it('creates nothing on a host without tags', async () => {
    reply({ runtimeId: 'runtime-1', capabilities: [] })

    await run(`${CREATE} --tag docs`)

    expect(calledMethods()).toEqual(['status.get'])
    expect(lastJson().error.code).toBe('incompatible_runtime')
  })

  it('creates nothing on a disconnected host', async () => {
    rejectNext('remote_runtime_unavailable', 'Could not connect')

    await run(`${CREATE} --tag docs`)

    expect(calledMethods()).toEqual(['status.get'])
    expect(lastJson().error.code).toBe('remote_runtime_unavailable')
  })

  it.each([
    ['an empty name', ''],
    ['a blank name', '  '],
    ['a name over the limit', 'x'.repeat(41)]
  ])('refuses %s before any request', async (_case, name) => {
    await expectUsageError([...CREATE.split(' '), '--tag', name], '--tag requires a name')
  })
})

describe('a tagged create whose reply is lost', () => {
  useCli()

  it('replays under the same key, so the host answers with the workspace it made', async () => {
    reply(REPLAY_HOST)
    rejectNext('remote_runtime_unavailable', 'connection closed')
    reply(REPLAY_HOST, tagged('docs'))

    await run(`${CREATE} --tag docs`)

    expect(calledMethods()).toEqual([
      'status.get',
      'worktree.create',
      'status.get',
      'worktree.create'
    ])
    const [first, second] = [callMock.mock.calls[1][1], callMock.mock.calls[3][1]]
    expect(first.clientMutationId).toEqual(expect.any(String))
    expect(second).toEqual(first)
    expect(lastJson().result.worktree.id).toBe(CHILD_ID)
  })

  it.each([
    ['the host restarted', { ...REPLAY_HOST, runtimeId: 'runtime-2' }, 0],
    ['the host may have dropped its record', REPLAY_HOST, 55_000]
  ])('does not send a second create when %s', async (_case, host, elapsedMs) => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
    reply(REPLAY_HOST)
    callMock.mockImplementationOnce(async () => {
      now.mockReturnValue(1_000 + elapsedMs)
      throw new RuntimeClientError('runtime_unavailable', 'connection closed')
    })
    reply(host)

    await run(`${CREATE} --tag docs`)

    expect(calledMethods()).toEqual(['status.get', 'worktree.create', 'status.get'])
    expect(lastJson().error).toMatchObject({
      code: 'worktree_create_unconfirmed',
      data: {
        nextSteps: [
          expect.stringContaining('worktree list --repo id:repo-1 --json'),
          expect.anything()
        ]
      }
    })
  })

  it('passes a refusal through without a replay', async () => {
    reply(REPLAY_HOST)
    callMock.mockRejectedValueOnce(rpcFailure({ code: 'runtime_unavailable', message: 'refused' }))

    await run(`${CREATE} --tag docs`)

    expect(calledMethods()).toEqual(['status.get', 'worktree.create'])
    expect(lastJson().error.message).toBe('refused')
  })
})

describe('worktree create --agent --tag', () => {
  useCli()

  const LAUNCH_HOST = {
    ...TAG_HOST,
    capabilities: [
      ...TAG_HOST.capabilities,
      'agent.launch.v2',
      'agent.launch.local-presentation.v1'
    ]
  }
  const launched = {
    worktreeId: CHILD_ID,
    outcome: { kind: 'terminal', handle: 'term-1' },
    receipt: {}
  }

  it('sends the tags with the launch that creates the workspace', async () => {
    reply(LAUNCH_HOST, LAUNCH_HOST, launched, {
      worktree: { ...worktree('/tmp/repo/child'), tags: ['docs'] }
    })

    await run(`${CREATE} --agent codex --tag docs`)

    expect(calledMethods()).toEqual(['status.get', 'status.get', 'agent.launch', 'worktree.show'])
    expect(callMock.mock.calls[2][1]).toMatchObject({ target: { create: { tags: ['docs'] } } })
    expect(lastJson().result.worktree.tags).toEqual(['docs'])
  })

  it('keeps the running agent in the error when its workspace could not be tagged', async () => {
    reply(LAUNCH_HOST, LAUNCH_HOST, launched, { worktree: worktree('/tmp/repo/child') })
    rejectNext('runtime_unavailable', 'connection closed')

    await run(`${CREATE} --agent codex --tag docs`)

    expect(calledMethods().filter((method) => method === 'agent.launch')).toHaveLength(1)
    expect(lastJson().error).toMatchObject({
      code: 'worktree_tags_not_assigned',
      data: { worktreeId: CHILD_ID, launch: { outcome: { handle: 'term-1' } } }
    })
  })
})
