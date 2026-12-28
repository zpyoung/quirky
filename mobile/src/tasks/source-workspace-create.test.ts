import { describe, expect, it } from 'vitest'
import type { RpcResponse } from '../transport/types'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { createWorkspaceFromComposerSource } from './source-workspace-create'
import { PI_BOLT_AGENT_ID } from '../../../src/shared/plugins/pi-bolt-agent-id'
import type { MobileComposerCreateSelection } from './mobile-composer-source-types'
import { WORKTREE_CREATE_DEDUPE_TTL_LEGACY_HOST_MS } from './worktree-create-idempotency-policy'

type CreateArgs = Parameters<typeof createWorkspaceFromComposerSource>[0]
type Selection = MobileComposerCreateSelection
type WorkItem = Extract<Selection, { kind: 'work-item' }>['item']

const created = (id = 'wt'): RpcResponse => rpcOk({ worktree: { id } })
const launched = (): RpcResponse => rpcOk({ worktreeId: 'wt', outcome: { kind: 'structured' } })
const canLaunch = { agentLaunchSupported: { replay: false } }
const claude = { agent: { choice: 'claude' as const } }

function github(type: 'issue' | 'pr', number: number, extra: Partial<WorkItem> = {}): Selection {
  const item: WorkItem = {
    provider: 'github',
    type,
    number,
    title: 'Bug',
    url: 'u',
    repoId: 'repo-1',
    ...extra
  }
  return { kind: 'work-item', item }
}

const newBranch = (branchName: string): Selection => ({ kind: 'new-branch', branchName })

const offMain: Selection = {
  kind: 'branch',
  baseBranch: 'main',
  refName: 'main',
  localBranchName: 'topic',
  reuse: false,
  branchNameOverride: 'topic'
}

// Each reply answers one send; a send past the list rejects. Defaults to a blank agent, old host.
async function create(
  selection: Selection,
  overrides: Partial<CreateArgs> = {},
  replies: RpcResponse[] = [created()]
) {
  const client = rpcTestClient(replies)
  const result = await createWorkspaceFromComposerSource({
    client,
    selection,
    targetRepoId: 'repo-1',
    setupDecision: 'inherit',
    agent: { choice: 'blank' },
    workspaceName: undefined,
    note: undefined,
    worktreeCreateIdempotency: { dedupeTtlMs: WORKTREE_CREATE_DEDUPE_TTL_LEGACY_HOST_MS },
    agentLaunchSupported: false,
    ...overrides
  })
  const { calls } = client.sendRequest.mock
  return {
    result,
    methods: calls.map(([method]) => method),
    params: calls.map(([, params]) => params)
  }
}

describe('createWorkspaceFromComposerSource', () => {
  it('leaves a work item URL unsent in the Pi-Bolt chat and requests no startup terminal', async () => {
    const { methods, params } = await create(
      github('issue', 7),
      {
        agent: { choice: 'pi-bolt' },
        agentLaunchSupported: { replay: false, surface: true }
      },
      [launched()]
    )
    expect(methods).toEqual(['agent.launch'])
    expect(params[0]).toMatchObject({
      agent: PI_BOLT_AGENT_ID,
      surface: 'chat',
      prompt: { text: 'u', delivery: 'draft' }
    })
    expect(params[0]).not.toHaveProperty(['target', 'create', 'startupAgent'])
    expect(params[0]).not.toHaveProperty(['target', 'create', 'createdWithAgent'])
  })

  it.each<{
    title: string
    selection: Selection
    overrides?: Partial<CreateArgs>
    expected: object
    name?: string
  }>([
    {
      // With no workspaceName the params fall back to the "<type>-<number>" slug.
      title: 'creates a GitHub issue workspace linking the issue to its own repo',
      selection: github('issue', 7, { repoId: 'repo-9' }),
      expected: { repo: 'id:repo-9', linkedIssue: 7, displayName: 'Bug' },
      name: 'issue-7'
    },
    {
      title: 'passes composer-resolved PR base fields straight through (no re-resolve)',
      selection: {
        kind: 'work-item',
        item: {
          provider: 'github',
          type: 'pr',
          number: 3,
          title: 'Feat',
          url: 'u',
          repoId: 'repo-1'
        },
        baseBranch: 'main',
        compareBaseRef: 'origin/main',
        pushTarget: { remoteName: 'origin', branchName: 'feat-3' },
        branchNameOverride: 'feat-3'
      },
      expected: {
        linkedPR: 3,
        baseBranch: 'main',
        compareBaseRef: 'origin/main',
        branchNameOverride: 'feat-3',
        pushTarget: { remoteName: 'origin', branchName: 'feat-3' }
      }
    },
    {
      title: 'creates a Linear workspace with workspace + org routing',
      selection: {
        kind: 'work-item',
        item: {
          provider: 'linear',
          type: 'issue',
          number: 0,
          title: 'Ship it',
          url: 'https://linear.app/acme/issue/ENG-9',
          linearIdentifier: 'ENG-9',
          linearWorkspaceId: 'ws-1',
          linearOrganizationUrlKey: 'acme'
        }
      },
      expected: {
        repo: 'id:repo-1',
        linkedLinearIssue: 'ENG-9',
        linkedLinearIssueWorkspaceId: 'ws-1',
        linkedLinearIssueOrganizationUrlKey: 'acme'
      }
    },
    {
      title: 'creates a brand-new branch by name, keeping a slashy name as the branch',
      selection: newBranch('feature/login'),
      expected: {
        repo: 'id:repo-1',
        name: 'feature/login',
        branchNameOverride: 'feature/login'
      },
      name: 'feature/login'
    },
    {
      title: 'pins a custom label for a new branch selection',
      selection: newBranch('feature/login'),
      overrides: { workspaceName: '  Login work  ' },
      expected: { displayName: 'Login work', displayNameKind: 'user' }
    },
    {
      title: 'pins displayName when the name is user-edited (not auto-managed)',
      selection: github('issue', 7),
      overrides: { workspaceName: 'my-name', nameIsAutoManaged: false },
      expected: {
        name: 'my-name',
        displayName: 'my-name',
        displayNameKind: 'user',
        linkedIssue: 7
      }
    }
  ])('$title', async ({ selection, overrides, expected, name }) => {
    const { result, methods, params } = await create(selection, overrides)
    expect(result).toEqual({ worktreeId: 'wt', name: name ?? expect.any(String) })
    expect(methods).toEqual(['worktree.create'])
    expect(params[0]).toMatchObject(expected)
  })

  it('resolves a PR base as a fallback when the selection carries none', async () => {
    const { methods, params } = await create(github('pr', 4), {}, [
      rpcOk({ baseBranch: 'develop' }),
      created()
    ])
    expect(methods).toEqual(['worktree.resolvePrBase', 'worktree.create'])
    expect(params[1]).toMatchObject({ baseBranch: 'develop', linkedPR: 4 })
  })

  it.each<[string, Selection, string]>([
    ['PR', github('pr', 4), 'worktree.resolvePrBase'],
    ['MR', github('pr', 4, { provider: 'gitlab', type: 'mr' }), 'worktree.resolveMrBase']
  ])(
    'stops a linked %s create when its base cannot be resolved',
    async (_name, selection, method) => {
      const client = rpcTestClient([rpcOk({ error: 'Head branch not found.' }), created()])
      await expect(create(selection, { client })).rejects.toThrow('Head branch not found.')
      expect(client.sendRequest.mock.calls.map(([sent]) => sent)).toEqual([method])
    }
  )

  it('reuses an existing branch with a single attempt (no suffix retry)', async () => {
    const selection: Selection = {
      kind: 'branch',
      baseBranch: 'feature',
      refName: 'feature',
      localBranchName: 'feature',
      reuse: true,
      branchNameOverride: 'feature'
    }
    const { result, methods, params } = await create(selection, {}, [
      rpcFail('Branch "feature" already exists.')
    ])
    expect(result).toHaveProperty('error')
    expect(methods).toHaveLength(1)
    expect(params[0]).toMatchObject({ baseBranch: 'feature', branchNameOverride: 'feature' })
  })

  it.each<[string, Selection, Partial<CreateArgs>]>([
    ['does not pin an automatically managed branch selection without a custom label', offMain, {}],
    [
      'does not pin an auto-derived branch label even when the draft is populated',
      newBranch('topic'),
      { workspaceName: 'topic', nameIsAutoManaged: true }
    ]
  ])('%s', async (_name, selection, overrides) => {
    const { params } = await create(selection, overrides)
    expect(params[0]).not.toHaveProperty('displayName')
    expect(params[0]).not.toHaveProperty('displayNameKind')
  })

  it('creates a new branch off a ref, bumping the branch on collision', async () => {
    const { result, methods, params } = await create(offMain, {}, [
      rpcFail('already exists locally'),
      created()
    ])
    expect(result).toEqual({ worktreeId: 'wt', name: 'topic-2' })
    expect(methods).toHaveLength(2)
    expect(params[1]).toMatchObject({
      baseBranch: 'main',
      branchNameOverride: 'topic-2',
      name: 'topic-2'
    })
  })

  it.each([
    {
      title: 'routes a branch selection with an agent through agent.launch',
      selection: offMain,
      expected: { agent: 'claude', target: { create: { baseBranch: 'main', name: 'topic' } } }
    },
    {
      title: 'routes a new-branch selection with an agent through agent.launch',
      selection: newBranch('topic'),
      expected: { target: { create: { name: 'topic', branchNameOverride: 'topic' } } }
    }
  ])('$title', async ({ selection, expected }) => {
    const { result, methods, params } = await create(selection, { ...claude, ...canLaunch }, [
      launched()
    ])
    expect(result).toEqual({ worktreeId: 'wt', name: 'topic' })
    expect(methods).toEqual(['agent.launch'])
    expect(params[0]).toMatchObject(expected)
    expect(params[0]).not.toHaveProperty(['target', 'create', 'startupAgent'])
  })

  it('routes a reused branch through agent.launch without spending the retry budget', async () => {
    const selection: Selection = {
      kind: 'branch',
      baseBranch: 'main',
      refName: 'origin/topic',
      localBranchName: 'topic',
      reuse: true
    }
    const { methods } = await create(selection, { agent: { choice: 'codex' }, ...canLaunch }, [
      rpcFail('Branch "topic" already exists locally.')
    ])
    expect(methods).toEqual(['agent.launch'])
  })

  // A structured session has nowhere to hold a work item's unsent URL draft, so routing it through
  // agent.launch would submit the URL as the first turn.
  it('keeps a work-item create on worktree.create so its unsent draft survives', async () => {
    const url = 'https://github.test/acme/app/issues/7'
    const { methods, params } = await create(github('issue', 7, { url, repoId: 'repo-9' }), {
      ...claude,
      ...canLaunch
    })
    expect(methods).toEqual(['worktree.create'])
    expect(params[0]).toMatchObject({ createdWithAgent: 'claude', startupDraft: url })
  })

  // A bare startupCommand would skip the host's default `--dangerously-skip-permissions`.
  it('keeps the agent-first create for a branch selection on an old host', async () => {
    const { methods, params } = await create(newBranch('topic'), claude)
    expect(methods).toEqual(['worktree.create'])
    expect(params[0]).toMatchObject({ startupAgent: 'claude', createdWithAgent: 'claude' })
    expect(params[0]).not.toHaveProperty('startupCommand')
  })

  it('never launches for a blank choice on a capable host', async () => {
    const { methods, params } = await create(newBranch('topic'), canLaunch)
    expect(methods).toEqual(['worktree.create'])
    expect(params[0]).not.toHaveProperty('startupAgent')
  })
})
