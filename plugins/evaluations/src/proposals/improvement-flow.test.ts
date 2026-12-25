import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { openRegisteredWorker, type RegisteredWorker } from '../contracts/registered-worker.fixture'
import type { JsonValue } from '../evidence/canonical-digest'
import { statement } from '../experiments/recorded-experiment.fixture'
import { DRAFT_TEMPLATE } from '../search/search-file'
import { AGENT, repeatedFailures } from './improvement-scene.fixture'
import { PARENT, PARENT_ARTIFACT } from './proposal-fixtures'
import type * as Settlement from './proposal-work-settlement'

type Crash = 'before-start' | 'after-start' | null
const crash = vi.hoisted((): { next: Crash } => ({ next: null }))
vi.mock('./observation-source', () => ({ observeProject: () => repeatedFailures() }))
vi.mock('./proposal-work-settlement', async (original) => {
  const actual = await original<typeof Settlement>()
  return {
    ...actual,
    sendProposalWork: async (...sent: Parameters<typeof actual.sendProposalWork>) => {
      const { next } = crash
      crash.next = null
      if (next === 'after-start') {
        const [, , work, request] = sent
        await work.start(request)
      }
      if (next) {
        throw new Error('crashed')
      }
      return actual.sendProposalWork(...sent)
    }
  }
})

const LEARN = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta']
const COMPARE = ['eta', 'theta', 'iota', 'kappa', 'lambda', 'mu']
const FAMILIES = [...LEARN, ...COMPARE]
const MINUTES = 240_000

const reasons = z.array(z.object({ code: z.string() }))
const proposalSchema = z.object({
  id: z.string(),
  revision: z.number(),
  digest: z.string(),
  status: z.string(),
  searchPreview: z.object({ cases: z.number(), attempts: z.number(), reasons }).nullable(),
  search: z.object({ searchId: z.string(), state: z.string() }).nullable(),
  comparison: z.object({
    preview: z
      .object({
        digest: z.string(),
        names: z.array(z.string()),
        cases: z.number(),
        attempts: z.number(),
        limitMicros: z.number(),
        reasons
      })
      .nullable()
  }),
  spend: z.object({
    chargedMicros: z.number(),
    heldMicros: z.number(),
    hasUnknownCost: z.boolean()
  }),
  work: z.array(
    z.object({ kind: z.string(), status: z.string(), reference: z.string().nullable() })
  ),
  verdicts: z.array(z.object({ outcome: z.string(), reasons }))
})
const foldersSchema = z.object({
  folders: z.array(z.object({ workspaceId: z.string(), path: z.string(), arm: z.string() }).loose())
})

let worker: RegisteredWorker
beforeEach(async () => {
  const { definition } = PARENT.configuration
  worker = await openRegisteredWorker({
    definition: { ...definition, definition: PARENT_ARTIFACT }
  })
  await worker.admit(FAMILIES)
  await worker.admit(['nu', 'xi'], 'clean-control')
  await worker.freeze({
    ...Object.fromEntries([...LEARN, 'nu'].map((family) => [family, 'development'])),
    ...Object.fromEntries([...COMPARE, 'xi'].map((family) => [family, 'validation']))
  })
}, MINUTES)
afterEach(() => worker.close())

const fine = { problem: undefined, reasons: undefined }
async function act(command: string, input: Record<string, unknown>) {
  const outcome = z.looseObject({}).parse(await worker.send(command, input))
  expect({ ...fine, ...outcome }).toMatchObject(fine)
  return outcome
}
const read = async (proposalId: string) =>
  proposalSchema.parse(await worker.send('proposals.read', { view: 'proposal', proposalId }))

let steps = 0
const requestFor = ({ id, revision }: { id: string; revision: number }) => ({
  proposalId: id,
  expectedRevision: revision,
  operationId: `step-${(steps += 1)}`
})
async function step(proposalId: string, action: string, input: Record<string, unknown> = {}) {
  const shown = await read(proposalId)
  await act('proposals.act', { ...requestFor(shown), action, ...input })
}

/** An agent drafts from what was found. */
async function draft(): Promise<string> {
  await act('proposals.act', { action: 'analyze', from: 0, to: 5_000 })
  const tool = (name: string, input: Record<string, unknown>) =>
    worker.send(
      'proposals.tools',
      { method: 'call', name, input },
      { kind: 'local-cli', source: AGENT }
    )
  const { value } = z
    .object({ value: z.object({ items: z.array(z.object({ id: z.string() })) }) })
    .parse(await tool('evaluations_findings', { status: 'supported' }))
  const drafted = await tool('evaluations_draft', {
    operationId: 'draft-1',
    findingId: value.items[0].id,
    title: 'Say what a repair has to prove',
    statement: 'A repair that names its cause solves more cases.',
    minimumEffect: 0.1,
    falsifiers: ['No more cases are solved.'],
    negativeCases: ['Work that was right at once.'],
    successCriteria: ['More cases are solved.'],
    rejectionConditions: ['A clean case fails.'],
    rollbackTriggers: ['Fewer issues stay solved.'],
    minimumUnits: 6,
    spendLimitMicros: 40_000_000,
    change: {
      kind: 'objective',
      parts: ['prompt'],
      environment: 'macOS 26',
      providers: 'Model 5',
      attemptCostMicros: 500_000,
      drafts: 1,
      until: new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10)
    }
  })
  return z
    .object({ value: z.object({ ok: z.literal(true), proposalId: z.string() }) })
    .parse(drafted).value.proposalId
}

async function approve(proposalId: string) {
  await step(proposalId, 'submit')
  const { digest } = await read(proposalId)
  await step(proposalId, 'authorize', { shownDigest: digest, budgetMicros: 40_000_000 })
  await step(proposalId, 'queue')
}

const ANSWER = FAMILIES.concat('nu', 'xi')
/** Everyone who works in a folder with this setup gives `answer(arm)`. */
async function attempts(
  section: 'searches' | 'experiments',
  owner: Record<string, string>,
  answer: (arm: string) => number
) {
  for (;;) {
    await act(`${section}.act`, { action: 'open-folders', ...owner })
    const { folders } = foldersSchema.parse(
      await worker.send(`${section}.read`, { view: 'folders', ...owner })
    )
    if (folders.length === 0) {
      return
    }
    await Promise.all(
      folders.map(({ path, arm }) =>
        writeFile(
          join(path, 'answer.js'),
          ANSWER.map((name) => `export const ${name} = () => ${answer(arm)}\n`).join('')
        )
      )
    )
    const results = folders.map(({ workspaceId }) => ({
      workspaceId,
      ...statement({ spend: { currency: 'USD', micros: 100_000 } })
    }))
    await act(`${section}.act`, { action: 'take-results', ...owner, results })
  }
}

/** The worker ends once the request is saved, and before its answer is. The person asks again. */
async function crashAndRepeat(when: Crash, input: Record<string, unknown>) {
  crash.next = when
  await expect(worker.send('proposals.act', input)).rejects.toThrow('crashed')
  await worker.restart()
  await act('proposals.act', input)
  await settle()
}

const settle = async () => {
  await worker.tick()
  await worker.tick()
  await worker.tick()
}

const changed = (prompt: string): JsonValue => ({
  stages: [{ id: 'review', prompt, gate: { kind: 'reviewer' } }]
})

/** One draft beats the setup in use. Returns what a person has to have seen to freeze it. */
async function reachShortlist(searchId: string): Promise<string> {
  await attempts('searches', { searchId }, () => 5)
  await settle()
  const { brief } = z
    .object({ brief: z.object({ attemptId: z.string() }) })
    .parse(await worker.send('searches.read', { view: 'search', searchId }))
  await act('searches.act', {
    action: 'add-draft',
    searchId,
    attemptId: brief.attemptId,
    uploadId: await worker.upload({
      ...DRAFT_TEMPLATE,
      name: 'Names the cause',
      artifact: changed('Review the change. Name the cause.')
    })
  })
  await attempts('searches', { searchId }, () => 1)
  await settle()
  const { progress } = z
    .object({ progress: z.object({ shortlist: z.object({ digest: z.string() }) }) })
    .parse(await worker.send('searches.read', { view: 'search', searchId }))
  return progress.shortlist.digest
}

it(
  'brings the verdict back to the proposal, with one search and one comparison despite two crashes',
  async () => {
    const proposalId = await draft()
    expect((await read(proposalId)).searchPreview).toMatchObject({
      cases: 7,
      attempts: 7,
      reasons: []
    })
    await approve(proposalId)
    const queued = await read(proposalId)
    await crashAndRepeat('after-start', { ...requestFor(queued), action: 'launch' })
    const { status, search } = await read(proposalId)
    expect(status).toBe('searching')
    expect(await worker.send('searches.read', { view: 'list' })).toMatchObject({
      counts: { open: 1, ended: 0 }
    })
    const searchId = search?.searchId ?? ''

    const shortlist = await reachShortlist(searchId)
    expect((await read(proposalId)).comparison.preview).toBeNull()
    await act('searches.act', {
      action: 'freeze-shortlist',
      searchId,
      shownDigest: shortlist
    })
    await settle()

    const ready = await read(proposalId)
    expect(ready.spend).toMatchObject({ chargedMicros: 14 * 100_000, heldMicros: 0 })
    const { preview } = ready.comparison
    expect(preview).toMatchObject({
      names: ['Names the cause'],
      cases: 7,
      attempts: 14,
      limitMicros: 14 * 500_000,
      reasons: []
    })
    const compare = { ...requestFor(ready), action: 'compare' }
    expect(
      await worker.send('proposals.act', { ...compare, shownDigest: 'f'.repeat(64) })
    ).toMatchObject({ problem: 'plan_changed' })
    await crashAndRepeat('before-start', { ...compare, shownDigest: preview?.digest })
    const testing = await read(proposalId)
    expect(testing.status).toBe('testing')
    expect(await worker.send('experiments.read', { view: 'list' })).toMatchObject({
      counts: { open: 1, ended: 0 }
    })
    const experimentId = testing.work.find(({ kind }) => kind === 'experiment')?.reference ?? ''

    await attempts('experiments', { experimentId }, (arm) => (arm === 'baseline' ? 5 : 1))
    await settle()
    const { verdicts, spend, ...evaluated } = await read(proposalId)
    expect(evaluated.status).toBe('evaluated')
    expect(verdicts).toHaveLength(1)
    expect(verdicts[0].outcome).toBe('eligible')
    expect(verdicts[0].reasons.map(({ code }) => code)).toEqual(
      expect.arrayContaining(['evidence_recorded', 'holdout_required'])
    )
    expect(spend).toMatchObject({ chargedMicros: 28 * 100_000, heldMicros: 0 })
  },
  MINUTES
)

it(
  'offers no search once the cases that it was approved for are replaced',
  async () => {
    const proposalId = await draft()
    await approve(proposalId)
    await worker.admit(['omicron'])
    await worker.freeze({
      ...Object.fromEntries([...LEARN, 'nu', 'omicron'].map((family) => [family, 'development'])),
      ...Object.fromEntries([...COMPARE, 'xi'].map((family) => [family, 'validation']))
    })
    const shown = await read(proposalId)
    expect(shown.searchPreview).toBeNull()
    expect(
      await worker.send('proposals.act', { ...requestFor(shown), action: 'launch' })
    ).toMatchObject({ reasons: [{ code: 'search_unavailable' }] })
    expect(await worker.send('searches.read', { view: 'list' })).toMatchObject({
      counts: { open: 0, ended: 0 }
    })
  },
  MINUTES
)

it(
  'ends the search of a dismissed proposal that waits for its shortlist to be frozen',
  async () => {
    const proposalId = await draft()
    await approve(proposalId)
    await step(proposalId, 'launch')
    const searchId = (await read(proposalId)).search?.searchId ?? ''
    await reachShortlist(searchId)
    const { digest } = await read(proposalId)
    await step(proposalId, 'dismiss', { shownDigest: digest, reason: 'Not worth comparing.' })
    await settle()
    const { status, search, work, spend } = await read(proposalId)
    expect({ status, search, work }).toMatchObject({
      status: 'dismissed',
      search: { state: 'empty' },
      work: [{ status: 'closed' }]
    })
    expect(spend).toMatchObject({ chargedMicros: 14 * 100_000, heldMicros: 0 })
  },
  MINUTES
)

it(
  'calls the cost unknown when a search ends while someone may still work in a folder',
  async () => {
    const proposalId = await draft()
    await approve(proposalId)
    await step(proposalId, 'launch')
    const searchId = (await read(proposalId)).search?.searchId ?? ''
    await act('searches.act', { action: 'open-folders', searchId })
    const { digest } = await read(proposalId)
    await step(proposalId, 'dismiss', { shownDigest: digest, reason: 'Not worth it.' })
    await settle()
    const { work, spend } = await read(proposalId)
    expect(work).toMatchObject([{ status: 'closed' }])
    expect(spend).toMatchObject({ chargedMicros: 0, heldMicros: 20_000_000, hasUnknownCost: true })
  },
  MINUTES
)

it.each([
  ['the amount that was entered', 700_000, { chargedMicros: 7 * 700_000, hasUnknownCost: false }],
  ['an unknown cost', undefined, { heldMicros: 20_000_000, hasUnknownCost: true }]
])(
  'counts folders that were closed without a result, with %s',
  async (_case, spentMicros, charged) => {
    const proposalId = await draft()
    await approve(proposalId)
    await step(proposalId, 'launch')
    const searchId = (await read(proposalId)).search?.searchId ?? ''
    await act('searches.act', { action: 'open-folders', searchId })
    const { folders } = foldersSchema.parse(
      await worker.send('searches.read', { view: 'folders', searchId })
    )
    for (const { workspaceId } of folders) {
      await act('searches.act', { action: 'close-folder', workspaceId, spentMicros })
    }
    const { digest } = await read(proposalId)
    await step(proposalId, 'dismiss', { shownDigest: digest, reason: 'Not worth it.' })
    await settle()
    expect((await read(proposalId)).spend).toMatchObject(charged)
  },
  MINUTES
)
