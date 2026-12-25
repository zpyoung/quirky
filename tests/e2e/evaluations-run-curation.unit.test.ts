import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, expect, it } from 'vitest'
import { z } from 'zod'
import evaluations from '../../plugins/evaluations/src/worker'
import {
  FIXTURE_PROJECT,
  SEEDED_SECRET,
  TwoRepositoryRun
} from '../../plugins/pipelines/src/replay/two-repository-run-fixture'
import pipelines from '../../plugins/pipelines/src/worker'
import { createExecutionSnapshotsHost } from '../../src/main/plugins/plugin-execution-snapshot-owner'
import { pluginManifestSchema } from '../../src/shared/plugins/plugin-manifest'
import { handoffIdIn, openPipelinesTools, recordStarts } from './helpers/pipelines-agent-tools'

const HIDDEN = 'the order list must still name the saved order'
const cleanups: (() => void)[] = []
afterEach(() => {
  evaluations.dispose?.()
  pipelines.dispose?.()
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

function manifestOf(id: string) {
  const text = readFileSync(`plugins/${id}/quirky-plugin.json`, 'utf8')
  return pluginManifestSchema.parse(JSON.parse(text.replaceAll('__FIRST_V2_HOST__', '2.0.0')))
}

const answers = (tests: string) => ({
  format: 'quirky.evaluation-answers',
  version: 1,
  environment: { runtime: 'node', minimumMajor: 20, notes: null },
  facts: {
    title: 'Service hand-over',
    family: 'orders',
    label: 'clean-control',
    taskClass: 'review',
    risk: 'low',
    difficulty: 'easy',
    repository: 'shop/service',
    answersPublishedAt: null,
    provenance: {
      origin: 'historical',
      sources: [],
      confirmation: { method: 'git-history', detail: 'Merged and kept.' },
      notes: null
    }
  },
  answers: {
    expected: HIDDEN,
    tests: [{ path: 'hidden.mjs', text: tests }],
    command: ['node', 'hidden.mjs'],
    timeoutSeconds: 20,
    checks: ['built'],
    defects: [],
    reference: null
  }
})

async function playToTheEnd(run: TwoRepositoryRun) {
  await run.play()
  await run.readDiffs()
}

/** Both shipped workers, a real run, and the host's own snapshot runner. */
async function setup(play: (run: TwoRepositoryRun) => Promise<void> = playToTheEnd) {
  const run = new TwoRepositoryRun(true)
  cleanups.push(() => run.dispose())
  await play(run)
  const profile = join(run.directory, 'evaluations')
  const secrets = new Map<string, string>()
  const snapshots = createExecutionSnapshotsHost({
    profileDirectory: run.directory,
    resolveWorkspace: async (id) => ({
      kind: 'git',
      path: run.path(id.replace('worktree:', '')),
      remote: false
    }),
    countActiveSessions: () => 0
  })
  const manifests = { pipelines: manifestOf('pipelines'), evaluations: manifestOf('evaluations') }
  const provides = manifests.pipelines.contributes.provides ?? []
  const provider = await preparePlugin(pipelines, [
    ...manifests.pipelines.contributes.commands.map(({ id }) => id),
    ...provides.map(({ handler }) => handler),
    ...(manifests.pipelines.contributes.liveResources ?? []).map(({ handler }) => handler)
  ])
  const invoke = await preparePlugin(
    evaluations,
    manifests.evaluations.contributes.commands.map(({ id }) => id),
    ['pullRequest.observed']
  )
  const catalog = async () => ({
    approved: [FIXTURE_PROJECT],
    projects: [{ id: 'shop', displayName: 'Shop', sourceRepoIds: ['repo-service', 'repo-web'] }],
    folders: [],
    worktrees: ['service', 'web'].map((id) => ({ id, repoId: `repo-${id}`, projectId: 'shop' }))
  })
  const context = (kind: string, plugin: string, extra: Record<string, unknown> = {}) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the commands exercised here use only these host capabilities.
    ({
      invocation: { kind, subject: 'owner', projectKeys: [FIXTURE_PROJECT] },
      profile: { directory: async () => ({ path: plugin, generation: 'current' }) },
      projects: { catalog },
      agentUsage: { changes: async () => ({ items: [], cursor: null }) },
      ...extra
    }) as unknown as Context
  const send: Context['requests']['send'] = async ({ pluginKey, name, version, input }) => {
    const declared = manifests.evaluations.contributes.requests?.some(
      (route) => route.pluginKey === pluginKey && route.name === name && route.version === version
    )
    const route = provides.find((item) => item.name === name && item.version === version)
    if (!declared || !route?.consumers.includes('quirky.evaluations')) {
      return { available: false, reason: 'incompatible' }
    }
    const result = await provider(
      route.handler,
      context('plugin', join(run.directory, 'profile')),
      input
    )
    return { available: true, result: z.record(z.string(), z.unknown()).parse(result) }
  }
  const call = (kind: string) => (command: string, input: Record<string, unknown>) =>
    invoke(
      command,
      context(kind, profile, {
        requests: { send },
        secrets: {
          get: async (key: string) => ({ value: secrets.get(key) ?? null }),
          set: async (key: string, value: string) => {
            secrets.set(key, value)
            return { ok: true }
          }
        },
        executionSnapshots: {
          run: (request: Parameters<typeof snapshots.run>[1]) =>
            snapshots.run('quirky.evaluations', request, new AbortController().signal)
        }
      }),
      { projectKey: FIXTURE_PROJECT, ...input }
    )
  return { run, profile, owner: call('desktop'), phone: call('paired-device') }
}

const outputsSchema = z.object({
  outputs: z.array(
    z.object({ key: z.string(), member: z.string(), problem: z.string().nullable() })
  )
})
const curatedSchema = z.object({ caseKey: z.string(), revision: z.number() })
const caseSchema = z.object({
  digest: z.string(),
  status: z.string(),
  checks: z.array(z.object({ part: z.string(), passed: z.boolean(), detail: z.string() })),
  provenance: z.object({ sources: z.array(z.object({ kind: z.string(), id: z.string() })) }),
  documents: z.array(z.object({ id: z.string() }))
})

it('curates, rebuilds, admits and withdraws a case from a real run without writing its answers in the clear', async () => {
  const { run, profile, owner, phone } = await setup()
  const { outputs } = outputsSchema.parse(
    await owner('datasets.read', { view: 'run-outputs', runId: run.runId })
  )
  const output = outputs.find(({ member, problem }) => member === 'service' && problem === null)
  await owner('datasets.upload', {
    uploadId: 'answers',
    index: 0,
    text: JSON.stringify(
      answers(
        `import { existsSync, writeFileSync } from 'node:fs'
const built = existsSync('start.txt') && existsSync('orders.txt')
writeFileSync(process.env.QUIRKY_CHECK_REPORT, JSON.stringify({ checks: { built } }))`
      )
    )
  })
  const curated = await owner('datasets.act', {
    action: 'curate',
    uploadId: 'answers',
    runId: run.runId,
    outputKey: output?.key
  })
  const { caseKey, revision } = curatedSchema.parse(curated)
  expect(await owner('datasets.act', { action: 'verify', caseKey, revision })).toEqual({
    running: false
  })
  const read = async () => caseSchema.parse(await owner('datasets.read', { view: 'case', caseKey }))
  const verified = await read()
  expect(verified.checks).toEqual([
    { part: 'base', passed: true, detail: 'rebuilt' },
    { part: 'hidden-answers', passed: true, detail: 'none found' },
    { part: 'control', passed: true, detail: 'every check passed' }
  ])
  expect(verified.provenance.sources).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: 'run', id: run.runId }),
      expect.objectContaining({ kind: 'artifact' })
    ])
  )
  const text = async (document: string) =>
    JSON.stringify(await owner('datasets.read', { view: 'text', caseKey, revision, document }))
  expect(await text('requirements')).toContain('Orders are saved.')
  expect(await text('requirements')).not.toContain(SEEDED_SECRET)
  expect(await text('tests')).toContain('QUIRKY_CHECK_REPORT')

  await owner('datasets.act', {
    action: 'admitted',
    caseKey,
    revision,
    note: 'Read everything.'
  })
  expect(await read()).toMatchObject({ status: 'admitted' })
  expect(await phone('datasets.read', { view: 'list' })).toEqual({ counts: { admitted: 1 } })
  await expect(phone('datasets.read', { view: 'case', caseKey })).rejects.toThrow('scope_denied')

  const stored = () =>
    readdirSync(profile)
      .map((file) => readFileSync(join(profile, file), 'latin1'))
      .join('')
  expect(stored()).not.toContain('Orders are saved.')
  expect(stored()).not.toContain(HIDDEN)
  expect(stored()).not.toContain('Service hand-over')

  const db = new DatabaseSync(join(profile, 'evaluations.db'))
  const { participant } = z
    .object({ participant: z.string() })
    .parse(db.prepare('SELECT participant FROM dataset_cases').get())
  db.close()
  const sealed = participant.slice(0, 300)
  expect(stored()).toContain(sealed)

  await owner('datasets.act', { action: 'withdraw', caseKey, note: 'The customer asked.' })
  expect(await read()).toMatchObject({
    status: 'withdrawn',
    digest: verified.digest,
    documents: []
  })
  expect(stored()).not.toContain(sealed)
})

it('still offers the other hand-overs when Pipelines can’t read one of them', async () => {
  const { run, owner } = await setup()
  run.db.db
    .prepare(
      `UPDATE run_evidence SET body_json = body_json || ' '
       WHERE record = 'output' AND json_extract(body_json, '$.member.key') = 'web'`
    )
    .run()
  const { outputs } = outputsSchema.parse(
    await owner('datasets.read', { view: 'run-outputs', runId: run.runId })
  )
  expect(new Set(outputs.map(({ member }) => member))).toEqual(new Set(['service']))
})

it('refuses a base whose files no longer match what was recorded', async () => {
  const { run, owner } = await setup()
  const value = answers('')
  const base = {
    kind: 'repository',
    repoId: 'repo-service',
    commit: run.head('service'),
    tree: 'a'.repeat(40)
  }
  await owner('datasets.upload', {
    uploadId: 'case',
    index: 0,
    text: JSON.stringify({
      format: 'quirky.evaluation-case',
      version: 1,
      participant: {
        requirements: 'Keep orders.',
        base,
        change: null,
        environment: value.environment
      },
      facts: value.facts,
      answers: value.answers
    })
  })
  const { caseKey, revision } = curatedSchema.parse(
    await owner('datasets.act', { action: 'import', uploadId: 'case' })
  )
  await owner('datasets.act', { action: 'verify', caseKey, revision })
  const { checks } = caseSchema.parse(await owner('datasets.read', { view: 'case', caseKey }))
  expect(checks).toEqual([
    { part: 'base', passed: false, detail: expect.stringContaining('base_differs') }
  ])
  expect(
    await owner('datasets.act', { action: 'admitted', caseKey, revision, note: 'Fine.' })
  ).toMatchObject({ problem: 'not_verified' })
})

const reportSchema = z.object({
  report: z.object({
    defects: z.record(z.string(), z.unknown()),
    repair: z.record(z.string(), z.unknown()),
    cohorts: z.object({
      groups: z.array(z.object({ detectors: z.array(z.record(z.string(), z.unknown())) }))
    })
  }),
  objections: z.array(z.object({ key: z.string(), name: z.string(), state: z.string() }))
})

const startReviewedBuild = (run: TwoRepositoryRun) =>
  run.start([
    {
      id: 'build',
      name: 'Build',
      prompt: 'Build the change.',
      gate: { kind: 'evidence', check: 'shell', command: 'test -f built.txt' }
    },
    { id: 'review', name: 'Review', prompt: 'Review it.', skill: null, gate: { kind: 'reviewer' } }
  ])

async function followOutcomes(owner: Awaited<ReturnType<typeof setup>>['owner'], runId: string) {
  await owner('panel.sync', {})
  await owner('outcomes.act', {
    action: 'rule',
    rule: {
      windowDays: 7,
      requireChecks: false,
      requireReview: false,
      qualityBar: null,
      laborRate: null,
      allocateExperiments: false
    },
    after: 0
  })
  await owner('outcomes.act', {
    action: 'link-run',
    runId,
    issue: 'SHOP-1',
    note: 'Started for it.'
  })
}

/** Drives a run to its end and gives back what decided its course. `look` runs in between. */
async function decisionsOf(run: TwoRepositoryRun, look: () => Promise<void> = async () => {}) {
  const outcomes: string[] = []
  const advance = async (stageId: string) => {
    outcomes.push(await run.advance(stageId))
    await look()
  }
  const review = async (member: 'service' | 'web', findings: string[]) => {
    await run.launch('review', member, 'check')
    // As the reviewers' tool records it: it knows the caller, not which session that was.
    await run.engine.recordReviewerVerdict(FIXTURE_PROJECT, {
      runId: run.runId,
      stageId: 'review',
      memberKey: member,
      bySessionId: 'tool:trusted-local:runtime',
      status: findings.length > 0 ? 'fail' : 'pass',
      summary: 'Read the change.',
      ...(findings.length > 0
        ? {
            findingKeys: findings.map((id) => ({
              id,
              expected: 'A saved order is listed.',
              observed: 'The list is empty.',
              reproduction: 'Save an order, then list orders.'
            }))
          }
        : {})
    })
    await look()
  }
  await run.launch('build', 'service', 'work')
  await run.launch('build', 'web', 'work')
  run.commit('web', 'built.txt', 'web change\n')
  await advance('build')
  run.commit('service', 'built.txt', 'service change\n')
  await advance('build')
  await review('service', ['orders-lost'])
  await review('web', [])
  await advance('review')
  await run.launch('review', 'service', 'fix')
  run.commit('service', 'orders.txt', 'service fix\n')
  await review('service', [])
  await advance('review')
  const record = run.runs.getRun(FIXTURE_PROJECT, run.runId)
  return {
    outcomes,
    status: record?.status,
    stages: Object.values(record?.stages ?? {}).map(({ status, attempts }) => [status, attempts]),
    hostCalls: run.hostCalls
  }
}

it('judges what reviewers and checks caught in a real run, which goes the same way without Evaluations', async () => {
  const alone = new TwoRepositoryRun(true)
  cleanups.push(() => alone.dispose())
  await startReviewedBuild(alone)
  const expected = await decisionsOf(alone)

  const { run, owner } = await setup(startReviewedBuild)
  await followOutcomes(owner, run.runId)
  const read = async () =>
    reportSchema.parse(await owner('outcomes.read', { view: 'verification' }))
  // Someone calls every finding a false alarm as soon as it is there. The gates must not care.
  const doubt = async () => {
    await owner('panel.sync', {})
    for (const { key, state } of (await read()).objections) {
      if (state === 'unresolved') {
        await owner('outcomes.act', {
          action: 'judge-objection',
          operationId: `doubt-${key}`,
          recordKey: key,
          ruling: { verdict: 'false-alarm' },
          note: 'Not sure about this.',
          evidence: null
        })
      }
    }
  }
  expect(await decisionsOf(run, doubt)).toEqual(expected)

  const { objections } = await read()
  expect(objections.map(({ name, state }) => [name, state])).toEqual([
    ['orders-lost', 'false-alarm'],
    [expect.stringContaining('build'), 'false-alarm']
  ])
  for (const { key } of objections) {
    await owner('outcomes.act', {
      action: 'judge-objection',
      operationId: `confirm-${key}`,
      recordKey: key,
      ruling: { verdict: 'new-defect' },
      note: 'Reproduced on that commit.',
      evidence: null
    })
  }
  const { report } = await read()
  expect(report).toMatchObject({
    defects: { distinct: 2, caught: 2, exclusive: 2, shared: 0 },
    repair: { defects: 2, verified: 1, unchecked: 1 }
  })
  // One reviewer at a time was at work, so each verdict is that session's and none stayed silent.
  expect(report.cohorts.groups[0]?.detectors.filter(({ kind }) => kind === 'review')).toMatchObject(
    [{ agent: 'claude', model: 'opus', visits: { total: 3, failed: 1, passed: 2 }, caught: 1 }]
  )
  expect(
    await owner('outcomes.read', { view: 'objection', recordKey: objections[0]?.key })
  ).toMatchObject({ text: { observed: 'The list is empty.' } })
})

const defectsSchema = z.object({
  report: z.object({
    defects: z.record(z.string(), z.unknown()),
    cohorts: z.object({
      groups: z.array(
        z.object({
          detectors: z.array(z.looseObject({ key: z.string(), agent: z.string().nullable() }))
        })
      )
    })
  }),
  objections: z.array(z.object({ key: z.string(), name: z.string() }))
})
const looksSchema = z.object({
  defect: z.object({
    earlier: z.array(
      z.object({
        key: z.string(),
        reason: z.string(),
        detector: z.object({ key: z.string(), agent: z.string().nullable() })
      })
    )
  })
})

it('credits each of two reviewers at work with what it reported through the tool, and CI with the defect both missed', async () => {
  const { run, owner } = await setup((started) =>
    started.start([
      {
        id: 'build',
        name: 'Build',
        prompt: 'Build the change.',
        gate: { kind: 'evidence', check: 'shell', command: 'test -f built.txt' }
      },
      {
        id: 'review',
        name: 'Review',
        prompt: 'Review it.',
        skill: null,
        gate: { kind: 'reviewer' }
      },
      {
        id: 'ci',
        name: 'CI',
        prompt: 'Wait for CI.',
        gate: { kind: 'evidence', check: 'shell', command: '! grep -q D3 built.txt' }
      }
    ])
  )
  const starts = recordStarts(run.workstreams)
  const { tool } = await openPipelinesTools({
    profile: join(run.directory, 'profile'),
    projectKey: FIXTURE_PROJECT,
    workstreams: run.workstreams,
    gates: run.gates
  })
  const { runId } = run
  const advance = (stageId: string) => tool('stage_advance', { runId, stageId })
  const startReviewer = async (memberKey: 'service' | 'web', agent: string) => {
    await run.engine.launchStageWorker(FIXTURE_PROJECT, {
      runId,
      stageId: 'review',
      memberKey,
      role: 'check',
      operationId: `review-${starts.length}`,
      enabledAgents: [{ agent, defaultModel: null, isStructuredNativeChat: true }]
    })
    const instructions = starts.at(-1)
    if (!instructions) {
      throw new Error('The reviewer did not start')
    }
    // The reviewer knows of itself only what its instructions say.
    return (findings: string[]) =>
      tool('stage_verdict', {
        runId,
        stageId: 'review',
        memberKey,
        handoffId: handoffIdIn(instructions),
        status: findings.length > 0 ? 'fail' : 'pass',
        summary: 'Read the change.',
        findings: findings.map((id) => ({ id }))
      })
  }

  await run.launch('build', 'service', 'work')
  run.commit('service', 'built.txt', 'D1 D2 D3\n')
  run.commit('web', 'built.txt', 'web change\n')
  await advance('build')
  const first = await startReviewer('service', 'claude')
  const second = await startReviewer('service', 'codex')
  const web = await startReviewer('web', 'claude')
  await second(['D1', 'D2'])
  await web([])
  await first(['D1'])
  await advance('review')
  await run.launch('review', 'service', 'fix')
  run.commit('service', 'built.txt', 'D3\n')
  const again = await startReviewer('service', 'claude')
  await again([])
  await advance('review')
  expect(await advance('ci')).toMatchObject({ value: { outcome: 'failed' } })

  await followOutcomes(owner, runId)
  await owner('panel.sync', {})
  const read = async () =>
    defectsSchema.parse(await owner('outcomes.read', { view: 'verification' }))
  const act = (recordKey: string, input: Record<string, unknown>) =>
    owner('outcomes.act', {
      operationId: randomUUID(),
      recordKey,
      note: 'Reproduced on that commit.',
      evidence: null,
      ...input
    })
  const { objections } = await read()
  expect(objections.map(({ name }) => name).sort()).toEqual(['D1', 'D1', 'D2', 'ci:shell'])
  const [d1, d1Again] = objections.filter(({ name }) => name === 'D1')
  const d2 = objections.find(({ name }) => name === 'D2')
  const d3 = objections.find(({ name }) => name === 'ci:shell')
  if (!d1 || !d1Again || !d2 || !d3) {
    throw new Error('Expected three defects, the first one twice')
  }
  for (const { key } of [d1, d2, d3]) {
    await act(key, { action: 'judge-objection', ruling: { verdict: 'new-defect' } })
  }
  await act(d1Again.key, {
    action: 'judge-objection',
    ruling: { verdict: 'same-defect', as: d1.key }
  })
  const looksAt = async (recordKey: string) =>
    looksSchema.parse(await owner('outcomes.read', { view: 'objection', recordKey })).defect.earlier

  // Someone says D3 was there from the start, and that only one of the two is meant to catch it.
  for (const { key, detector } of await looksAt(d3.key)) {
    await act(d3.key, { action: 'confirm-presence', visit: key, present: true })
    await act(d3.key, {
      action: 'decide-eligibility',
      detector: detector.key,
      eligible: detector.agent === 'codex'
    })
  }
  expect((await looksAt(d3.key)).map(({ detector, reason }) => [detector.agent, reason])).toEqual([
    // The build's own check.
    [null, 'not-eligible'],
    ['codex', 'missed'],
    ['claude', 'not-eligible'],
    ['claude', 'not-eligible']
  ])
  const { report } = await read()
  expect(report.defects).toMatchObject({ distinct: 3, caught: 3, shared: 1, exclusive: 2 })
  const detectors = report.cohorts.groups[0]?.detectors ?? []
  expect(detectors.filter(({ kind }) => kind === 'review')).toHaveLength(2)
  expect(detectors.find(({ agent }) => agent === 'codex')).toMatchObject({
    caught: 2,
    exclusive: 1,
    shared: 1,
    missed: 1,
    visits: { total: 1, unmatched: 0 }
  })
  expect(detectors.find(({ agent }) => agent === 'claude')).toMatchObject({
    caught: 1,
    exclusive: 0,
    shared: 1,
    visits: { total: 3, unmatched: 0 }
  })
  expect(detectors.find(({ id }) => id === 'ci:shell')).toMatchObject({ caught: 1, exclusive: 1 })
})
