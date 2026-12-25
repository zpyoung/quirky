import { expect, it } from 'vitest'
import { installExchange } from '../issue-exchange'
import { fixtureCatalog, QUIRKY_KEY } from '../issues-fixtures'
import { hotBugs, pipelineEntry, workflowHarness } from './workflow-engine-fixtures'
import { workflowProviders } from './workflow-providers'

it.each(['incomplete', 'operation', 'ended'] as const)(
  'recovers a Pipeline attempt via %s without another launch',
  async (path) => {
    const h = workflowHarness({ bind: false })
    installExchange(h.store.connection())
    const { id, valid, definition } = pipelineEntry()
    const spaced = {
      ...definition,
      stages: definition?.stages.map((stage, index) => ({ ...stage, id: `stage ${index}` }))
    }
    const resource = { kind: 'one-off', workstreamId: 'ws:1', label: 'Fix the crash' }
    const lookups: unknown[] = []
    const launches: Record<string, unknown>[] = []
    const resumes: Record<string, unknown>[] = []
    const polls: unknown[] = []
    const operations: unknown[] = []
    let operationResult: Record<string, unknown> = { status: 'missing' }
    let done = false
    const { ports, validation } = await workflowProviders(
      h.store,
      {
        botItems: { list: async () => [], execute: async () => null },
        jobs: { verify: async () => ({ expiresAt: h.now() + 60000 }) },
        repositoryReviews: { inspect: async () => ({ state: 'unknown' }) },
        requests: {
          verify: async () => false,
          async send({ pluginKey, name, input, version, projectKey }) {
            expect(projectKey).toBe(QUIRKY_KEY)
            expect(version).toBe(1)
            expect(h.store.connection().isTransaction).toBe(false)
            if (pluginKey === 'quirky.workstreams' && name === 'workflows.catalog') {
              return {
                available: true,
                result: {
                  workstreams: [],
                  repos: [{ id: 'repo-quirky', label: 'quirky', baseRef: 'main' }],
                  agent: 'claude',
                  model: null,
                  branchPrefix: 'quirky'
                }
              }
            }
            expect(pluginKey).toBe('quirky.pipelines')
            switch (name) {
              case 'workflows.catalog':
                return { available: true, result: { items: [{ id, valid, definition: spaced }] } }
              case 'workflows.find':
                lookups.push(input.stepKey)
                return {
                  available: true,
                  result:
                    !launches.length || path === 'operation'
                      ? { state: 'none' }
                      : path === 'ended'
                        ? {
                            state: 'ended',
                            resource,
                            attempt: 1,
                            status: { state: 'done', prUrl: null }
                          }
                        : { state: 'incomplete', resource, attempt: 1 }
                }
              case 'workflows.launch':
                launches.push(input)
                if (path === 'operation') {
                  return {
                    available: true,
                    result: {
                      status: 'refused',
                      code: 'provider_unavailable',
                      reason: 'launch_failed'
                    }
                  }
                }
                throw new Error('reply lost after allocation')
              case 'operations.get':
                operations.push(input.operationId)
                return {
                  available: true,
                  result: { operationId: input.operationId, ...operationResult }
                }
              case 'workflows.resume':
                resumes.push(input)
                return { available: true, result: { status: 'started', resource } }
              case 'workflows.status':
                polls.push(input)
                return {
                  available: true,
                  result: done
                    ? { state: 'done', prUrl: null }
                    : { state: 'running', attention: null }
                }
              default:
                throw new Error(name)
            }
          }
        }
      },
      QUIRKY_KEY,
      fixtureCatalog(),
      { jobId: 'workflow', token: 'lease' }
    )
    h.engine.bindPorts(ports)
    h.engine.setValidationContext(() => validation)
    h.saveWorkflow(hotBugs())
    const issue = await h.fileIssue('Crashes while saving', { priority: 'urgent' })
    await h.settle()
    const run = h.onlyRun()
    await h.approve(run.id)
    expect(h.detail(run.id).steps[0].state).toBe('reconciling')
    if (path === 'operation') {
      const reference = { kind: 'pipeline-run', runId: 'run-4', scopeId: resource.workstreamId }
      // Simulate an exit before the launch handler could record its catch.
      h.store
        .connection()
        .prepare("UPDATE workflow_steps SET state='launching' WHERE run_id=?")
        .run(run.id)
      for (const receipt of [
        { status: 'missing' },
        { status: 'pending' },
        { status: 'committed', reference, operationId: 'wrong' },
        { status: 'committed', reference: { kind: 'pipeline-run', runId: 'run-4' } },
        { status: 'refused', reason: 'start_failed' }
      ]) {
        operationResult = receipt
        await h.engine.tick()
        expect(h.detail(run.id).steps[0].state).toBe('reconciling')
        expect(h.engine.hostSettings().activeOnHost).toBe(1)
        expect((await h.service.get({ id: issue.id })).issue.linkedWork).toEqual([])
      }
      operationResult = { status: 'committed', reference }
    }
    await h.engine.tick()
    expect(h.detail(run.id).state).toBe(path === 'ended' ? 'done' : 'active')
    expect(lookups[0]).toMatch(/^[a-f0-9]{64}$/)
    expect(lookups).toEqual(Array(path === 'operation' ? 7 : 2).fill(lookups[0]))
    expect(operations).toEqual(Array(path === 'operation' ? 6 : 0).fill(launches[0].operationId))
    expect(launches).toHaveLength(1)
    expect(launches[0]).toMatchObject({
      operationId: expect.stringMatching(/^[a-f0-9]{64}$/),
      origin: { stepKey: lookups[0], attempt: 1, lineage: { runId: run.id, stepId: 'fix' } },
      definition
    })
    if (path === 'incomplete') {
      expect(resumes).toHaveLength(1)
      expect(resumes[0]).toMatchObject({
        operationId: launches[0].operationId,
        origin: launches[0].origin,
        resource
      })
    } else {
      expect(resumes).toHaveLength(0)
    }
    const claimed = (await h.service.get({ id: issue.id })).issue
    expect(claimed.workedBy).toMatchObject({ kind: 'agent', session: {} })
    expect(claimed.linkedWork).toEqual([
      {
        kind: 'external',
        provider: 'quirky.pipelines',
        reference: JSON.stringify({ kind: resource.kind, workstreamId: resource.workstreamId })
      }
    ])
    done = true
    h.engine.noteWorkChanged()
    await h.settle()
    if (path === 'ended') {
      expect(polls).toHaveLength(0)
    } else {
      expect(polls.at(-1)).toMatchObject({
        resource: { kind: 'one-off', workstreamId: resource.workstreamId }
      })
    }
    expect(h.detail(run.id).state).toBe('done')
  }
)

it('hands an approved bug to one bot outside the transaction, then reconciles interrupted delivery', async () => {
  const h = workflowHarness({ bind: false })
  installExchange(h.store.connection())
  const lease = { jobId: 'workflow', token: 'lease' }
  const item = { botId: 'scout', itemId: 'item-1', number: 1, attempt: 1, delivered: false }
  let sent = false
  let done = false
  let key = ''
  let launches = 0
  const { ports, validation } = await workflowProviders(
    h.store,
    {
      jobs: { verify: async () => ({ expiresAt: h.now() + 60000 }) },
      repositoryReviews: { inspect: async () => ({ state: 'unknown' }) },
      requests: {
        verify: async () => false,
        send: async () => ({ available: false, reason: 'not_enabled' })
      },
      botItems: {
        list: async () => [{ id: 'scout', name: 'Scout' }],
        async execute(input) {
          expect(h.store.connection().isTransaction).toBe(false)
          expect(input.projectKey).toBe(QUIRKY_KEY)
          expect(input.lease).toEqual(lease)
          switch (input.action) {
            case 'find':
              if (!sent) {
                key = input.key
                return null
              }
              expect(input.key).toBe(key)
              break
            case 'send':
              launches++
              expect(input.key).toBe(key)
              expect(input.text).toContain('Login failed')
              expect(input.lineage.stepId).toBe('handoff')
              sent = true
              throw new Error('lost acknowledgement')
            case 'resume':
              expect(input.itemId).toBe(item.itemId)
              item.delivered = true
              break
            case 'status':
              expect(input.itemId).toBe(item.itemId)
          }
          return { ...item, status: done ? 'done' : 'working' }
        }
      }
    },
    QUIRKY_KEY,
    fixtureCatalog(),
    lease
  )
  h.engine.bindPorts(ports)
  h.engine.setValidationContext(() => validation)
  h.saveWorkflow(
    hotBugs({
      start: 'handoff',
      steps: { handoff: { type: 'action', action: 'hand_to_bot', bot: 'scout', done: 'end' } }
    })
  )
  await h.fileIssue('Login failed', { priority: 'urgent' })
  await h.settle()
  const run = h.onlyRun()
  expect(launches).toBe(0)
  await h.approve(run.id)
  expect(h.detail(run.id).steps[0].state).toBe('reconciling')
  await h.engine.tick()
  expect(h.detail(run.id).state).toBe('active')
  expect(item.delivered).toBe(true)
  done = true
  h.engine.noteWorkChanged()
  await h.settle()
  expect(h.detail(run.id).state).toBe('done')
  expect(launches).toBe(1)
})

it.each([
  ['new_workstream', 'main'],
  ['new_workstream', null],
  ['feed_workstream', null]
] as const)(
  'binds %s recovery, with default branch %s, to the approved attempt and resource',
  async (action, baseRef) => {
    const h = workflowHarness({ bind: false })
    installExchange(h.store.connection())
    const feed = action === 'feed_workstream'
    const reference = feed
      ? { kind: 'todo', workstreamId: 'ws-tests', todoId: 'task-7' }
      : { kind: 'workstream', workstreamId: 'ws-new' }
    const resource = { ...reference, label: 'Check autosave' }
    const wrong = feed
      ? { ...resource, workstreamId: 'ws-other' }
      : { ...resource, kind: 'todo', todoId: 'task-2' }
    const changed = feed
      ? { ...resource, todoId: 'another' }
      : { ...resource, workstreamId: 'another' }
    const launches: Record<string, unknown>[] = []
    const resumes: Record<string, unknown>[] = []
    const polls: unknown[] = []
    let completed = false
    let lookup: Record<string, unknown> = { state: 'none' }
    const { ports, validation } = await workflowProviders(
      h.store,
      {
        jobs: { verify: async () => ({ expiresAt: h.now() + 60000 }) },
        botItems: { list: async () => [], execute: async () => null },
        repositoryReviews: { inspect: async () => ({ state: 'unknown' }) },
        requests: {
          verify: async () => false,
          async send({ pluginKey, name, input, projectKey, version }) {
            expect(h.store.connection().isTransaction).toBe(false)
            expect(projectKey).toBe(QUIRKY_KEY)
            expect(version).toBe(1)
            if (pluginKey === 'quirky.pipelines') {
              return { available: false, reason: 'not_enabled' }
            }
            expect(pluginKey).toBe('quirky.workstreams')
            switch (name) {
              case 'workflows.catalog':
                return {
                  available: true,
                  result: {
                    workstreams: [{ id: 'ws-tests', name: 'Tests', archived: false }],
                    repos: [{ id: 'repo-quirky', label: 'quirky', baseRef }],
                    agent: 'claude',
                    model: null,
                    branchPrefix: 'quirky'
                  }
                }
              case 'workflows.find':
                return { available: true, result: lookup }
              case 'workflows.launch':
                launches.push(input)
                return { available: true, result: { status: 'started', resource: wrong } }
              case 'workflows.resume':
                resumes.push(input)
                return {
                  available: true,
                  result: {
                    status: 'started',
                    resource: resumes.length === 1 ? changed : { ...resource, label: 'Renamed' }
                  }
                }
              case 'workflows.status':
                polls.push(input)
                return {
                  available: true,
                  result: completed
                    ? { state: 'done', prUrl: null }
                    : { state: 'running', attention: null }
                }
              default:
                throw new Error(name)
            }
          }
        }
      },
      QUIRKY_KEY,
      fixtureCatalog(),
      { jobId: 'workflow', token: 'lease' }
    )
    h.engine.bindPorts(ports)
    h.engine.setValidationContext(() => validation)
    h.saveWorkflow(
      hotBugs({
        steps: {
          fix:
            action === 'feed_workstream'
              ? { type: 'action', action, workstream: 'ws-tests', done: 'end' }
              : { type: 'action', action, done: 'end' }
        }
      })
    )
    const issue = await h.fileIssue('Check autosave '.padEnd(300, 'x'), { priority: 'urgent' })
    await h.settle()
    const run = h.onlyRun()
    await h.approve(run.id)
    expect(h.detail(run.id).steps[0].state).toBe('reconciling')
    for (const bad of [
      { state: 'live', attempt: 1, resource: { ...resource, workstreamId: '' } },
      {
        state: 'live',
        attempt: 1,
        resource: { kind: 'bot-item', botId: 'b', itemId: 'i', label: 'x' }
      },
      { state: 'incomplete', attempt: 1, resource: wrong },
      { state: 'live', attempt: 2, resource },
      { state: 'incomplete', attempt: 2, resource }
    ]) {
      lookup = bad
      await h.engine.tick()
      expect(h.detail(run.id).steps[0].state).toBe('reconciling')
    }
    expect(resumes).toHaveLength(0)
    lookup = {
      state: 'incomplete',
      attempt: 1,
      resource,
      status: { state: 'running', attention: null }
    }
    await h.engine.tick()
    expect(h.detail(run.id).steps[0].state).toBe('reconciling')
    expect((await h.service.get({ id: issue.id })).issue.linkedWork).toEqual([])
    await h.engine.tick()
    expect(launches).toHaveLength(1)
    expect(launches[0]).toMatchObject({
      brief: issue.title,
      tracker: { namespace: 'quirky.issues', id: issue.id, projectKey: QUIRKY_KEY },
      origin: { stepKey: `${run.id}/fix`, attempt: 1 },
      operationId: expect.stringMatching(/^[a-f0-9]{64}$/)
    })
    // Installed Workstreams releases reject nulls, unknown keys and longer titles.
    const plan = feed
      ? { action, workstreamId: 'ws-tests' }
      : {
          action,
          orchestratorAgent: 'claude',
          repoId: 'repo-quirky',
          ...(baseRef ? { baseRef } : {})
        }
    expect(launches[0].plan).toEqual(plan)
    expect(launches[0].intent).toEqual({ title: `${issue.id} ${issue.title}`.slice(0, 180) })
    expect(launches[0]).not.toHaveProperty('definition')
    expect(resumes).toHaveLength(2)
    for (const resume of resumes) {
      expect(resume.plan).toEqual(plan)
      expect(resume).toMatchObject({
        operationId: launches[0].operationId,
        origin: launches[0].origin,
        resource
      })
    }
    const claimed = (await h.service.get({ id: issue.id })).issue
    expect(claimed.workedBy).toMatchObject({ kind: 'agent', session: {} })
    expect(claimed.linkedWork).toEqual([
      { kind: 'external', provider: 'quirky.workstreams', reference: JSON.stringify(reference) }
    ])
    completed = true
    h.engine.noteWorkChanged()
    await h.settle()
    expect(polls.at(-1)).toEqual({ resource: { ...resource, label: 'Renamed' } })
    expect(h.detail(run.id).state).toBe('done')
  }
)
