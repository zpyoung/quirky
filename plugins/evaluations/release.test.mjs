import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { preparePlugin } from '@quirky/plugin-sdk/test'

const { path, hash } = JSON.parse(readFileSync('release.json', 'utf8'))
const manifest = JSON.parse(readFileSync(join(path, 'quirky-plugin.json'), 'utf8'))

test('the packed plugin reads runs from a Pipelines with only version 1, proves a case and works without Pipelines', async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'evaluations-release-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const projectKey = 'project:p1'
  const routes = manifest.contributes.requests.map(({ name, version }) => `${name}@${version}`)
  assert.deepEqual(routes, [
    'runs.list@1',
    'runs.get@1',
    'runs.changes@1',
    'runs.list@2',
    'runs.get@2',
    'runs.snapshot@2',
    'runs.evidence@2',
    'artifacts.get@2',
    'definitions.get@1',
    'lookup@1',
    'behavior_drift_counts@1'
  ])
  assert.deepEqual(manifest.capabilities.map(({ kind }) => kind).toSorted(), [
    'events:subscribe',
    'executionSnapshots:run',
    'jobs:own',
    'loopHistory:read',
    'panel:invoke',
    'profile:own',
    'projects:read',
    'pullRequests:read',
    'requests:send',
    'secrets',
    'sessions:manage',
    'toolSource:read',
    'workEvidence:read',
    'workspaces:manage'
  ])

  // Tests go on by themselves only when the job and its command are both in the packed manifest.
  const { commands, jobs, panelCommands } = manifest.contributes
  assert.ok(jobs.some(({ id, command }) => id === 'evaluations.work' && command === 'work.tick'))
  // `preparePlugin` below fails when the worker and `commands` differ, so this covers each section.
  const forPanel = commands.map(({ id }) => id).filter((id) => /\.(read|act)$/.test(id))
  assert.ok(forPanel.includes('experiments.act') && forPanel.includes('loops.act'))
  for (const id of forPanel) {
    assert.ok(
      panelCommands.some((command) => command.id === id),
      id
    )
  }

  const run = {
    runId: 'run-1',
    scopeId: 'ws-1',
    pipelineId: 'feature',
    pipelineName: 'Feature',
    oneOff: false,
    status: 'completed',
    currentStageId: null,
    definition: { kind: 'snapshot', id: 'feature', revision: 1, digest: 'a'.repeat(64) },
    revision: 2,
    startedAt: '2026-08-01T10:00:00.000Z',
    updatedAt: '2026-08-01T10:30:00.000Z',
    finishedAt: '2026-08-01T10:30:00.000Z',
    archivedAt: null,
    coverage: 'complete',
    cost: { currency: null, micros: null, quality: 'unavailable' }
  }
  const event = {
    eventId: 'event-1',
    cursor: 'event-1',
    runId: 'run-1',
    revision: 2,
    status: 'completed',
    at: run.updatedAt
  }
  let enabled = true
  const context = {
    // No contract for read-only chats, and any call to `sessions` would throw.
    contracts: { ...manifest.requires },
    projects: {
      catalog: async () => ({
        approved: [projectKey],
        projects: [{ id: 'p1', displayName: 'Quirky', sourceRepoIds: [] }],
        folders: []
      })
    },
    profile: { directory: async () => ({ path: profile, generation: hash }) },
    requests: {
      send: async ({ pluginKey, name, version, input }) => {
        assert.ok(routes.includes(`${name}@${version}`))
        if (pluginKey === 'quirky.code-intelligence') {
          return { available: false, reason: 'not_enabled' }
        }
        assert.equal(pluginKey, 'quirky.pipelines')
        if (!enabled) {
          return { available: false, reason: 'not_enabled' }
        }
        if (version !== 1) {
          return { available: false, reason: 'incompatible' }
        }
        if (name === 'runs.get') {
          return { available: true, result: { run, stages: [], cursor: null } }
        }
        return {
          available: true,
          result:
            name === 'runs.list'
              ? { runs: [run], cursor: null, coverage: 'complete' }
              : { events: input.cursor === event.cursor ? [] : [event], cursor: null }
        }
      }
    },
    invocation: { kind: 'desktop', subject: 'owner', projectKeys: [projectKey] }
  }

  const { default: plugin } = await import(pathToFileURL(join(path, manifest.main)).href)
  const invoke = await preparePlugin(
    plugin,
    manifest.contributes.commands.map(({ id }) => id),
    manifest.contributes.events.map(({ on }) => on)
  )
  const overview = () => invoke('panel.read', context, { projectKey, view: 'overview', filter: {} })

  assert.deepEqual(await invoke('panel.sync', context, { projectKey }), {
    state: 'ok',
    complete: true
  })
  assert.equal((await overview()).measures.completed, 1)
  assert.deepEqual(await invoke('drift.read', context, { projectKey }), { counts: null })

  enabled = false
  assert.deepEqual(await invoke('panel.sync', context, { projectKey }), {
    state: 'not_enabled',
    complete: false
  })
  const stored = await overview()
  assert.equal(stored.observation.provider, 'not_enabled')
  assert.equal(stored.measures.runs, 1)
  assert.equal(stored.measures.cost.quality, 'unavailable')

  // Without a secret store, only cases whose answers are public can be kept.
  const act = (input) => invoke('datasets.act', context, { projectKey, ...input })
  assert.deepEqual(await act({ action: 'add-seeds' }), { added: 6 })
  const { cases } = await invoke('datasets.read', context, { projectKey, view: 'list' })
  const { caseKey, revision } = cases[0]
  assert.deepEqual(await act({ action: 'verify', caseKey, revision }), { running: false })
  const verified = await invoke('datasets.read', context, { projectKey, view: 'case', caseKey })
  assert.equal(verified.verified, 'passed')
  assert.deepEqual(await act({ action: 'add-seeds', set: 'behavior' }), { added: 8 })
  assert.deepEqual(await act({ action: 'add-seeds', set: 'pipeline' }), { added: 0 })

  // The packed plugin also carries both samples, which start no agent and wait for their owner.
  for (const sample of ['reviewers', 'behavior']) {
    const ask = (input) => invoke('reviews.act', context, { projectKey, ...input })
    const { reviewId } = await ask({ action: 'add-sample', sample })
    const read = { projectKey, view: 'experiment', reviewId }
    const { experiment } = await invoke('reviews.read', context, read)
    assert.equal(experiment.state, 'planned')
    assert.deepEqual(
      await ask({ action: 'approve', reviewId, planDigest: experiment.planDigest }),
      {
        problem: 'no_freeze',
        detail: null
      }
    )
  }

  const plan = {
    format: 'quirky.reviewer-experiment',
    version: 1,
    name: 'Real reviewer',
    purpose: 'search',
    arms: [
      {
        id: 'general',
        name: 'General',
        prompt: 'Review the change.',
        skills: [],
        agent: 'claude',
        model: 'a-model',
        effort: 'high',
        tools: ['Read', 'Grep', 'Glob']
      }
    ],
    change: null,
    repeats: 1,
    eligible: null,
    rubric: { version: 1, lineWindow: 3, sharedWords: 2 },
    budget: {
      maxReviews: 6,
      minutesPerReview: 10,
      maxSpend: { currency: 'USD', micros: '6000000' }
    },
    runner: { kind: 'sessions' }
  }
  const upload = { projectKey, uploadId: 'plan', index: 0, text: JSON.stringify(plan) }
  await invoke('datasets.upload', context, upload)
  const live = await invoke('reviews.act', context, {
    projectKey,
    action: 'add',
    uploadId: 'plan'
  })
  const refused = await invoke('reviews.read', context, {
    projectKey,
    view: 'experiment',
    reviewId: live.reviewId
  })
  assert.equal(refused.experiment.state, 'refused')

  // So does the simulated experiment.
  const added = await invoke('experiments.act', context, { projectKey, action: 'add-sample' })
  const simulated = await invoke('experiments.read', context, {
    projectKey,
    view: 'experiment',
    experimentId: added.experimentId
  })
  assert.equal(simulated.results.candidates.length, 4)

  await invoke('panel.action', context, { projectKey, action: 'delete' })
  assert.equal((await overview()).observedRuns, 0)
  assert.ok(readdirSync(profile).every((file) => file.startsWith('evaluations.db')))
  await assert.rejects(
    invoke('panel.sync', context, { projectKey: 'project:other' }),
    /scope_denied/
  )
})
