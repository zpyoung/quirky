import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseArgs, validateCommandAndFlags } from '../args'
import { dispatch } from '../dispatch'
import { RuntimeClient } from '../runtime-client'
import { CORE_COMMAND_SPECS } from '../specs/core'

describe('repo set', () => {
  const client = new RuntimeClient('/tmp/quirky-visibility-test', 60_000, null, null)
  const reply = {
    id: 'repo-update',
    ok: true as const,
    result: { repo: { id: 'repo-1', displayName: 'My repo', path: '/tmp/repo' } },
    _meta: { runtimeId: 'test-runtime' }
  }

  function run(args: string[]) {
    const parsed = parseArgs(['repo', 'set', ...args], undefined, CORE_COMMAND_SPECS)
    validateCommandAndFlags(CORE_COMMAND_SPECS, parsed)
    return dispatch(parsed.commandPath, {
      flags: parsed.flags,
      client,
      cwd: '/tmp/another-repo',
      json: true
    })
  }

  beforeEach(() => {
    vi.spyOn(client, 'call').mockResolvedValue(reply)
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    { visibility: 'show', stored: 'show', repo: 'id:repo-1' },
    { visibility: 'hide', stored: 'hide', repo: 'name:Repo with spaces' },
    { visibility: 'inherit', stored: null, repo: String.raw`path:C:\Repos\My repo` },
    { visibility: 'show', stored: 'show', repo: 'path:/tmp/My repo' }
  ])(
    'sets $visibility for $repo without changing other fields',
    async ({ visibility, stored, repo }) => {
      await run(['--repo', repo, '--external-worktree-visibility', visibility, '--json'])

      expect(client.call).toHaveBeenCalledExactlyOnceWith('repo.update', {
        repo,
        updates: { externalWorktreeVisibility: stored }
      })
      expect(console.log).toHaveBeenCalledExactlyOnceWith(JSON.stringify(reply, null, 2))
    }
  )

  it('changes only the named tags once the host says it can hold them', async () => {
    vi.spyOn(client, 'call').mockImplementation(async (method) =>
      method === 'status.get' ? { ...reply, result: { capabilities: ['project-tags.v1'] } } : reply
    )
    await run(['--repo', 'id:repo-1', '--tag', 'backend', '--tag', 'api', '--untag', 'legacy'])
    expect(client.call).toHaveBeenLastCalledWith('repo.update', {
      repo: 'id:repo-1',
      updates: { addTags: ['backend', 'api'], removeTags: ['legacy'] }
    })
  })

  it('refuses to tag through a host that would drop the tags', async () => {
    vi.spyOn(client, 'call').mockResolvedValue({
      ...reply,
      result: { capabilities: ['worktree-tags.v1'] }
    })
    await expect(run(['--repo', 'id:repo-1', '--tag', 'backend'])).rejects.toMatchObject({
      code: 'incompatible_runtime'
    })
    expect(client.call).toHaveBeenCalledExactlyOnceWith('status.get')
  })

  it.each([
    { args: ['--repo', 'id:repo-1'], message: 'Missing required --external-worktree-visibility' },
    {
      args: ['--repo', 'id:repo-1', '--external-worktree-visibility'],
      message: '--external-worktree-visibility requires a value'
    },
    {
      args: ['--repo', 'id:repo-1', '--external-worktree-visibility='],
      message: 'Missing required --external-worktree-visibility'
    },
    { args: ['--external-worktree-visibility', 'show'], message: 'Missing required --repo' },
    {
      args: ['--repo', 'id:repo-1', '--external-worktree-visibility', 'visible'],
      message: '--external-worktree-visibility must be show, hide, or inherit.'
    }
  ])('rejects $args before calling the runtime', async ({ args, message }) => {
    await expect(run(args)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining(message)
    })
    expect(client.call).not.toHaveBeenCalled()
  })
})
