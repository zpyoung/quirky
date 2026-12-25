import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { z } from 'zod'
import { openRegisteredWorker, type RegisteredWorker } from '../contracts/registered-worker.fixture'
import type { JsonValue } from '../evidence/canonical-digest'
import { statement } from '../experiments/recorded-experiment.fixture'
import { draftFile, searchFile, setup } from './manual-search.fixture'
import type { SearchFile } from './search-file'

const FAMILIES = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta']
const HELD_BACK = ['iota', 'kappa']
const MINUTES = 240_000

const reasons = z.array(z.object({ code: z.string(), subject: z.string().nullable() }))
const searchSchema = z.object({
  search: z.object({
    state: z.string(),
    folders: z.number(),
    check: z.object({ attemptId: z.string(), done: z.number(), attempts: z.number() }).nullable()
  }),
  preview: z.object({ digest: z.string(), attempts: z.number(), reasons }).nullable(),
  refusals: reasons,
  brief: z.object({ attemptId: z.string() }).nullable(),
  progress: z
    .object({
      stopReason: z.object({ code: z.string() }).nullable(),
      best: z.object({ name: z.string() }).nullable(),
      spentMicros: z.number().nullable(),
      drafts: z.array(
        z.object({
          attemptId: z.string(),
          name: z.string().nullable(),
          state: z.string(),
          standing: z.string().nullable(),
          reasons
        })
      ),
      shortlist: z
        .object({
          digest: z.string(),
          names: z.array(z.string()),
          frozenAt: z.number().nullable()
        })
        .nullable()
    })
    .nullable()
})
const foldersSchema = z.object({
  folders: z.array(z.object({ workspaceId: z.string(), path: z.string() }))
})
const datasetSchema = z.object({
  /** How often candidates were registered, which nothing can take back. */
  experiments: z.number(),
  cases: z.array(z.object({ caseKey: z.string(), title: z.string() }).loose())
})

let worker: RegisteredWorker
beforeEach(async () => (worker = await openRegisteredWorker()))
afterEach(() => worker.close())

const act = async (input: Record<string, unknown>) => {
  const outcome = z.looseObject({}).parse(await worker.send('searches.act', input))
  const fine = { problem: undefined, reasons: undefined }
  expect({ ...fine, ...outcome }).toMatchObject(fine)
  return outcome
}
const read = async (searchId: string) =>
  searchSchema.parse(await worker.send('searches.read', { view: 'search', searchId }))
const dataset = async () =>
  datasetSchema.parse(await worker.send('datasets.read', { view: 'list' }))
const textOf = async (view: 'brief' | 'shortlist', searchId: string) =>
  z.object({ text: z.string() }).parse(await worker.send('searches.read', { view, searchId })).text

async function freezeCases(families: readonly string[] = FAMILIES) {
  await worker.admit(families)
  await worker.freeze(Object.fromEntries(families.map((family) => [family, 'development'])))
}

async function create(change: Partial<SearchFile> = {}): Promise<string> {
  const uploadId = await worker.upload(searchFile(change))
  return z.object({ searchId: z.string() }).parse(await act({ action: 'create', uploadId }))
    .searchId
}

/** Every attempt that the search waits for gives `answer` and costs `micros`. */
async function attempt(searchId: string, { answer = 1, micros = 400_000 } = {}) {
  const lines = [...FAMILIES, ...HELD_BACK].map(
    (family) => `export const ${family} = () => ${answer}\n`
  )
  for (;;) {
    await act({ action: 'open-folders', searchId })
    const { folders } = foldersSchema.parse(
      await worker.send('searches.read', { view: 'folders', searchId })
    )
    if (folders.length === 0) {
      return
    }
    await Promise.all(folders.map(({ path }) => writeFile(join(path, 'answer.js'), lines.join(''))))
    const results = folders.map(({ workspaceId }) => ({
      workspaceId,
      ...statement({ spend: { currency: 'USD', micros } })
    }))
    expect(await act({ action: 'take-results', searchId, results })).toMatchObject({ refused: [] })
  }
}

async function start(change: Partial<SearchFile> = {}): Promise<string> {
  const searchId = await create(change)
  const { preview } = await read(searchId)
  expect(preview?.reasons).toEqual([])
  await act({ action: 'start', searchId, shownDigest: preview?.digest })
  await attempt(searchId)
  await worker.tick()
  expect((await read(searchId)).search.state).toBe('draft')
  return searchId
}

async function bring(searchId: string, name: string, artifact: JsonValue) {
  const { brief } = await read(searchId)
  const uploadId = await worker.upload(draftFile(name, artifact))
  await act({ action: 'add-draft', searchId, attemptId: brief?.attemptId, uploadId })
}

/** A check's end and what follows from it can take more than one of the host's jobs. */
async function settle() {
  await worker.tick()
  await worker.tick()
}

it(
  'keeps a cheaper draft, and neither one that fails the tests nor one that changes the scoring',
  async () => {
    await freezeCases()
    const searchId = await start({ limits: { ...searchFile().limits, drafts: 3 } })

    await bring(searchId, 'Edits the scoring', setup('Read every file.', 0))
    const refused = await read(searchId)
    expect(refused.progress?.drafts.at(-1)).toMatchObject({
      name: 'Edits the scoring',
      state: 'discarded',
      reasons: [{ code: 'protected_path_changed', subject: '/scoring/passAt' }]
    })
    // Nobody has to try a draft that breaks a rule.
    expect(refused.search.state).toBe('draft')

    await bring(searchId, 'Only the diff', setup('Read the diff.'))
    await attempt(searchId, { micros: 50_000 })
    await settle()
    await bring(searchId, 'Nothing', setup('Say yes.'))
    await attempt(searchId, { answer: 5, micros: 100 })
    await settle()

    const { search, progress } = await read(searchId)
    expect(search).toMatchObject({ state: 'stopped', folders: 0 })
    expect(progress?.stopReason).toMatchObject({ code: 'attempts_used' })
    expect(progress?.drafts.map(({ name, standing }) => [name, standing])).toEqual([
      ['Nothing', 'rejected'],
      ['Only the diff', 'best'],
      ['Edits the scoring', null]
    ])
    expect(progress?.drafts[0].reasons).toContainEqual({
      code: 'limit_failed',
      subject: 'hidden-tests-passed'
    })
    expect(progress?.best).toEqual({ name: 'Only the diff' })
    expect(progress?.shortlist).toMatchObject({ names: ['Only the diff'], frozenAt: null })

    const frozen = {
      action: 'freeze-shortlist',
      searchId,
      shownDigest: progress?.shortlist?.digest
    }
    expect(await worker.send('searches.act', { ...frozen, shownDigest: 'other' })).toMatchObject({
      problem: 'shortlist_changed'
    })
    await act(frozen)
    const shortlist = await textOf('shortlist', searchId)
    expect(JSON.parse(shortlist)).toMatchObject({
      candidates: [{ name: 'Only the diff', artifact: setup('Read the diff.') }]
    })
    const uploadId = await worker.upload(draftFile('Late', setup('Read one file.')))
    const { attemptId } = progress?.drafts[0] ?? {}
    expect(
      await worker.send('searches.act', { action: 'add-draft', searchId, attemptId, uploadId })
    ).toMatchObject({ problem: 'brief_replaced' })
    await settle()
    await act(frozen)
    expect(await textOf('shortlist', searchId)).toBe(shortlist)
    expect((await read(searchId)).search.state).toBe('frozen')
  },
  MINUTES
)

it(
  'registers and scores a draft once when the worker ends after it arrived, and ends empty when every draft loses',
  async () => {
    await freezeCases()
    const { limits } = searchFile()
    const searchId = await start({
      // Enough to try two drafts, and nothing for a third.
      limits: { ...limits, costMicros: 8_000_010 }
    })
    await bring(searchId, 'Dearer', setup('Read everything twice.'))
    await worker.restart()
    await settle()
    const { check } = (await read(searchId)).search
    expect(check).toMatchObject({ done: 0, attempts: 8 })
    await attempt(searchId, { micros: 450_000 })
    await worker.restart()
    await settle()
    await worker.restart()
    await settle()
    const scored = await read(searchId)
    expect(scored.progress?.drafts).toMatchObject([
      { state: 'drafting' },
      { name: 'Dearer', state: 'scored', standing: 'alternative' }
    ])
    expect(scored.progress?.spentMicros).toBe(8 * 450_000)
    // The baseline and one draft, however often the worker started again.
    expect((await dataset()).experiments).toBe(2)

    await bring(searchId, 'Dearer again', setup('Read everything twice.'))
    expect((await read(searchId)).progress?.drafts).toContainEqual(
      expect.objectContaining({
        name: 'Dearer again',
        reasons: [{ code: 'duplicate_candidate', subject: 'Dearer' }]
      })
    )
    await bring(searchId, 'Dearest', setup('Read everything three times.'))
    await attempt(searchId, { micros: 499_000 })
    await settle()
    const { search, progress } = await read(searchId)
    expect(progress?.stopReason).toMatchObject({ code: 'budget_exhausted' })
    expect(search.state).toBe('empty')
  },
  MINUTES
)

it(
  'shows whoever drafts nothing about held-out cases',
  async () => {
    await worker.admit([...FAMILIES, ...HELD_BACK])
    await worker.freeze({
      ...Object.fromEntries(FAMILIES.map((family) => [family, 'development'])),
      iota: 'validation',
      kappa: 'holdout'
    })
    const searchId = await start()
    await bring(searchId, 'Wrong', setup('Say yes.'))
    await attempt(searchId, { answer: 5, micros: 100 })
    await settle()
    const text = await textOf('brief', searchId)
    const brief = JSON.parse(text)
    expect(brief.feedback).toMatchObject({ passed: 8, failed: 0, unavailable: 0 })
    expect(brief.tasks).toHaveLength(8)
    const { cases } = await dataset()
    const secret = [
      ...HELD_BACK,
      ...cases.flatMap(({ caseKey, title }) => [caseKey, title]),
      'wrong-answer',
      'defect',
      'validation',
      'holdout'
    ]
    expect(secret.filter((word) => text.includes(word))).toEqual([])
  },
  MINUTES
)

it(
  'stops when new cases replace the ones it started with',
  async () => {
    await freezeCases()
    const searchId = await start()
    await bring(searchId, 'Only the diff', setup('Read the diff.'))
    await worker.admit(['iota'])
    await worker.freeze(
      Object.fromEntries([...FAMILIES, 'iota'].map((family) => [family, 'development']))
    )
    await settle()
    const { search, progress } = await read(searchId)
    expect(progress?.stopReason).toMatchObject({ code: 'cases_changed' })
    expect(search).toMatchObject({ state: 'empty', check: null })
    expect(await worker.send('searches.act', { action: 'open-folders', searchId })).toMatchObject({
      problem: 'check_ended'
    })
  },
  MINUTES
)

it(
  'ends a search that has no score yet when one of its cases is withdrawn, and still closes its folders',
  async () => {
    await freezeCases()
    const searchId = await create()
    const { preview } = await read(searchId)
    await act({ action: 'start', searchId, shownDigest: preview?.digest })
    await act({ action: 'open-folders', searchId })
    const [{ caseKey }] = (await dataset()).cases
    await worker.send('datasets.act', { action: 'withdraw', caseKey, note: 'It was wrong.' })
    expect((await read(searchId)).search.state).toBe('attempts')
    await worker.tick()
    const { search, refusals } = await read(searchId)
    expect(search.state).toBe('refused')
    expect(refusals).toMatchObject([{ code: 'cases_changed' }])
    const { folders } = foldersSchema.parse(
      await worker.send('searches.read', { view: 'folders', searchId })
    )
    expect(folders.length).toBeGreaterThan(0)
    for (const { workspaceId } of folders) {
      await act({ action: 'close-folder', workspaceId })
    }
    expect((await read(searchId)).search.folders).toBe(0)
  },
  MINUTES
)

it(
  'refuses a goal that no draft could reach before anyone works on it',
  async () => {
    await freezeCases(['alpha', 'beta'])
    const searchId = await create()
    const { preview } = await read(searchId)
    expect(preview?.reasons.map(({ code }) => code)).toContain('baseline_inconclusive')
    expect(
      await worker.send('searches.act', {
        action: 'start',
        searchId,
        shownDigest: preview?.digest
      })
    ).toMatchObject({ problem: 'search_refused' })
    // Looking registered nothing.
    expect((await dataset()).experiments).toBe(0)
  },
  MINUTES
)

it(
  'gives a paired device counts only',
  async () => {
    await freezeCases(['alpha'])
    const searchId = await create()
    const ask = (command: string, input: Record<string, unknown>) =>
      worker.send(command, input, 'paired-device')
    expect(await ask('searches.read', { view: 'list' })).toEqual({ counts: { open: 1, ended: 0 } })
    for (const view of ['search', 'brief', 'folders', 'shortlist']) {
      await expect(ask('searches.read', { view, searchId })).rejects.toThrow('scope_denied')
    }
    await expect(ask('searches.act', { action: 'stop', searchId })).rejects.toThrow('scope_denied')
  },
  MINUTES
)
