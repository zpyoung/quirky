import { expect, it } from 'vitest'
import { installExchange } from '../issue-exchange'
import { fixtureCatalog, QUIRKY_KEY } from '../issues-fixtures'
import { hotBugs, pipelineEntry, workflowHarness } from './workflow-engine-fixtures'
import { workflowProviders } from './workflow-providers'

it('recovers an interrupted Pipeline attempt by step key and polls its opaque resource', async () => {
  const h = workflowHarness({ bind: false })
  installExchange(h.store.connection())
  const { id, valid, definition } = pipelineEntry()
  const resource = { kind: 'one-off', workstreamId: 'ws:1', label: 'Fix the crash' }
  const lookups: unknown[] = []
  const launches: Record<string, unknown>[] = []
  const resumes: Record<string, unknown>[] = []
  const polls: unknown[] = []
  let done = false
  const { ports, validation } = await workflowProviders(
    h.store,
    {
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
              return { available: true, result: { items: [{ id, valid, definition }] } }
            case 'workflows.find':
              lookups.push(input.stepKey)
              return {
                available: true,
                result: launches.length
                  ? { state: 'incomplete', resource, attempt: 1 }
                  : { state: 'none' }
              }
            case 'workflows.launch':
              launches.push(input)
              throw new Error('reply lost after allocation')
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
  await h.engine.tick()
  expect(h.detail(run.id).state).toBe('active')
  expect(lookups[0]).toMatch(/^[a-f0-9]{64}$/)
  expect(lookups).toEqual([lookups[0], lookups[0]])
  expect(launches).toHaveLength(1)
  expect(launches[0]).toMatchObject({
    operationId: expect.stringMatching(/^[a-f0-9]{64}$/),
    origin: { stepKey: lookups[0], attempt: 1, lineage: { runId: run.id, stepId: 'fix' } },
    definition
  })
  expect(resumes).toHaveLength(1)
  expect(resumes[0]).toMatchObject({
    operationId: launches[0].operationId,
    origin: launches[0].origin,
    resource
  })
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
  expect(polls.at(-1)).toEqual({ resource })
  expect(h.detail(run.id).state).toBe('done')
})
