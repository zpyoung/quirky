import type { Context } from '@quirky/plugin-sdk'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { WorkstreamRecord } from '../domain/workstream-types'
import { OwnerApprovalBrokerFake } from './owner-approval-broker-fake'
import { fixture } from './workstream-job-fixture'

const SHOP = 'project:shop'
const HOUR = 60 * 60 * 1000
const head = (digit: string) => digit.repeat(40)

const askedSchema = z.object({
  ok: z.literal(true),
  value: z.object({ status: z.string(), closed: z.boolean(), decisionId: z.string() })
})

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T09:00:00Z') }))
afterEach(() => vi.useRealTimers())

async function closeFixture() {
  const f = await fixture(SHOP)
  const broker = new OwnerApprovalBrokerFake()
  const submit = vi.fn(broker.submit)
  const checkout = (branch: string, unpushedCommits: number | null) => ({
    exists: true,
    reachable: true,
    kind: 'git',
    branch,
    headOid: head('a'),
    dirty: false,
    dirtyPaths: [],
    unpushedCommits,
    merged: null,
    activeSessions: 0
  })
  const checkouts = new Map([
    ['worktree:shop-repo::/work/api', checkout('ws/api', 3)],
    ['worktree:shop-repo::/work/web', checkout('ws/web', null)]
  ])
  const repos = [{ id: 'shop-repo', projectGroupId: null }]
  const projects = [{ id: 'shop', displayName: 'Shop', sourceRepoIds: ['shop-repo'] }]
  const approved = [SHOP]
  const worktreeProject = { id: 'shop' }
  const openAgents: Awaited<ReturnType<Context['sessions']['list']>>['sessions'] = []
  const removeWorktree = vi.fn(
    async ({
      workspaceId
    }: {
      workspaceId: string
    }): Promise<{ status: string; reason?: string }> => {
      checkouts.delete(workspaceId)
      return { status: 'removed' }
    }
  )
  const readCheckout = async ({ workspaceId }: { workspaceId: string }) => {
    const found = checkouts.get(workspaceId)
    if (!found) {
      throw new Error('scope_denied')
    }
    return found
  }
  const inspect = vi.fn(readCheckout)
  const stop = vi.fn(async () => ({ status: 'stopped' }))
  const contracts: Record<string, number> = {
    'ownerApprovals.acknowledge': 1,
    'ownerApprovals.updates': 1
  }
  Object.assign(f.context, {
    contracts,
    ownerApprovals: {
      submit,
      withdraw: broker.withdraw,
      changes: broker.changes,
      acknowledge: broker.acknowledge
    },
    projects: {
      catalog: async () => ({
        approved,
        projects,
        repos,
        groups: [],
        folders: [],
        worktrees: [...checkouts.keys()].map((id) => ({
          id: id.replace('worktree:', ''),
          repoId: 'shop-repo',
          projectId: worktreeProject.id
        })),
        detached: []
      })
    },
    sessions: {
      send: f.send,
      stop,
      list: async () => ({ sessions: openAgents }),
      inspect: async () => ({ found: false })
    },
    workspaces: { inspect, removeWorktree }
  })
  const record = () => f.db.getWorkstream(SHOP, f.ws.id)!
  const edit = (change: (ws: WorkstreamRecord) => void) => {
    const ws = record()
    const revision = ws.revision
    change(ws)
    ws.revision += 1
    f.db.updateWorkstreamCas(ws, revision)
  }
  edit((ws) => {
    ws.members = [...checkouts].map(([workspaceId, { branch }], index) => ({
      memberKey: `repo:shop-repo:${index}`,
      kind: 'owned',
      workspaceId,
      hostId: 'local',
      repoId: 'shop-repo',
      branch,
      label: branch.replace('ws/', ''),
      isFolder: false,
      attachedAt: 0,
      createdByOpId: null
    }))
  })
  const as = (kind: 'desktop' | 'local-cli' | 'paired-device') => {
    // SAFETY: each caller kind has the same shape here.
    f.context.invocation = { kind, subject: kind, projectKeys: [SHOP] } as Context['invocation']
  }
  const commitClose = async (removeMemberKeys: string[]) => {
    const preview = await f.call('workstreams_close_preview', { id: f.ws.id })
    const { previewId } = z
      .object({ value: z.object({ previewId: z.string() }) })
      .parse(preview).value
    return f.call('workstreams_close_commit', { id: f.ws.id, previewId, removeMemberKeys })
  }
  as('paired-device')
  const ask = async (...members: number[]) =>
    askedSchema.parse(await commitClose(members.map((index) => `member:${index}`))).value
  const outcome = async (decisionId: string) => {
    const shown = await f.call('workstreams_show', { id: f.ws.id })
    const { decisions } = z
      .object({
        value: z.object({
          decisions: z.array(z.object({ id: z.string(), closeRequest: z.unknown().optional() }))
        })
      })
      .parse(shown).value
    return decisions.find((decision) => decision.id === decisionId)?.closeRequest
  }
  return {
    ...f,
    broker,
    submit,
    checkouts,
    repos,
    worktreeProject,
    projects,
    approved,
    openAgents,
    readCheckout,
    inspect,
    removeWorktree,
    stop,
    contracts,
    record,
    edit,
    as,
    commitClose,
    ask,
    outcome,
    questions: () => broker.shown.filter((id) => !id.startsWith('close-result:'))
  }
}

it('asks the owner, changes nothing, and closes once after an approval hours later', async () => {
  const f = await closeFixture()
  const asked = await f.ask(0, 1)
  expect(asked).toMatchObject({ status: 'waiting_for_owner', closed: false })
  expect(f.submit).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      floor: 'irreversible',
      options: [
        { id: 'close', label: 'Close and delete 2 checkouts' },
        { id: 'keep', label: 'Keep it open' }
      ],
      question: [
        'Close workstream "Compare weeks" and delete 2 checkouts?',
        "An agent on a paired device asked for this. Closing stops the workstream's agents and archives it.",
        '',
        'These checkouts would be deleted, and any terminal or chat still open in them is closed:',
        `- "api" (branch "ws/api", commit aaaaaaa): 3 commits aren't pushed.`,
        `- "web" (branch "ws/web", commit aaaaaaa): Quirky can't tell whether its commits are pushed.`,
        '',
        'If the members or these checkouts change before this runs, nothing is closed.'
      ].join('\n')
    })
  )
  await f.tick()
  expect(f.record().status).toBe('active')
  expect(f.stop).not.toHaveBeenCalled()
  expect(f.removeWorktree).not.toHaveBeenCalled()

  vi.setSystemTime(Date.now() + 5 * HOUR)
  f.broker.answer(SHOP, asked.decisionId, 'close', 'phone')
  await f.tick()
  await f.tick()
  expect(f.record()).toMatchObject({ status: 'archived', members: [] })
  expect(f.stop).toHaveBeenCalledOnce()
  expect(f.removeWorktree.mock.calls.map(([input]) => input)).toEqual([
    expect.objectContaining({
      workspaceId: 'worktree:shop-repo::/work/api',
      expectedHeadOid: head('a')
    }),
    expect.objectContaining({
      workspaceId: 'worktree:shop-repo::/work/web',
      expectedHeadOid: head('a')
    })
  ])
  expect(await f.outcome(asked.decisionId)).toMatchObject({ status: 'closed' })
  expect(await f.ask()).toMatchObject({ closed: true, decisionId: asked.decisionId })
})

type CloseFixture = Awaited<ReturnType<typeof closeFixture>>

const OTHER_AGENT: CloseFixture['openAgents'][number] = {
  sessionId: 'other',
  workspaceId: 'worktree:shop-repo::/work/web',
  workspaceName: 'web',
  agent: 'codex',
  title: 'Fix the header',
  state: 'idle',
  unavailable: null
}

it.each<[string, (f: CloseFixture) => unknown, RegExp]>([
  [
    'a checkout has another commit',
    (f) => (f.checkouts.get('worktree:shop-repo::/work/api')!.headOid = head('b')),
    /"api" is at another commit/
  ],
  [
    'a checkout is on another branch',
    (f) => (f.checkouts.get('worktree:shop-repo::/work/api')!.branch = 'main'),
    /"api" is on another branch/
  ],
  [
    'a checkout has uncommitted changes',
    (f) => (f.checkouts.get('worktree:shop-repo::/work/web')!.dirty = true),
    /"web" has uncommitted changes/
  ],
  [
    'more commits turn out not to be pushed',
    (f) => (f.checkouts.get('worktree:shop-repo::/work/api')!.unpushedCommits = 4),
    /more commits that aren't pushed/
  ],
  [
    "Quirky can no longer tell whether a checkout's commits are pushed",
    (f) => (f.checkouts.get('worktree:shop-repo::/work/api')!.unpushedCommits = null),
    /no longer tell whether the commits of "api" are pushed/
  ],
  [
    'a checkout was deleted another way',
    (f) => f.checkouts.delete('worktree:shop-repo::/work/web'),
    /"web" was already deleted/
  ],
  [
    'another agent is open in a checkout',
    (f) => f.openAgents.push(OTHER_AGENT),
    /"web" has an open agent/
  ],
  [
    'a member was added',
    (f) =>
      f.edit((ws) => {
        ws.members.push({ ...ws.members[0]!, memberKey: 'attached:0', kind: 'attached' })
      }),
    /members changed/
  ],
  [
    'the approval is more than a day old',
    () => vi.setSystemTime(Date.now() + 25 * HOUR),
    /more than a day old/
  ]
])('closes nothing and says why when %s', async (_name, change, reason) => {
  const f = await closeFixture()
  const { decisionId } = await f.ask(0, 1)
  f.broker.answer(SHOP, decisionId, 'close', 'desktop')
  change(f)
  await f.tick()
  expect(f.record().status).toBe('active')
  expect(f.stop).not.toHaveBeenCalled()
  expect(f.removeWorktree).not.toHaveBeenCalled()
  expect(await f.outcome(decisionId)).toMatchObject({
    status: 'not_closed',
    reason: expect.stringMatching(reason)
  })
  expect(f.submit).toHaveBeenLastCalledWith(
    expect.objectContaining({ informational: true, question: expect.stringMatching(reason) })
  )
})

it('keeps a declined workstream open and asks again only once something changed', async () => {
  const f = await closeFixture()
  const { decisionId } = await f.ask(0)
  f.broker.answer(SHOP, decisionId, 'keep', 'desktop')
  await f.tick()
  expect(await f.outcome(decisionId)).toMatchObject({ status: 'declined' })
  expect(await f.ask(0)).toMatchObject({ status: 'declined', decisionId })
  expect(f.record().status).toBe('active')
  expect(f.questions()).toEqual([decisionId])

  f.checkouts.get('worktree:shop-repo::/work/api')!.headOid = head('b')
  expect(await f.ask(0)).toMatchObject({ status: 'waiting_for_owner' })
  expect(f.questions()).toHaveLength(2)
})

it('shows one question at a time, however often an agent asks', async () => {
  const f = await closeFixture()
  const first = await f.ask(0, 1)
  expect(await f.ask(1, 0)).toEqual(first)
  expect(f.questions()).toEqual([first.decisionId])

  const second = await f.ask(0)
  expect(second.decisionId).not.toBe(first.decisionId)
  expect(() => f.broker.answer(SHOP, first.decisionId, 'close', 'desktop')).toThrow(
    'No open question'
  )
  expect(await f.outcome(first.decisionId)).toMatchObject({ status: 'withdrawn' })

  await f.ask(1)
  expect(await f.commitClose([])).toMatchObject({ ok: false, code: 'asked_too_often' })
})

it('uses the answer the owner gave just before another request came in', async () => {
  const f = await closeFixture()
  const { decisionId } = await f.ask(0, 1)
  f.broker.answer(SHOP, decisionId, 'close', 'desktop')
  expect(await f.ask(0)).toMatchObject({ status: 'approved', closed: false, decisionId })
  expect(f.questions()).toEqual([decisionId])
})

it('takes an approval only from the owner in Needs you', async () => {
  const f = await closeFixture()
  const { decisionId } = await f.ask(0)
  const answer = { decisionId, optionId: 'close', text: 'Approved' }
  for (const caller of ['paired-device', 'desktop'] as const) {
    f.as(caller)
    expect(await f.call('workstreams_decision_settle', { id: f.ws.id, ...answer })).toMatchObject({
      ok: false,
      code: 'owner_required'
    })
    expect(
      await f.invoke('panel.action', f.context, {
        projectKey: SHOP,
        action: 'decision.answer',
        payload: { workstreamId: f.ws.id, ...answer }
      })
    ).toMatchObject({ ok: false, code: 'owner_required' })
  }
  f.as('paired-device')
  f.broker.answer(SHOP, decisionId, 'close', 'paired-desktop')
  await f.tick()
  expect(await f.outcome(decisionId)).toMatchObject({ status: 'not_closed' })
  expect(f.record().status).toBe('active')
  expect(f.removeWorktree).not.toHaveBeenCalled()
})

it('withdraws the question when the owner closes the workstream, without asking them', async () => {
  const f = await closeFixture()
  const { decisionId } = await f.ask(0)
  f.as('desktop')
  expect(await f.commitClose([])).toMatchObject({ ok: true, value: { status: 'archived' } })
  expect(f.questions()).toEqual([decisionId])
  expect(() => f.broker.answer(SHOP, decisionId, 'close', 'desktop')).toThrow('No open question')
  f.as('paired-device')
  expect(await f.outcome(decisionId)).toMatchObject({ status: 'withdrawn' })
  expect(await f.commitClose([])).toMatchObject({ ok: false, code: 'not_active' })
})

it('says so when another close stopped the workstream without finishing', async () => {
  const f = await closeFixture()
  const { decisionId } = await f.ask(0)
  f.as('desktop')
  f.removeWorktree.mockResolvedValueOnce({ status: 'refused', reason: 'The checkout is locked.' })
  await f.commitClose(['repo:shop-repo:0'])
  expect(f.record().status).toBe('stopped')
  f.as('paired-device')
  expect(await f.outcome(decisionId)).toMatchObject({
    status: 'withdrawn',
    reason: "Another close stopped the workstream but couldn't finish."
  })
})

it('withdraws the question when the workstream is reopened', async () => {
  const f = await closeFixture()
  f.edit((ws) => {
    ws.status = 'stopped'
  })
  const { decisionId } = await f.ask(0)
  expect(await f.call('workstreams_reopen', { id: f.ws.id })).toMatchObject({ ok: true })
  await f.tick()
  expect(await f.outcome(decisionId)).toMatchObject({ status: 'withdrawn' })
  expect(() => f.broker.answer(SHOP, decisionId, 'close', 'desktop')).toThrow('No open question')
})

it('finishes a close that was cut short after a checkout was deleted', async () => {
  const f = await closeFixture()
  const { decisionId } = await f.ask(0, 1)
  f.removeWorktree.mockImplementationOnce(async ({ workspaceId }) => {
    f.checkouts.delete(workspaceId)
    throw new Error('worker_lost')
  })
  f.broker.answer(SHOP, decisionId, 'close', 'desktop')
  await f.tick()
  expect(f.record().status).toBe('closing')
  await f.tick()
  expect(f.record().status).toBe('archived')
  expect(f.removeWorktree.mock.calls.map(([{ workspaceId }]) => workspaceId)).toEqual([
    'worktree:shop-repo::/work/api',
    'worktree:shop-repo::/work/web'
  ])
})

it('goes on with an approved close after a checkout could not be read', async () => {
  const f = await closeFixture()
  const { decisionId } = await f.ask(0, 1)
  f.broker.answer(SHOP, decisionId, 'close', 'desktop')
  f.inspect.mockRejectedValue(new Error('stale_generation'))
  await f.tick()
  expect(f.record().status).toBe('active')
  expect(f.stop).not.toHaveBeenCalled()
  expect(await f.outcome(decisionId)).toMatchObject({ status: 'approved' })

  f.inspect.mockImplementation(f.readCheckout)
  f.removeWorktree.mockImplementationOnce(async ({ workspaceId }) => {
    f.checkouts.delete(workspaceId)
    f.inspect.mockRejectedValueOnce(new Error('stale_generation'))
    return { status: 'removed' }
  })
  await f.tick()
  expect(f.record().status).toBe('closing')
  await f.tick()
  expect(f.record().status).toBe('archived')
  expect(f.stop).toHaveBeenCalledOnce()
  expect(f.removeWorktree.mock.calls.map(([{ workspaceId }]) => workspaceId)).toEqual([
    'worktree:shop-repo::/work/api',
    'worktree:shop-repo::/work/web'
  ])
})

it('leaves the rest of a close to a later run when time runs out or an agent is open', async () => {
  const f = await closeFixture()
  const { decisionId } = await f.ask(0, 1)
  f.broker.answer(SHOP, decisionId, 'close', 'desktop')
  f.removeWorktree.mockImplementationOnce(async ({ workspaceId }) => {
    f.checkouts.delete(workspaceId)
    vi.setSystemTime(Date.now() + 25_000)
    return { status: 'removed' }
  })
  await f.tick()
  expect(f.record().status).toBe('closing')
  f.openAgents.push(OTHER_AGENT)
  await f.tick()
  expect(f.record().status).toBe('closing')
  expect(f.removeWorktree).toHaveBeenCalledOnce()

  f.openAgents.pop()
  await f.tick()
  expect(f.record().status).toBe('archived')
  expect(f.removeWorktree).toHaveBeenCalledTimes(2)
})

it('finishes when a deleted checkout no longer shows its project', async () => {
  const f = await closeFixture()
  const { decisionId } = await f.ask(0, 1)
  f.broker.answer(SHOP, decisionId, 'close', 'desktop')
  f.removeWorktree.mockImplementationOnce(async ({ workspaceId }) => {
    f.checkouts.delete(workspaceId)
    vi.setSystemTime(Date.now() + 25_000)
    return { status: 'removed' }
  })
  await f.tick()
  expect(f.record().status).toBe('closing')

  // only the live checkout still names its project, and the repo has two
  f.projects.splice(
    0,
    1,
    { id: 'store', displayName: 'Store', sourceRepoIds: ['shop-repo'] },
    { id: 'till', displayName: 'Till', sourceRepoIds: ['shop-repo'] }
  )
  f.approved.push('project:store', 'project:till')
  f.worktreeProject.id = 'store'
  await f.tick()
  expect(f.record().status).toBe('archived')
  expect(f.removeWorktree).toHaveBeenCalledTimes(2)
})

it('stops trying when every run is too slow to get anything done', async () => {
  const f = await closeFixture()
  const { decisionId } = await f.ask(0)
  f.broker.answer(SHOP, decisionId, 'close', 'desktop')
  Object.assign(f.context.sessions, {
    list: async () => {
      vi.setSystemTime(Date.now() + 25_000)
      return { sessions: [] }
    }
  })
  await f.tick()
  expect(f.record().status).toBe('closing')
  for (let tries = 1; tries <= 10; tries += 1) {
    await f.tick()
  }
  expect(f.record().status).toBe('stopped')
  expect(f.stop).not.toHaveBeenCalled()
  expect(f.removeWorktree).not.toHaveBeenCalled()
  expect(await f.outcome(decisionId)).toMatchObject({ status: 'partly_closed' })
})

it('stops trying when it can never tell whether a checkout was deleted, and can start again', async () => {
  const f = await closeFixture()
  f.as('desktop')
  const question = await f.request()
  f.as('paired-device')
  const { decisionId } = await f.ask(0)
  f.removeWorktree.mockRejectedValueOnce(new Error('worker_lost'))
  f.broker.answer(SHOP, decisionId, 'close', 'desktop')
  await f.tick()
  f.repos.length = 0
  for (let tries = 1; tries <= 10; tries += 1) {
    await f.tick()
  }
  expect(f.removeWorktree).toHaveBeenCalledOnce()
  expect(f.record()).toMatchObject({
    status: 'stopped',
    sessions: [{ stoppedAt: expect.any(String) }]
  })
  expect(await f.outcome(decisionId)).toMatchObject({ status: 'partly_closed' })

  f.repos.push({ id: 'shop-repo', projectGroupId: null })
  f.edit((ws) => {
    ws.homeWorkspaceId = 'quirky.workstreams:folder:compare-weeks'
  })
  f.inspect.mockResolvedValue(f.checkouts.get('worktree:shop-repo::/work/api')!)
  Object.assign(f.context.sessions, {
    launch: async () => ({
      status: 'started',
      sessionId: 'replacement',
      surface: 'chat',
      agent: 'claude',
      model: null,
      startedAt: new Date().toISOString()
    })
  })
  expect(
    await f.call('workstreams_restart', { id: f.ws.id, expectedRevision: f.record().revision })
  ).toMatchObject({ ok: true })
  await f.tick()
  expect(f.questions()).toEqual([question, decisionId, `${question}:g1`])
})

it('says that nothing was closed when the open agents cannot be read', async () => {
  const f = await closeFixture()
  Object.assign(f.context.sessions, {
    list: async () => {
      throw new Error('host_busy')
    }
  })
  expect(await f.commitClose(['member:0'])).toMatchObject({
    ok: false,
    code: 'owner_unavailable',
    message: expect.stringContaining('Nothing was closed.')
  })
  expect(f.submit).not.toHaveBeenCalled()
})

it('closes nothing on a host that cannot ask the owner', async () => {
  const f = await closeFixture()
  delete f.contracts['ownerApprovals.acknowledge']
  expect(await f.commitClose([])).toMatchObject({
    ok: false,
    code: 'owner_approval_unsupported',
    message: expect.stringContaining('Nothing was closed.')
  })
  expect(f.submit).not.toHaveBeenCalled()

  f.contracts['ownerApprovals.acknowledge'] = 1
  f.broker.revoked = true
  expect(await f.commitClose([])).toMatchObject({ ok: false, code: 'owner_unavailable' })
  expect(f.record()).toMatchObject({ status: 'active', decisions: [] })
})
