import type { Context } from '@quirky/plugin-sdk'
import { afterAll, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { WorkstreamClose } from '../domain/workstream-close'
import { WorkstreamDecisions } from '../domain/workstream-decisions'
import type { WorkstreamProgress } from '../domain/workstream-progress'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import { workstreamAnswers } from '../paired-workstreams'
import { WorkstreamsDb } from '../store/workstreams-db'
import { dispatchWorkstreamTool, type WorkstreamServices } from '../worker-tools'
import { OwnerApprovalBrokerFake } from './owner-approval-broker-fake'

const SHOP = 'project:shop'
const PRIVATE =
  /\/Users\/|\/work\/|worktree:|folder:|Unannounced|secret-launch|private-worker|OPS-7/

const db = new WorkstreamsDb(':memory:')
afterAll(() => db.close())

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

it('asks for a paired agent under the member keys it gave, and hides other checkouts', async () => {
  const { workstream } = await recorded()
  const shop = workstream.members[1]!
  shop.kind = 'owned'
  db.updateWorkstreamCas(workstream, workstream.revision)
  const removeWorktree = vi.fn(async () => ({ status: 'removed' }))
  const broker = new OwnerApprovalBrokerFake()
  // SAFETY: showing and closing a workstream use only these ports and services.
  const context = {
    invocation: { kind: 'paired-device', subject: 'phone', projectKeys: [SHOP] },
    contracts: { 'ownerApprovals.acknowledge': 1 },
    projects: { catalog: async () => catalog },
    ownerApprovals: broker,
    sessions: { list: async () => ({ sessions: [] }) },
    workspaces: {
      inspect: async () => ({
        exists: true,
        reachable: true,
        kind: 'git',
        branch: 'checkout',
        headOid: 'a'.repeat(40),
        dirty: false,
        dirtyPaths: [],
        unpushedCommits: 0,
        merged: true,
        activeSessions: 0
      }),
      removeWorktree
    }
  } as unknown as Context
  // SAFETY: as above.
  const services = {
    db,
    closer: new WorkstreamClose(db, context),
    decisions: new WorkstreamDecisions(db, context)
  } as unknown as WorkstreamServices
  const call = (name: string, input: object = {}) =>
    dispatchWorkstreamTool(
      context,
      { method: 'call', projectKey: SHOP, name, input: { id: workstream.id, ...input } },
      services,
      async () => {}
    )
  const shown = await call('workstreams_show')
  expect(shown).toMatchObject({
    ok: true,
    value: {
      members: [{ memberKey: 'member:1' }],
      progress: { members: [{ memberKey: 'member:1' }] }
    }
  })
  const preview = await call('workstreams_close_preview')
  expect(preview).toMatchObject({
    value: { members: [{ memberKey: 'member:1', canRemove: true }] }
  })
  const { previewId } = z
    .object({ value: z.object({ previewId: z.string() }) })
    .parse(preview).value
  const asked = await call('workstreams_close_commit', {
    previewId,
    removeMemberKeys: ['member:1']
  })
  expect(asked).toMatchObject({
    ok: true,
    value: { status: 'waiting_for_owner', closed: false }
  })
  expect(removeWorktree).not.toHaveBeenCalled()
  const waiting = await call('workstreams_show')
  expect(waiting).toMatchObject({
    value: {
      decisions: [
        {
          question: expect.stringContaining('"Shop"'),
          closeRequest: { status: 'waiting_for_owner', checkouts: [{ memberKey: 'member:1' }] }
        }
      ]
    }
  })
  expect(JSON.stringify([shown, preview, asked, waiting])).not.toMatch(PRIVATE)
  expect(
    await call('workstreams_close_commit', { previewId, removeMemberKeys: ['member:0'] })
  ).toMatchObject({ ok: false, code: 'unknown_member' })

  const record = db.getWorkstream(SHOP, workstream.id)!
  record.decisions[0]!.closeRequest!.checkouts.push({
    ...record.decisions[0]!.closeRequest!.checkouts[0]!,
    memberKey: workstream.members[0]!.memberKey,
    label: 'Unannounced'
  })
  record.decisions[0]!.question += '\n- "Unannounced"'
  db.updateWorkstreamCas(record, record.revision)
  const partlyHidden = await call('workstreams_show')
  expect(partlyHidden).toMatchObject({
    value: { decisions: [{ question: 'Close workstream "Checkout" and delete 1 checkout?' }] }
  })
  expect(JSON.stringify(partlyHidden)).not.toMatch(PRIVATE)
})
