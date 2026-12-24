import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, expect, it, type Mock, vi } from 'vitest'
import { z } from 'zod'
import { WorkstreamClose } from '../domain/workstream-close'
import { WorkstreamDecisions } from '../domain/workstream-decisions'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import { WorkstreamsDb } from '../store/workstreams-db'
import plugin from '../worker'
import { OwnerApprovalBrokerFake } from './owner-approval-broker-fake'

// packed plugin tests cannot import the host's CLI parser.
const toolResult = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), value: z.json() }),
  z.object({ ok: z.literal(false), code: z.string(), message: z.string() })
])

const manifest = JSON.parse(
  readFileSync(new URL('../../quirky-plugin.json', import.meta.url), 'utf8')
)
const commands = [
  ...manifest.contributes.commands.map((command: { id: string }) => command.id),
  ...manifest.contributes.provides.map((provider: { handler: string }) => provider.handler)
]

const cleanups: (() => void)[] = []
afterEach(() => {
  plugin.dispose?.()
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

async function fixture(projectKey = 'folder:digest') {
  const dir = mkdtempSync(join(tmpdir(), 'workstream-answers-'))
  const db = new WorkstreamsDb(join(dir, 'workstreams.db'))
  cleanups.push(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const created = await new WorkstreamLifecycle(db, {}).create({
    operationId: 'create',
    projectKey,
    name: 'Compare weeks',
    liaisonEnabled: false,
    launchOrchestrator: false
  })
  if (created.status !== 'created') {
    throw new Error('Could not create test workstream')
  }
  const ws = created.workstream
  ws.orchestratorSessionId = 'remote-coordinator'
  ws.ownerHostId = 'ssh:builder'
  ws.sessions.push({
    sessionId: 'remote-coordinator',
    role: 'orchestrator',
    memberKey: null,
    hostId: 'ssh:builder',
    agent: 'claude',
    model: null,
    startedAt: new Date(0).toISOString(),
    stoppedAt: null
  })
  db.updateWorkstreamCas(ws, ws.revision)
  const submit = vi.fn<Context['ownerApprovals']['submit']>(async (input) => {
    z.string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
      .parse(input.operationId)
    return {
      status: 'pending',
      approvalId: `approval:${input.correlationId}`,
      correlationId: input.correlationId
    }
  })
  const withdraw = vi.fn<Context['ownerApprovals']['withdraw']>(async () => ({ withdrawn: true }))
  const changes = vi.fn<Context['ownerApprovals']['changes']>(async () => ({
    items: [],
    cursor: null
  }))
  const send = vi.fn<Context['sessions']['send']>(async () => ({ status: 'sent' }))
  const checkpoint = vi.fn(async (_input: { checkpoint: unknown; dueAt?: number }) => ({}))
  // SAFETY: these commands use only the scoped ports supplied by this fixture.
  const context = {
    invocation: { kind: 'desktop', subject: 'owner', projectKeys: [projectKey] },
    projects: { catalog: async () => ({ approved: [projectKey] }) },
    profile: { directory: async () => ({ path: dir, generation: 'test' }) },
    ownerApprovals: { submit, withdraw, changes },
    sessions: { send },
    jobs: { checkpoint }
  } as unknown as Context
  const invoke = await preparePlugin(plugin, commands)
  const call = async (name: string, input: Record<string, unknown>) =>
    toolResult.parse(
      await invoke('tools.dispatch', context, { method: 'call', projectKey, name, input })
    )
  const request = async (question = 'What should the week page compare?', operationId?: string) => {
    const result = await call('workstreams_decision_request', {
      id: ws.id,
      operationId,
      question,
      options: [{ id: 'counts', label: 'Change counts, total and per repo' }]
    })
    return z.object({ value: z.object({ decision: z.object({ id: z.string() }) }) }).parse(result)
      .value.decision.id
  }
  const tick = () =>
    invoke('job.tick', context, {
      lease: { jobId: 'approval-sync', token: 'lease' },
      job: { checkpoint: checkpoint.mock.lastCall?.[0]?.checkpoint ?? null }
    })
  return {
    db,
    ws,
    projectKey,
    context,
    call,
    invoke,
    request,
    tick,
    submit,
    withdraw,
    changes,
    send,
    checkpoint
  }
}

it('returns valid CLI receipts so successful requests and settlements are not retried as failures', async () => {
  const f = await fixture()
  const decisionId = await f.request(undefined, 'scope-question')
  expect(await f.request(undefined, 'scope-question')).toBe(decisionId)
  expect(await f.request()).toBe(decisionId)
  expect(f.submit).toHaveBeenCalledTimes(1)
  expect(f.db.getWorkstream(f.projectKey, f.ws.id)?.decisions).toHaveLength(1)

  expect(
    await f.call('workstreams_decision_settle', {
      id: f.ws.id,
      decisionId,
      optionId: 'invalid'
    })
  ).toMatchObject({ ok: false, code: 'invalid_option', message: expect.any(String) })
  expect(f.send).not.toHaveBeenCalled()

  expect(
    await f.call('workstreams_decision_settle', {
      id: f.ws.id,
      decisionId,
      optionId: 'counts',
      text: 'Keep the same weekdays.'
    })
  ).toMatchObject({ ok: true, value: { decision: { id: decisionId, state: 'settled' } } })
  expect(f.withdraw).toHaveBeenCalledExactlyOnceWith({
    projectKey: f.projectKey,
    correlationId: decisionId
  })
  expect(f.send).toHaveBeenCalledExactlyOnceWith({
    operationId: expect.any(String),
    projectKey: f.projectKey,
    sessionId: 'remote-coordinator',
    prompt: expect.stringContaining('Choice: Change counts, total and per repo')
  })
  expect(f.send.mock.calls[0]?.[0].prompt).toContain('Answer: Keep the same weekdays.')
  expect(
    await f.call('workstreams_decision_settle', {
      id: f.ws.id,
      decisionId,
      text: 'A competing answer'
    })
  ).toMatchObject({ ok: false, code: 'already_settled' })
  await f.tick()
  expect(f.send).toHaveBeenCalledTimes(1)
  expect(f.withdraw).toHaveBeenCalledTimes(1)
})

it.each(['What should the week page compare?', 'Which days should be compared?'])(
  'keeps reused request ids separate across workstreams: %s',
  async (question) => {
    const f = await fixture()
    const first = await f.request(undefined, 'scope-question')
    const sibling = await new WorkstreamLifecycle(f.db, {}).create({
      operationId: 'create-sibling',
      projectKey: f.projectKey,
      name: 'Compare days',
      liaisonEnabled: false,
      launchOrchestrator: false
    })
    if (sibling.status !== 'created') {
      throw new Error('Could not create sibling workstream')
    }
    const input = {
      id: sibling.workstream.id,
      operationId: 'scope-question',
      question,
      options: [{ id: 'counts', label: 'Change counts, total and per repo' }]
    }
    const result = await f.call('workstreams_decision_request', input)
    const decisions = f.db.getWorkstream(f.projectKey, sibling.workstream.id)?.decisions
    expect(result).toMatchObject({
      ok: true,
      value: { decision: { question }, workstream: { id: sibling.workstream.id } }
    })
    expect(decisions).toHaveLength(1)
    expect(decisions?.[0]?.id).not.toBe(first)
    expect(await f.call('workstreams_decision_request', input)).toEqual(result)
    expect(f.db.getWorkstream(f.projectKey, f.ws.id)?.decisions).toHaveLength(1)
    expect(f.submit).toHaveBeenCalledTimes(2)
  }
)

it('files a different question when a coordinator reuses a settled request id', async () => {
  const f = await fixture()
  const first = await f.request(undefined, 'decision-1')
  await f.call('workstreams_decision_settle', {
    id: f.ws.id,
    decisionId: first,
    optionId: 'counts'
  })
  expect(await f.request(undefined, 'decision-1')).toBe(first)
  const second = await f.request('Which days should be compared?', 'decision-1')
  expect(second).not.toBe(first)
  expect(await f.request('Which days should be compared?', 'decision-1')).toBe(second)
  expect(f.db.getWorkstream(f.projectKey, f.ws.id)?.decisions).toMatchObject([
    { id: first, state: 'settled', question: 'What should the week page compare?' },
    { id: second, state: 'waiting-on-you', question: 'Which days should be compared?' }
  ])
  expect(f.submit).toHaveBeenCalledTimes(2)
})

it('does not replay a request id when its choices or decision floor change', async () => {
  const f = await fixture()
  await f.request(undefined, 'scope-question')
  for (const variation of [
    { options: [{ id: 'categories', label: 'By category' }] },
    {
      options: [{ id: 'counts', label: 'Change counts, total and per repo' }],
      floor: 'scope-change'
    }
  ]) {
    expect(
      await f.call('workstreams_decision_request', {
        id: f.ws.id,
        operationId: 'scope-question',
        question: 'What should the week page compare?',
        ...variation
      })
    ).toMatchObject({ ok: true })
  }
  expect(f.db.getWorkstream(f.projectKey, f.ws.id)?.decisions).toMatchObject([
    { options: [{ id: 'counts' }], floor: null },
    { options: [{ id: 'categories' }], floor: null },
    { options: [{ id: 'counts' }], floor: 'scope-change' }
  ])
  expect(f.submit).toHaveBeenCalledTimes(3)
})

it.each(['scope question', 'x'.repeat(120), '決定 '.repeat(128)])(
  'accepts a caller request id without passing invalid tokens to owner approvals: %s',
  async (operationId) => {
    const f = await fixture()
    const decisionId = await f.request(undefined, operationId)
    expect(f.db.getWorkstream(f.projectKey, f.ws.id)?.decisions).toMatchObject([
      { id: decisionId, state: 'waiting-on-you' }
    ])
    expect(await f.request(undefined, operationId)).toBe(decisionId)
    expect(f.submit).toHaveBeenCalledTimes(1)
  }
)

it('delivers an answer from the paired phone panel and clears its approval', async () => {
  const f = await fixture()
  const decisionId = await f.request()
  f.context.invocation = { kind: 'paired-device', subject: 'phone', projectKeys: [f.projectKey] }
  expect(
    await f.invoke('panel.action', f.context, {
      projectKey: f.projectKey,
      action: 'decision.answer',
      payload: {
        workstreamId: f.ws.id,
        decisionId,
        optionId: 'counts',
        text: 'Use matching weekdays.'
      }
    })
  ).toMatchObject({ ok: true, decision: { state: 'settled', answeredBy: 'phone' } })
  expect(f.withdraw).toHaveBeenCalledExactlyOnceWith({
    projectKey: f.projectKey,
    correlationId: decisionId
  })
  expect(f.send.mock.calls[0]?.[0].prompt).toContain('Use matching weekdays.')
})

it('reads answers past the first approval page and wakes the existing coordinator without the panel open', async () => {
  const f = await fixture('project:digest')
  const first = await f.request('What should the week page compare?')
  const second = await f.request('Which days should be compared?')
  const resolution = (correlationId: string, cursor: string) => ({
    cursor,
    approvalId: `approval:${correlationId}`,
    correlationId,
    projectKey: f.projectKey,
    state: 'answered' as const,
    optionId: 'counts',
    text: 'Only matching weekdays.',
    actor: 'paired-device',
    resolvedAt: Date.now()
  })
  f.changes.mockImplementation(async ({ cursor }) => {
    if (!cursor) {
      return {
        items: Array.from({ length: 50 }, (_, index) => resolution(`old-${index}`, 'page-1')),
        cursor: 'page-1'
      }
    }
    if (cursor === 'page-1') {
      return {
        items: [resolution(first, 'page-2'), resolution(second, 'page-2')],
        cursor: 'page-2'
      }
    }
    return { items: [], cursor: 'page-2' }
  })
  await f.tick()
  expect(f.db.getWorkstream(f.projectKey, f.ws.id)?.decisions.map((d) => d.state)).toEqual([
    'settled',
    'settled'
  ])
  expect(f.send).toHaveBeenCalledTimes(2)
  expect(
    f.send.mock.calls.every(
      ([input]) => input.sessionId === 'remote-coordinator' && input.projectKey === f.projectKey
    )
  ).toBe(true)
  expect(f.withdraw).toHaveBeenCalledTimes(2)
  expect(f.checkpoint).toHaveBeenCalled()
  await f.tick()
  expect(f.send).toHaveBeenCalledTimes(2)
  expect(f.withdraw).toHaveBeenCalledTimes(2)
})

it('retries refused sends and failed withdrawals from saved state after services are reopened', async () => {
  const f = await fixture()
  const decisionId = await f.request()
  f.send.mockResolvedValueOnce({
    status: 'refused',
    code: 'peer_offline',
    reason: 'Host is offline'
  })
  f.withdraw.mockRejectedValueOnce(new Error('temporarily unavailable'))
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    await f.call('workstreams_decision_settle', { id: f.ws.id, decisionId, optionId: 'counts' })
    expect(f.db.getWorkstream(f.projectKey, f.ws.id)?.decisions[0]?.state).toBe('settled')
    await f.tick()
    expect(f.send).toHaveBeenCalledTimes(2)
    expect(f.send.mock.calls[1]?.[0]).toEqual(f.send.mock.calls[0]?.[0])
    expect(f.withdraw).toHaveBeenCalledTimes(2)
    await f.tick()
    expect(f.send).toHaveBeenCalledTimes(2)
    expect(f.withdraw).toHaveBeenCalledTimes(2)
  } finally {
    log.mockRestore()
  }
})

it('withdraws previously settled duplicate cards without replaying old answers', async () => {
  const f = await fixture()
  const first = await f.request()
  const second = await f.request('What should the week page compare? A) Counts. B) Categories.')
  const ws = f.db.getWorkstream(f.projectKey, f.ws.id)
  if (!ws) {
    throw new Error('Missing workstream')
  }
  for (const decision of ws.decisions) {
    decision.state = 'settled'
    decision.answeredAt = 1
    decision.answerText = 'Counts'
    decision.answeredBy = 'trusted-local:runtime'
  }
  f.db.updateWorkstreamCas(ws, ws.revision)
  await f.tick()
  expect(f.withdraw.mock.calls.map(([input]) => input.correlationId)).toEqual([first, second])
  expect(f.send).not.toHaveBeenCalled()
  await f.tick()
  expect(f.withdraw).toHaveBeenCalledTimes(2)
  expect(f.send).not.toHaveBeenCalled()
})

it('does not deliver a queued answer to a replacement coordinator or an archived workstream', async () => {
  const f = await fixture()
  const decisionId = await f.request()
  f.send.mockResolvedValue({ status: 'refused', code: 'peer_offline', reason: 'Host is offline' })
  await f.call('workstreams_decision_settle', { id: f.ws.id, decisionId, optionId: 'counts' })
  const ws = f.db.getWorkstream(f.projectKey, f.ws.id)
  if (!ws) {
    throw new Error('Missing workstream')
  }
  ws.orchestratorSessionId = 'replacement'
  f.db.updateWorkstreamCas(ws, ws.revision)
  await f.tick()
  expect(f.send).toHaveBeenCalledTimes(1)
  ws.orchestratorSessionId = 'remote-coordinator'
  ws.status = 'archived'
  f.db.updateWorkstreamCas(ws, ws.revision)
  await f.tick()
  expect(f.send).toHaveBeenCalledTimes(1)
})

it('keeps different choices and correlation ids as separate decisions', async () => {
  const f = await fixture()
  await f.request()
  const decisions = new WorkstreamDecisions(f.db, {})
  for (const input of [
    { options: [{ id: 'categories', label: 'By category' }] },
    {
      correlationId: 'pipeline-gate',
      options: [{ id: 'counts', label: 'Change counts, total and per repo' }]
    },
    {
      floor: 'scope-change' as const,
      options: [{ id: 'counts', label: 'Change counts, total and per repo' }]
    }
  ]) {
    expect(
      await decisions.requestDecision({
        operationId: `different-${JSON.stringify(input)}`,
        projectKey: f.projectKey,
        workstreamId: f.ws.id,
        question: 'What should the week page compare?',
        requestedBy: 'coordinator',
        ...input
      })
    ).toMatchObject({ ok: true })
  }
  expect(f.db.getWorkstream(f.projectKey, f.ws.id)?.decisions).toHaveLength(4)
})

it.each(['scope-change', 'irreversible'] as const)(
  'an agent cannot answer a decision reserved for the owner: %s',
  async (floor) => {
    const f = await fixture()
    const requested = await f.call('workstreams_decision_request', {
      id: f.ws.id,
      question: 'an agent can answer a decision reserved for the owner',
      floor
    })
    const decisionId = z
      .object({ value: z.object({ decision: z.object({ id: z.string() }) }) })
      .parse(requested).value.decision.id
    f.context.invocation = {
      kind: 'local-cli',
      subject: 'coordinator',
      projectKeys: [f.projectKey]
    }
    for (const precedentId of [undefined, null, 'rule']) {
      expect(
        await f.call('workstreams_decision_settle', {
          id: f.ws.id,
          decisionId,
          text: 'Proceed',
          precedentId
        })
      ).toMatchObject({ ok: false, code: 'owner_required' })
    }
    expect(f.db.getWorkstream(f.projectKey, f.ws.id)?.decisions[0]?.state).toBe('waiting-on-you')
    expect(f.send).not.toHaveBeenCalled()
    f.context.invocation = { kind: 'desktop', subject: 'owner', projectKeys: [f.projectKey] }
    expect(
      await f.call('workstreams_decision_settle', {
        id: f.ws.id,
        decisionId,
        text: 'Proceed',
        precedentId: 'irrelevant'
      })
    ).toMatchObject({ ok: true, value: { decision: { answeredBy: 'owner' } } })
  }
)

it('records a CLI agent as that agent and requires a standing rule even without precedentId', async () => {
  const f = await fixture()
  const decisionId = await f.request()
  f.context.invocation = { kind: 'local-cli', subject: 'coordinator', projectKeys: [f.projectKey] }
  expect(
    await f.call('workstreams_decision_settle', { id: f.ws.id, decisionId, text: 'Proceed' })
  ).toMatchObject({ ok: false, code: 'precedent_required' })
  const added = new WorkstreamDecisions(f.db, {}).addRule({
    projectKey: f.projectKey,
    workstreamId: f.ws.id,
    text: 'Keep the same weekdays.',
    actor: 'owner'
  })
  if (!added.ok) {
    throw new Error(added.reason)
  }
  const precedentId = added.rule.id
  expect(
    await f.call('workstreams_decision_settle', {
      id: f.ws.id,
      decisionId,
      optionId: 'counts',
      precedentId
    })
  ).toMatchObject({ ok: true, value: { decision: { answeredBy: 'coordinator' } } })
})

it('hands over answers for every project and checkpoints before a slow GitHub connection, then resumes at the next workstream', async () => {
  const f = await fixture('project:digest')
  const lifecycle = new WorkstreamLifecycle(f.db, {})
  const second = await lifecycle.create({
    operationId: 'second',
    projectKey: 'folder:other',
    name: 'many workstreams',
    attachedWorkspaces: [
      { workspaceId: 'folder:other', hostId: 'local', label: 'Other', isFolder: true }
    ]
  })
  if (second.status !== 'created') {
    throw new Error(second.reason)
  }
  const first = f.db.getWorkstream(f.projectKey, f.ws.id)!
  first.members.push({
    memberKey: 'web',
    kind: 'attached',
    workspaceId: 'web',
    hostId: 'local',
    repoId: 'web',
    branch: 'review',
    label: 'review branch',
    isFolder: false,
    attachedAt: 0,
    createdByOpId: null
  })
  f.db.updateWorkstreamCas(first, first.revision)
  const decisions = new WorkstreamDecisions(f.db, {})
  const question = await decisions.requestDecision({
    operationId: 'other-question',
    projectKey: second.workstream.projectKey,
    workstreamId: second.workstream.id,
    question: 'hands over my answers for every project',
    requestedBy: 'coordinator'
  })
  if (!question.ok) {
    throw new Error(question.reason)
  }
  const decisionId = await f.request()
  f.context.projects.catalog = async () => ({
    approved: [f.projectKey, second.workstream.projectKey],
    projects: [{ id: 'digest', displayName: 'Digest', sourceRepoIds: ['web'] }],
    folders: [{ id: 'other', name: 'Other', projectGroupId: null }],
    worktrees: [{ id: 'web', repoId: 'web', projectId: 'digest' }],
    repos: [{ id: 'web', projectGroupId: null }],
    groups: [],
    detached: []
  })
  f.changes.mockImplementation(async ({ projectKey, cursor }) => ({
    items: cursor
      ? []
      : [
          {
            cursor: 'answered',
            approvalId: 'answer',
            correlationId: projectKey === f.projectKey ? decisionId : question.decision.id,
            projectKey,
            state: 'answered',
            optionId: null,
            text: 'carry on',
            actor: 'owner',
            resolvedAt: Date.now()
          }
        ],
    cursor: cursor ? null : 'answered'
  }))
  const inspected: string[] = []
  const inspect = vi.fn<Context['workspaces']['inspect']>(async (input) => {
    expect(f.checkpoint).toHaveBeenCalled()
    expect(
      f.db.getWorkstream(second.workstream.projectKey, second.workstream.id)?.decisions[0]?.state
    ).toBe('settled')
    expect(f.send).toHaveBeenCalledOnce()
    inspected.push(input.workspaceId)
    return {
      exists: true,
      reachable: true,
      kind: 'git',
      branch: 'review',
      headOid: 'a'.repeat(40),
      dirty: false,
      dirtyPaths: [],
      unpushedCommits: 0,
      merged: false,
      activeSessions: 0
    }
  })
  f.context.workspaces = { ...f.context.workspaces, inspect }
  const late = Promise.withResolvers<Awaited<ReturnType<Context['repositoryReviews']['inspect']>>>()
  f.context.repositoryReviews = { ...f.context.repositoryReviews, inspect: () => late.promise }
  vi.useFakeTimers()
  try {
    const pending = f.invoke('job.tick', f.context, {
      lease: { jobId: 'approval-sync', token: 'lease' },
      job: { checkpoint: { reconciledId: second.workstream.id } }
    })
    await vi.advanceTimersByTimeAsync(20_000)
    await expect(pending).resolves.toEqual({ ok: true })
    expect(inspected).toEqual(['web'])
    expect(f.checkpoint.mock.lastCall?.[0].checkpoint).toMatchObject({ reconciledId: f.ws.id })
    await f.tick()
    expect(inspected).toEqual(['web', 'folder:other'])
    const beforeLateReply = f.db.getWorkstream(f.projectKey, f.ws.id)
    late.resolve({
      state: 'merged',
      identity: { provider: 'github', repo: 'review/branch', number: 1185 },
      headSha: 'a'.repeat(40)
    })
    await Promise.resolve()
    expect(f.db.getWorkstream(f.projectKey, f.ws.id)).toEqual(beforeLateReply)
  } finally {
    vi.useRealTimers()
  }
})

it('checkpoints approval pagination when a page stalls and retries that page next time', async () => {
  const f = await fixture()
  const decisionId = await f.request()
  const late = Promise.withResolvers<Awaited<ReturnType<Context['ownerApprovals']['changes']>>>()
  f.changes.mockImplementation(async ({ cursor }) =>
    cursor === 'page-1'
      ? late.promise
      : {
          items: [
            {
              cursor: 'page-1',
              approvalId: 'old',
              correlationId: 'old',
              projectKey: f.projectKey,
              state: 'answered',
              optionId: null,
              text: 'old answer',
              actor: 'owner',
              resolvedAt: 1
            }
          ],
          cursor: 'page-1'
        }
  )
  vi.useFakeTimers()
  try {
    const pending = f.tick()
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(pending).resolves.toEqual({ ok: true })
    expect(f.checkpoint.mock.lastCall?.[0].checkpoint).toMatchObject({
      approvalCursors: { [f.projectKey]: 'page-1' }
    })
    f.changes.mockImplementation(async ({ cursor }) => {
      expect(cursor).toBe('page-1')
      return {
        items: [
          {
            cursor: 'page-1',
            approvalId: 'current',
            correlationId: decisionId,
            projectKey: f.projectKey,
            state: 'answered',
            optionId: 'counts',
            text: 'Carry on',
            actor: 'owner',
            resolvedAt: Date.now()
          }
        ],
        cursor: null
      }
    })
    await f.tick()
    expect(f.send).toHaveBeenCalledOnce()
    late.resolve({ items: [], cursor: null })
    await Promise.resolve()
    expect(f.send).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
  }
})

const askedAgain = (submit: Mock<Context['ownerApprovals']['submit']>) =>
  submit.mock.calls.flatMap(([input]) =>
    input.operationId.endsWith(':ask') ? [input.correlationId] : []
  )

it.each([
  { ending: 'a worktree removal fails', status: 'stopped' },
  { ending: 'stopping the coordinator fails midway', status: 'closing' }
] as const)(
  'does not ask a question withdrawn by close again after a restart when $ending',
  async ({ status }) => {
    const f = await fixture()
    const decisionId = await f.request()
    const ws = f.db.getWorkstream(f.projectKey, f.ws.id)!
    ws.members.push({
      memberKey: 'digest',
      kind: 'owned',
      workspaceId: 'compare-weeks',
      hostId: 'local',
      repoId: null,
      branch: 'compare-weeks',
      label: 'Weekly digest',
      isFolder: false,
      attachedAt: 0,
      createdByOpId: null
    })
    f.db.updateWorkstreamCas(ws, ws.revision)
    const workspaces: Context['workspaces'] = {
      inspect: vi.fn(async () => ({
        exists: true,
        reachable: true,
        kind: 'git' as const,
        branch: 'compare-weeks',
        headOid: 'abc123',
        dirty: false,
        dirtyPaths: [],
        unpushedCommits: 0,
        merged: true,
        activeSessions: 0
      })),
      createFolder: vi.fn(),
      deleteFolder: vi.fn(),
      createWorktree: vi.fn(),
      removeWorktree: vi.fn(async () => ({
        status: 'refused' as const,
        code: 'busy',
        reason: 'Worktree is in use'
      })),
      readFile: vi.fn(),
      writeFile: vi.fn(),
      copyFile: vi.fn()
    }
    const sessions: Context['sessions'] = {
      launch: vi.fn(),
      stop: vi.fn(async () => {
        if (status === 'closing') {
          throw new Error('Quirky quit while closing')
        }
        return { status: 'stopped' as const }
      }),
      inspect: vi.fn(),
      list: vi.fn(),
      setTitle: vi.fn(),
      agents: vi.fn(),
      send: vi.fn()
    }
    const closer = new WorkstreamClose(f.db, {
      workspaces,
      sessions,
      ownerApprovals: f.context.ownerApprovals
    })
    const preview = await closer.preview({ projectKey: f.projectKey, workstreamId: f.ws.id })
    if (!preview.ok) {
      throw new Error(preview.reason)
    }
    await closer
      .commit({
        operationId: 'close',
        projectKey: f.projectKey,
        workstreamId: f.ws.id,
        previewId: preview.preview.previewId,
        removeMemberKeys: ['digest']
      })
      .catch(() => undefined)
    expect(f.withdraw).toHaveBeenCalledWith({ projectKey: f.projectKey, correlationId: decisionId })
    expect(f.db.getWorkstream(f.projectKey, f.ws.id)).toMatchObject({
      status,
      decisions: [{ id: decisionId, state: 'waiting-on-you' }]
    })

    await f.tick()
    expect(askedAgain(f.submit)).toEqual([])
  }
)

it('asks again the question of a workstream stopped because its coordinator never started', async () => {
  const f = await fixture()
  const decisionId = await f.request()
  const ws = f.db.getWorkstream(f.projectKey, f.ws.id)!
  ws.status = 'stopped'
  ws.stopReason = 'The agent never received its job.'
  f.db.updateWorkstreamCas(ws, ws.revision)
  await f.tick()
  expect(askedAgain(f.submit)).toEqual([decisionId])
})

it('does not ask again a question answered in the panel while the tick was asking another', async () => {
  const f = await fixture()
  const first = await f.request('What should the week page compare?')
  const second = await f.request('Which days should be compared?')
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  let started = () => {}
  const asking = new Promise<void>((resolve) => {
    started = resolve
  })
  f.submit.mockImplementationOnce(async (input) => {
    started()
    await held
    return {
      status: 'already_submitted',
      approvalId: `approval:${input.correlationId}`,
      correlationId: input.correlationId
    }
  })
  const ticking = f.tick()
  await asking
  expect(
    await f.call('workstreams_decision_settle', {
      id: f.ws.id,
      decisionId: second,
      optionId: 'counts',
      text: 'Only matching weekdays.'
    })
  ).toMatchObject({ ok: true })
  release()
  await ticking
  expect(askedAgain(f.submit)).toEqual([first])
})

it.each([51, 120])(
  'settles each of %i ordered answers exactly once across ticks when one fails to commit',
  async (count) => {
    const f = await fixture('project:digest')
    const broker = new OwnerApprovalBrokerFake()
    f.submit.mockImplementation(broker.submit)
    f.withdraw.mockImplementation(broker.withdraw)
    f.changes.mockImplementation(broker.changes)
    const other = await new WorkstreamLifecycle(f.db, {}).create({
      operationId: 'other',
      projectKey: 'folder:other',
      name: 'Compare days',
      liaisonEnabled: false,
      launchOrchestrator: false
    })
    if (other.status !== 'created') {
      throw new Error('Could not create the second workstream')
    }
    f.context.projects.catalog = async () => ({
      approved: [f.projectKey, 'folder:other'],
      projects: [],
      folders: [],
      worktrees: [],
      repos: [],
      groups: [],
      detached: []
    })
    const decisions = new WorkstreamDecisions(f.db, { ownerApprovals: f.context.ownerApprovals })
    const ask = async (projectKey: string, workstreamId: string, index: number) => {
      const asked = await decisions.requestDecision({
        operationId: `question-${index}`,
        projectKey,
        workstreamId,
        question: `Question ${index}?`,
        requestedBy: 'coordinator'
      })
      if (!asked.ok) {
        throw new Error(asked.reason)
      }
      return asked.decision.id
    }
    const ids: string[] = []
    const otherIds: string[] = []
    for (let index = 0; index < count; index += 1) {
      ids.push(await ask(f.projectKey, f.ws.id, index))
      if (index % 20 === 0) {
        otherIds.push(await ask('folder:other', other.workstream.id, index))
      }
    }
    // answered in the panel first, so their host answers arrive for settled decisions
    const earlier = [ids[1]!, ids[30]!]
    for (const [index, id] of ids.entries()) {
      broker.answer(f.projectKey, id)
      const twin = index % 20 === 0 ? otherIds[index / 20] : undefined
      if (twin) {
        broker.answer('folder:other', twin)
      }
    }
    const panel = new WorkstreamDecisions(f.db, {})
    for (const decisionId of earlier) {
      await panel.settleDecision({
        projectKey: f.projectKey,
        workstreamId: f.ws.id,
        decisionId,
        text: 'From the panel.',
        actor: 'owner',
        role: 'owner'
      })
    }
    const failing = ids[25]!
    const append = WorkstreamsDb.prototype.appendScopeEvent
    let failures = 1
    const spy = vi.spyOn(WorkstreamsDb.prototype, 'appendScopeEvent').mockImplementation(function (
      this: WorkstreamsDb,
      ...args
    ) {
      const event = args[2]
      if (failures > 0 && 'decisionId' in event && event.decisionId === failing) {
        failures -= 1
        throw new Error('database is locked')
      }
      return append.apply(this, args)
    })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const info = vi.spyOn(console, 'log').mockImplementation(() => {})
    const open = (projectKey: string, workstreamId: string) =>
      f.db
        .getWorkstream(projectKey, workstreamId)!
        .decisions.filter((decision) => decision.state !== 'settled')
        .map((decision) => decision.id)
    try {
      await f.tick()
      // stops before the failed answer without holding back the other project
      expect(open(f.projectKey, f.ws.id)).toEqual(ids.slice(25).filter((id) => id !== ids[30]))
      expect(open('folder:other', other.workstream.id)).toEqual([])
      for (let ticks = 0; ticks < 6 && open(f.projectKey, f.ws.id).length > 0; ticks += 1) {
        await f.tick()
      }
      await f.tick()
    } finally {
      spy.mockRestore()
      log.mockRestore()
      info.mockRestore()
    }
    expect(open(f.projectKey, f.ws.id)).toEqual([])
    for (const [projectKey, asked] of [
      [f.projectKey, ids],
      ['folder:other', otherIds]
    ] as const) {
      const settled: string[] = []
      let cursor: string | undefined
      while (true) {
        const page = f.db.listScopeEvents(projectKey, { cursor, limit: 100 })
        settled.push(
          ...page.events.flatMap((event) =>
            event.kind === 'scope.decision.settled' ? [event.decisionId] : []
          )
        )
        if (page.events.length === 0) {
          break
        }
        cursor = page.cursor ?? undefined
      }
      expect(settled.toSorted()).toEqual(asked.toSorted())
    }
    expect(broker.shown).toHaveLength(ids.length + otherIds.length)
    expect(f.checkpoint.mock.lastCall?.[0].checkpoint).toMatchObject({
      approvalSettlements: {
        [f.projectKey]: count - earlier.length,
        'folder:other': otherIds.length
      }
    })
  },
  60_000
)

it('asks to run again promptly while answers are still waiting to be read', async () => {
  const f = await fixture()
  let page = 0
  f.changes.mockImplementation(async () => {
    page += 1
    return {
      items: [
        {
          cursor: `1.${page}`,
          approvalId: 'old',
          correlationId: 'old',
          projectKey: f.projectKey,
          state: 'answered',
          optionId: null,
          text: null,
          actor: 'owner',
          resolvedAt: 1
        }
      ],
      cursor: `1.${page}`
    }
  })
  const started = Date.now()
  await f.tick()
  expect(f.changes).toHaveBeenCalledTimes(2)
  expect(f.checkpoint.mock.lastCall?.[0].dueAt).toBeLessThan(started + 30_000)
  f.changes.mockImplementation(async ({ cursor }) => ({ items: [], cursor: cursor ?? null }))
  await f.tick()
  expect(f.checkpoint.mock.lastCall?.[0].checkpoint).toMatchObject({
    approvalCursors: { [f.projectKey]: '1.2' }
  })
  expect(f.checkpoint.mock.lastCall?.[0].dueAt).toBeGreaterThanOrEqual(started + 60_000)
})
