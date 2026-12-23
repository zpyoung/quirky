import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { WorkstreamDecisions } from '../domain/workstream-decisions'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import { WorkstreamsDb } from '../store/workstreams-db'
import plugin from '../worker'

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
  const checkpoint = vi.fn(async () => ({}))
  // SAFETY: these commands use only the scoped ports supplied by this fixture.
  const context = {
    invocation: { kind: 'local-cli', subject: 'coordinator', projectKeys: [projectKey] },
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
    invoke('job.tick', context, { lease: { jobId: 'approval-sync', token: 'lease' } })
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
