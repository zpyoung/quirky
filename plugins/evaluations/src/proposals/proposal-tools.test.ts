import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { AGENT, openImprovements, PROJECT, repeatedFailures } from './improvement-scene.fixture'
import { PARENT_ARTIFACT } from './proposal-fixtures'
import { listProposals, proposalDetail } from './proposal-views'
import { proposalKey } from './proposal-store'
import { ScriptedWork } from './scripted-work.fixture'

vi.mock('./observation-source', () => ({ observeProject: () => repeatedFailures() }))

const work = new ScriptedWork()
let scene: Awaited<ReturnType<typeof openImprovements>>
let findingId: string

const idea = (changes: Record<string, unknown> = {}) => ({
  operationId: 'draft-1',
  findingId,
  title: 'Say what a repair has to prove',
  statement: 'A repair that names its cause solves more cases.',
  minimumEffect: 0.1,
  falsifiers: ['No more cases are solved.'],
  negativeCases: ['Work that was right at once.'],
  successCriteria: ['More cases are solved.'],
  rejectionConditions: ['A clean case fails.'],
  rollbackTriggers: ['Fewer issues stay solved.'],
  minimumUnits: 20,
  spendLimitMicros: 40_000_000,
  change: {
    kind: 'objective',
    parts: ['prompt'],
    environment: 'macOS 26',
    providers: 'Example model 5',
    attemptCostMicros: 500_000,
    until: new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10)
  },
  ...changes
})
const drafted = z.object({
  ok: z.literal(true),
  value: z.object({ ok: z.literal(true), proposalId: z.string() })
})
const stored = () => listProposals(scene.records, PROJECT, {}).items
const detailOf = (proposalId: string) =>
  proposalDetail(scene.records, proposalKey(PROJECT, proposalId))

beforeEach(async () => {
  scene = await openImprovements(() => work)
  expect(await scene.run('proposals.act', { action: 'analyze', from: 0, to: 5_000 })).toMatchObject(
    { ok: true, progress: 'finished' }
  )
  const found = z
    .object({ value: z.object({ items: z.array(z.object({ id: z.string() })) }) })
    .parse(await scene.tool('evaluations_findings', { status: 'supported' }))
  expect(found.value.items).toHaveLength(1)
  findingId = found.value.items[0].id
})
afterEach(() => scene.db.close())

it('gives an agent no tool that decides, starts or ends anything', async () => {
  const listed = z
    .object({
      skill: z.object({ instructions: z.string().min(1) }),
      tools: z.array(z.object({ name: z.string(), inputSchema: z.looseObject({}) }))
    })
    .parse(await scene.run('proposals.tools', { method: 'list' }, { source: AGENT }))
  expect(listed.tools.map(({ name }) => name)).toEqual([
    'evaluations_findings',
    'evaluations_feedback',
    'evaluations_draft'
  ])
  await expect(scene.tool('proposals.act', { action: 'submit' })).rejects.toThrow('scope_denied')
})

it('keeps a draft a draft, also when the agent’s call arrives as one from the desktop', async () => {
  const caller = { kind: 'desktop' as const, source: AGENT }
  const { proposalId } = drafted.parse(await scene.tool('evaluations_draft', idea(), caller)).value
  const shown = detailOf(proposalId)
  expect(shown?.proposal).toMatchObject({ status: 'draft', proposer: { kind: 'agent' } })
  const request = { proposalId, operationId: 'decision', expectedRevision: shown?.revision }
  for (const action of [
    { action: 'submit' },
    { action: 'authorize', shownDigest: shown?.digest, budgetMicros: 1_000_000 },
    { action: 'dismiss', shownDigest: shown?.digest, reason: 'No.' }
  ]) {
    await expect(scene.run('proposals.act', { ...request, ...action }, caller)).rejects.toThrow(
      'scope_denied'
    )
  }
  expect(detailOf(proposalId)).toEqual(shown)
})

it('refuses a draft when the host can’t say which agent sent it', async () => {
  for (const invocation of [{ kind: 'desktop' as const }, { kind: 'local-cli' as const }]) {
    expect(await scene.tool('evaluations_draft', idea(), invocation)).toMatchObject({
      ok: false,
      code: 'agent_not_verified'
    })
  }
  expect(stored()).toEqual([])
})

it('finds the first draft when the agent sends it again after a lost answer', async () => {
  const first = await scene.tool('evaluations_draft', idea())
  expect(await scene.tool('evaluations_draft', idea())).toEqual(first)
  expect(stored()).toHaveLength(1)
})

it('frees the idea of a draft once its cases are replaced, so that it can be drafted again', async () => {
  const { proposalId } = drafted.parse(await scene.tool('evaluations_draft', idea())).value
  const again = (operationId: string) => scene.tool('evaluations_draft', idea({ operationId }))
  expect(await again('draft-2')).toMatchObject({ value: { kind: 'unchanged', proposalId } })

  scene.datasets.partitions.freeze({ 'family-0': 'development' }, 'owner')
  const next = await again('draft-3')
  expect(next).toMatchObject({ value: { ok: true, kind: 'new' } })
  expect(detailOf(proposalId)?.proposal.status).toBe('stale')

  scene.datasets.partitions.freeze({ 'family-1': 'development' }, 'owner')
  await scene.pass()
  expect(stored().map(({ status }) => status)).toEqual(['stale', 'stale'])
})

it('refuses an exact change and says why', async () => {
  const change = { kind: 'direct', path: '/stages/0/prompt', after: 'Look twice.' }
  expect(await scene.tool('evaluations_draft', idea({ change }))).toMatchObject({
    ok: true,
    value: { ok: false, reasons: [{ code: 'candidate_artifact_missing' }] }
  })
  expect(stored()).toEqual([])
})

it('tells the agent nothing about a person’s decisions or what came of them', async () => {
  const { proposalId } = drafted.parse(await scene.tool('evaluations_draft', idea())).value
  const feedback = () => scene.tool('evaluations_feedback', { proposalId })
  const before = await feedback()
  const act = async (input: Record<string, unknown>) => {
    const shown = detailOf(proposalId)
    const answer = await scene.run('proposals.act', {
      proposalId,
      operationId: `step-${String(input.action)}`,
      expectedRevision: shown?.revision,
      ...(input.action === 'authorize' ? { shownDigest: shown?.digest } : {}),
      ...input
    })
    expect(answer).toMatchObject({ ok: true })
  }
  await act({ action: 'submit' })
  await act({ action: 'authorize', budgetMicros: 40_000_000 })
  expect(await feedback()).toEqual(before)
  await act({ action: 'queue' })
  await act({ action: 'launch' })
  expect(await feedback()).toEqual({
    ok: true,
    value: {
      items: [
        {
          proposalId,
          progress: 'launched',
          dismissalReason: null,
          sources: [],
          developmentResults: []
        }
      ],
      matching: 1,
      nextCursor: null
    }
  })
})

it('drafts for the pipeline in use, and only while the runs used that same version', async () => {
  const newer = { id: 'feature', revision: 2, digest: 'f'.repeat(64), definition: PARENT_ARTIFACT }
  scene.pipelines.answer = { definition: newer }
  expect(await scene.tool('evaluations_draft', idea())).toMatchObject({
    ok: true,
    value: { ok: false, reasons: [{ code: 'evidence_from_other_revision' }] }
  })
  scene.pipelines.unavailable = 'incompatible'
  expect(await scene.tool('evaluations_draft', idea())).toMatchObject({
    ok: false,
    code: 'pipelines_outdated'
  })
})
