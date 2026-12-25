import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { smallCase } from '../contracts/dataset-fixture'
import evaluations from '../worker'
import { planFile, statement } from './recorded-experiment.fixture'

const PROJECT = 'project:shop'
const FAMILIES = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta']
const { contributes } = z
  .object({
    contributes: z.object({
      commands: z.array(z.object({ id: z.string() })),
      events: z.array(z.object({ on: z.literal('pullRequest.observed') }))
    })
  })
  .parse(JSON.parse(readFileSync(resolve(import.meta.dirname, '../../quirky-plugin.json'), 'utf8')))
const foldersSchema = z.object({
  folders: z.array(z.object({ workspaceId: z.string(), arm: z.string(), path: z.string() }))
})
const frontierSchema = z.object({
  digest: z.string(),
  origin: z.string(),
  problems: z.array(z.unknown()),
  candidate: z.object({ name: z.string(), namedBy: z.string() }).nullable(),
  rows: z.array(
    z.object({
      configuration: z.string(),
      name: z.string(),
      standing: z.string(),
      canChoose: z.boolean()
    })
  )
})
const experimentSchema = z.object({
  experiment: z.object({ state: z.string(), done: z.number(), folders: z.number() }),
  preview: z.object({ digest: z.string(), reasons: z.array(z.unknown()) }).nullable(),
  results: z
    .object({
      candidates: z.array(
        z.object({
          armId: z.string(),
          outcome: z.string(),
          reasons: z.array(z.object({ code: z.string() })),
          leftOut: z.array(z.object({ code: z.string(), count: z.number() }))
        })
      ),
      arms: z.array(z.object({ armId: z.string(), planned: z.number(), overLimit: z.number() })),
      frontierId: z.string().nullable()
    })
    .nullable()
})

let profile: string
let invoke: Awaited<ReturnType<typeof preparePlugin>>
let context: Context
const secrets = new Map<string, string>()

/** A new worker over the same database, as after a crash or an update. */
async function startWorker() {
  evaluations.dispose?.()
  invoke = await preparePlugin(
    evaluations,
    contributes.commands.map(({ id }) => id),
    contributes.events.map(({ on }) => on)
  )
}

beforeEach(async () => {
  profile = mkdtempSync(join(tmpdir(), 'evaluations-experiments-'))
  secrets.clear()
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
  context =
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: experiments on cases without a repository need only these host capabilities.
    {
      invocation: { kind: 'desktop', subject: 'owner', projectKeys: [PROJECT] },
      profile: { directory: async () => ({ path: profile, generation: 'current' }) },
      projects: {
        catalog: async () => ({
          approved: [PROJECT],
          projects: [{ id: 'shop', displayName: 'Shop', sourceRepoIds: [] }],
          folders: [],
          worktrees: []
        })
      },
      jobs: { checkpoint: async () => ({ ok: true }) },
      requests: { send: async () => ({ available: false, reason: 'not_enabled' }) },
      secrets: {
        get: async (key: string) => ({ value: secrets.get(key) ?? null }),
        set: async (key: string, value: string) => {
          secrets.set(key, value)
          return { ok: true }
        }
      }
    } as unknown as Context
  await startWorker()
})
afterEach(() => {
  evaluations.dispose?.()
  vi.useRealTimers()
  rmSync(profile, { recursive: true, force: true })
})

const send = (command: string, input: Record<string, unknown>) =>
  invoke(command, context, { projectKey: PROJECT, ...input })
const act = async (input: Record<string, unknown>) => {
  const outcome = await send('experiments.act', input)
  expect(outcome).not.toHaveProperty('problem')
  return outcome
}
const upload = async (value: unknown) => {
  const uploadId = `upload-${Math.random()}`
  await send('datasets.upload', { uploadId, index: 0, text: JSON.stringify(value) })
  return uploadId
}
const read = async (experimentId: string) =>
  experimentSchema.parse(await send('experiments.read', { view: 'experiment', experimentId }))
const foldersOf = async (experimentId: string) =>
  foldersSchema.parse(await send('experiments.read', { view: 'folders', experimentId })).folders

/** The host's job, each time a minute later. */
async function tick() {
  vi.setSystemTime(Date.now() + 60_000)
  await send('work.tick', { lease: { jobId: 'evaluations.work', token: 'token' } })
}

async function freezeCases(families: readonly string[], partition = 'development') {
  const caseKeys: string[] = []
  for (const family of families) {
    const added = await send('datasets.act', {
      action: 'import',
      uploadId: await upload(smallCase(family, 'defect'))
    })
    const { caseKey, revision } = z
      .object({ caseKey: z.string(), revision: z.number() })
      .parse(added)
    caseKeys.push(caseKey)
    await send('datasets.act', { action: 'verify', caseKey, revision })
    await send('datasets.act', { action: 'admitted', caseKey, revision, note: 'Read it.' })
  }
  const partitions = Object.fromEntries(families.map((family) => [family, partition]))
  await send('datasets.act', { action: 'freeze', partitions })
  return caseKeys
}

async function approve(change: Record<string, unknown>) {
  const { experimentId } = z
    .object({ experimentId: z.string() })
    .parse(await act({ action: 'add', uploadId: await upload(planFile(change)) }))
  const { preview } = await read(experimentId)
  expect(preview?.reasons).toEqual([])
  await act({ action: 'approve', experimentId, shownDigest: preview?.digest })
  return experimentId
}

const arm = (id: string) => ({ id, name: id, setup: `Use ${id}.` })
type Folder = Awaited<ReturnType<typeof foldersOf>>[number]

/** The right answer is 1. The baseline and the unchanged candidate give it too. */
async function work({ path, arm: used }: Folder) {
  const answer = used === 'cheaper' ? 5 : 1
  const lines = FAMILIES.map((family) => `export const ${family} = () => ${answer}\n`)
  await writeFile(join(path, 'answer.js'), lines.join(''))
}

const said = ({ workspaceId, arm: used }: Folder) => ({
  workspaceId,
  ...statement({
    ended: used === 'slow' ? 'timed-out' : 'answered',
    spend: { currency: 'USD', micros: used === 'cheaper' ? 100 : 400_000 }
  })
})

async function makeAttempts(experimentId: string) {
  for (;;) {
    await act({ action: 'open-folders', experimentId })
    const folders = await foldersOf(experimentId)
    if (folders.length === 0) {
      return
    }
    await Promise.all(folders.map(work))
    expect(
      await act({ action: 'take-results', experimentId, results: folders.map(said) })
    ).toMatchObject({ taken: folders.length, refused: [] })
  }
}

it('judges a cheaper candidate that breaks a check, one that changes nothing and one that runs out of time, across restarts', async () => {
  await freezeCases(FAMILIES)
  const experimentId = await approve({
    candidates: [arm('cheaper'), arm('same'), arm('slow')],
    constraints: ['check:right'],
    metrics: [{ id: 'hidden-tests-passed', role: 'primary', tolerance: 0.95 }],
    confidence: 0.8
  })
  await act({ action: 'open-folders', experimentId })
  // The worker ends in the middle of a pair: one attempt is taken and the others are still open.
  const [first, ...others] = await foldersOf(experimentId)
  await work(first)
  await act({ action: 'take-results', experimentId, results: [said(first)] })
  await work(others[0])
  await startWorker()
  await tick()
  expect((await foldersOf(experimentId)).map(({ workspaceId }) => workspaceId)).toEqual(
    others.map(({ workspaceId }) => workspaceId)
  )
  await makeAttempts(experimentId)
  await tick()
  await startWorker()
  await tick()
  await tick()

  const { experiment, results } = await read(experimentId)
  expect(experiment).toMatchObject({ state: 'finished', done: 32, folders: 0 })
  expect(
    results?.candidates.map(({ armId, outcome, reasons }) => [armId, outcome, reasons[0].code])
  ).toEqual([
    ['cheaper', 'rejected', 'constraint_failed'],
    ['same', 'rejected', 'no_improvement'],
    ['slow', 'inconclusive', 'primary_unproven']
  ])
  expect(results?.candidates.every(({ leftOut }) => leftOut.length === 0)).toBe(true)
  expect(results?.arms.find(({ armId }) => armId === 'slow')).toMatchObject({ overLimit: 8 })
}, 120_000)

it('puts settled verdicts into the trade-offs once, where a person names a candidate that an erased case withdraws', async () => {
  const [caseKey] = await freezeCases(FAMILIES, 'validation')
  const experimentId = await approve({
    purpose: 'shortlist',
    baseline: { ...arm('cheaper'), name: 'In use' },
    candidates: [{ ...arm('careful'), name: 'Careful prompt' }],
    constraints: ['check:right'],
    metrics: [
      { id: 'hidden-tests-passed', role: 'primary', tolerance: 0.1 },
      { id: 'cost', role: 'observed', tolerance: 0 }
    ],
    confidence: 0.8
  })
  await makeAttempts(experimentId)
  expect(await send('frontiers.read', { view: 'list' })).toEqual({ count: 0, frontiers: [] })
  await tick()
  await tick()
  const { results } = await read(experimentId)
  expect(results?.candidates).toMatchObject([{ armId: 'careful', outcome: 'eligible' }])
  const frontierId = results?.frontierId
  expect(await send('frontiers.read', { view: 'list' })).toMatchObject({
    count: 1,
    frontiers: [{ frontierId, best: 1, candidates: 1 }]
  })
  const frontier = async () =>
    frontierSchema.parse(await send('frontiers.read', { view: 'frontier', frontierId }))

  const shown = await frontier()
  // The rules were set at the approval, so they can't have been chosen to suit the results.
  expect(shown).toMatchObject({ origin: 'recorded', problems: [], candidate: null })
  expect(shown.rows.map(({ name, standing, canChoose }) => [name, standing, canChoose])).toEqual([
    ['In use', 'infeasible', false],
    ['Careful prompt', 'frontier', true]
  ])
  const [, { configuration: choice }] = shown.rows
  expect(
    await send('frontiers.read', { view: 'entry', frontierId, configuration: choice })
  ).toMatchObject({ results: [{ experimentId }] })
  const name = { action: 'name-candidate', frontierId, digest: shown.digest, choice }
  expect(await send('frontiers.act', name)).toEqual({ ok: true })

  await startWorker()
  await tick()
  await tick()
  const later = await frontier()
  expect(later.digest).toBe(shown.digest)
  expect(later.candidate).toEqual({ name: 'Careful prompt', namedBy: 'owner' })

  await send('datasets.act', { action: 'withdraw', caseKey, note: 'It was wrong.' })
  const erased = await frontier()
  expect(erased.candidate).toBeNull()
  expect(erased.rows.map(({ standing }) => standing)).toEqual(['withdrawn', 'withdrawn'])
  expect(await send('frontiers.act', { ...name, digest: erased.digest })).toHaveProperty('reasons')
}, 120_000)

it('says that a small sample decides nothing', async () => {
  await freezeCases(['alpha'])
  const experimentId = await approve({
    constraints: ['check:right'],
    minimumEvidence: { units: 20, maximumOmittedShare: 0 }
  })
  await act({ action: 'open-folders', experimentId })
  const folders = await foldersOf(experimentId)
  await Promise.all(folders.map(work))
  await act({ action: 'take-results', experimentId, results: folders.map(said) })
  await tick()
  await tick()
  const { results } = await read(experimentId)
  expect(results?.candidates[0]).toMatchObject({
    outcome: 'inconclusive',
    reasons: expect.arrayContaining([{ code: 'too_few_units' }])
  })
}, 60_000)

it('gives a paired device counts only, and lets nobody but the person at the computer act', async () => {
  await freezeCases(['alpha'])
  const experimentId = await approve({ constraints: ['check:right'] })
  await act({ action: 'open-folders', experimentId })
  const [{ workspaceId }] = await foldersOf(experimentId)
  const { invocation } = context
  if (!invocation) {
    throw new Error('invocation_missing')
  }
  context = { ...context, invocation: { ...invocation, kind: 'paired-device' } }
  expect(await send('experiments.read', { view: 'list' })).toEqual({
    counts: { open: 1, ended: 0, folders: 2 }
  })
  for (const input of [
    { view: 'experiment', experimentId },
    { view: 'folders', experimentId },
    { view: 'task', workspaceId }
  ]) {
    await expect(send('experiments.read', input)).rejects.toThrow('scope_denied')
  }
  await expect(send('experiments.act', { action: 'close-folder', workspaceId })).rejects.toThrow(
    'scope_denied'
  )
}, 60_000)
