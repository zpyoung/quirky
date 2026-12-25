import type { Context } from '@quirky/plugin-sdk'
import { afterEach, expect, it } from 'vitest'
import type { WorkstreamProgress } from '../domain/workstream-progress'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import { workstreamAnswers } from '../paired-workstreams'
import { WorkstreamsDb } from '../store/workstreams-db'

const SHOP = 'project:shop'
const PRIVATE =
  /\/Users\/|\/work\/|worktree:|folder:|Unannounced|secret-launch|private-worker|OPS-7/

const db = new WorkstreamsDb(':memory:')
afterEach(() => db.close())

const catalog: Awaited<ReturnType<Context['projects']['catalog']>> = {
  approved: [SHOP, 'project:secret'],
  projects: [
    { id: 'shop', displayName: 'Shop', sourceRepoIds: ['shop-repo'] },
    { id: 'secret', displayName: 'Unannounced', sourceRepoIds: ['secret-repo'] }
  ],
  repos: [],
  worktrees: [
    { id: 'shop-repo::/work/shop', repoId: 'shop-repo', projectId: 'shop' },
    { id: 'secret-repo::/work/secret', repoId: 'secret-repo', projectId: 'secret' }
  ],
  folders: [],
  groups: [],
  detached: []
}

async function recorded() {
  const created = await new WorkstreamLifecycle(db, {}).create({
    operationId: 'create',
    projectKey: SHOP,
    name: 'Checkout',
    goal: 'Copy /Users/sam/plan.md then open https://example.com/shop/pull/4',
    tracker: {
      namespace: 'quirky.issues',
      projectKey: 'project:secret',
      uid: 'issue-7',
      id: 'OPS-7',
      revision: 1
    },
    attachedWorkspaces: [
      {
        workspaceId: 'worktree:secret-repo::/work/secret',
        hostId: 'local',
        repoId: 'secret-repo',
        branch: 'secret-launch',
        label: 'Unannounced',
        isFolder: false
      },
      {
        workspaceId: 'worktree:shop-repo::/work/shop',
        hostId: 'local',
        repoId: 'shop-repo',
        branch: 'checkout',
        label: 'Shop',
        isFolder: false
      }
    ]
  })
  if (created.status !== 'created') {
    throw new Error(created.reason)
  }
  const workstream = created.workstream
  const [secret, shop] = workstream.members
  if (!secret || !shop) {
    throw new Error('Missing members')
  }
  const session = (sessionId: string, memberKey: string | null) => ({
    sessionId,
    role: 'worker' as const,
    memberKey,
    hostId: 'local',
    agent: 'codex',
    model: null,
    startedAt: '2026-12-22T12:00:00Z',
    stoppedAt: null
  })
  workstream.homePath = '/Users/sam/quirky/checkout'
  workstream.homeWorkspaceId = 'folder:home'
  workstream.createdResources = [{ kind: 'folder', workspaceId: 'folder:home', hostId: 'local' }]
  workstream.sessions = [
    session('coordinator', null),
    session('shop-worker', shop.memberKey),
    session('private-worker', secret.memberKey)
  ]
  workstream.activity = [
    {
      id: 'done',
      kind: 'milestone',
      actor: 'system',
      summary: 'Completed: all tracked tasks are done.',
      payload: { completion: `[["${shop.memberKey}","${shop.workspaceId}"]]` },
      createdAt: 1
    },
    {
      id: 'linked',
      kind: 'log',
      actor: 'owner',
      summary: 'Linked issue OPS-7',
      payload: null,
      createdAt: 2
    }
  ]
  const progress: WorkstreamProgress = {
    checkedAt: 1,
    agentsIdle: false,
    members: workstream.members.map(({ memberKey, branch }) => ({
      memberKey,
      workspace: 'git',
      branch,
      review: { state: 'none' }
    })),
    sessions: [
      { sessionId: 'coordinator', state: 'active', waitingReason: null },
      { sessionId: 'shop-worker', state: 'active', waitingReason: null },
      { sessionId: 'private-worker', state: 'active', waitingReason: null },
      {
        sessionId: 'found-worker',
        memberKey: shop.memberKey,
        role: 'worker',
        agent: 'claude',
        state: 'idle',
        waitingReason: null
      }
    ],
    currentStep: 'agents-working',
    completion: { basis: 'tasks-done', fingerprint: shop.workspaceId }
  }
  return { workstream, progress }
}

it('gives a paired device no host paths, workspace IDs or members of other projects', async () => {
  const held = await recorded()
  const answersFor = (invocation: Context['invocation']) =>
    // SAFETY: preparing an answer reads only the caller and the project catalog.
    workstreamAnswers({
      invocation,
      projects: { catalog: async () => catalog }
    } as unknown as Context)

  const owner = await answersFor({ kind: 'desktop', subject: 'owner', projectKeys: [SHOP] })
  expect(owner.answer(held)).toBe(held)

  const phone = await answersFor({
    kind: 'paired-device',
    subject: 'phone',
    projectKeys: [SHOP],
    readProjectKeys: [SHOP]
  })
  const answer = phone.answer(held)
  expect(JSON.stringify([answer, phone.records([held.workstream])])).not.toMatch(PRIVATE)
  expect(answer).toMatchObject({
    workstream: {
      goal: 'Copy [redacted-path] then open https://example.com/shop/pull/4',
      tracker: null,
      members: [{ memberKey: 'member:1', label: 'Shop', branch: 'checkout' }],
      sessions: [
        { sessionId: 'coordinator', memberKey: null },
        { sessionId: 'shop-worker', memberKey: 'member:1' }
      ],
      activity: [{ id: 'done', payload: { completion: true } }]
    },
    progress: {
      members: [{ memberKey: 'member:1', branch: 'checkout' }],
      sessions: [
        { sessionId: 'coordinator' },
        { sessionId: 'shop-worker' },
        { sessionId: 'found-worker', memberKey: 'member:1' }
      ]
    }
  })
  expect(phone.answer({ ok: false, reason: 'Workstream not found.' })).toEqual({
    ok: false,
    reason: 'Workstream not found.'
  })

  const related = await answersFor({
    kind: 'paired-device',
    subject: 'phone',
    projectKeys: [SHOP],
    readProjectKeys: [SHOP, 'project:secret']
  })
  expect(related.answer(held)).toMatchObject({
    workstream: {
      tracker: { id: 'OPS-7' },
      members: [{ memberKey: 'member:0', label: 'Unannounced' }, { memberKey: 'member:1' }]
    }
  })
})
