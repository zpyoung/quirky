// @vitest-environment happy-dom
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { smallCase } from '../../plugins/evaluations/src/contracts/dataset-fixture'
import evaluations from '../../plugins/evaluations/src/worker'

const PROJECT = 'project:shop'
const OTHER_PROJECT = 'project:web'
const SEED = '#1012 stale completion'
const cleanups: (() => void)[] = []
const host = vi.hoisted(() => ({
  invoke: async (_command: string, _input: unknown): Promise<unknown> => null
}))
vi.mock('@quirky/plugin-sdk/panel', async () => ({
  ...(await import('../../src/packages/plugin-sdk/panel-translations.js')),
  invoke: (command: string, input: unknown) => host.invoke(command, input),
  onPanelShown: () => {},
  onPanelSlot: () => {},
  registerView: () => {}
}))

afterEach(() => {
  evaluations.dispose?.()
  document.body.innerHTML = ''
  vi.resetModules()
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

const { contributes } = z
  .object({
    contributes: z.object({
      commands: z.array(z.object({ id: z.string() })),
      events: z.array(z.object({ on: z.literal('pullRequest.observed') }))
    })
  })
  .parse(JSON.parse(readFileSync('plugins/evaluations/quirky-plugin.json', 'utf8')))

const noSecretStore = {
  get: async (_key: string): Promise<{ value: string | null }> => ({ value: null }),
  set: async (_key: string, _value: string): Promise<{ ok: true }> => {
    throw new Error('No secret store')
  }
}

/** The real panel over the real worker, by default on a computer that can't keep a secret. */
async function open(kind: string, profile: string, secrets = noSecretStore) {
  const invoke = await preparePlugin(
    evaluations,
    contributes.commands.map(({ id }) => id),
    contributes.events.map(({ on }) => on)
  )
  const contextOf = (caller: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: datasets and an empty run history need only these host capabilities.
    ({
      invocation: { kind: caller, subject: 'owner', projectKeys: [PROJECT, OTHER_PROJECT] },
      profile: { directory: async () => ({ path: profile, generation: 'current' }) },
      projects: {
        catalog: async () => ({
          approved: [PROJECT, OTHER_PROJECT],
          projects: [
            { id: 'shop', displayName: 'Shop' },
            { id: 'web', displayName: 'Web' }
          ],
          folders: []
        })
      },
      requests: { send: async () => ({ available: false, reason: 'not_enabled' }) },
      secrets
    }) as unknown as Context
  const callAs = (caller: string) => (command: string, input: unknown) =>
    invoke(command, contextOf(caller), input)
  host.invoke = callAs(kind)
  document.body.innerHTML = readFileSync('plugins/evaluations/src/ui/evaluations.html', 'utf8')
  await import('../../plugins/evaluations/src/ui/evaluations.js')
  await vi.waitFor(() => expect(text()).toContain('No pipeline runs'))
  await click('Datasets')
  return callAs
}

const recordedPlan = {
  format: 'quirky.recorded-experiment',
  version: 1,
  name: 'Shorter prompt',
  purpose: 'search',
  scope: 'pipeline',
  intendedChange: 'Does a shorter prompt fix as much?',
  author: { kind: 'agent', id: 'proposer' },
  taskClass: 'review',
  risk: 'high',
  baseline: { id: 'long', name: 'Long prompt', setup: 'Use the long prompt.' },
  candidates: [{ id: 'short', name: 'Short prompt', setup: 'Use the short prompt.' }],
  sharedSettings: 'The same model.',
  metrics: [{ id: 'hidden-tests-passed', role: 'primary', tolerance: 0.1 }],
  constraints: ['clean-controls-pass'],
  repetitions: 1,
  minimumEvidence: { units: 1, maximumOmittedShare: 0 },
  limits: { costMicros: 5_000_000 },
  trialTimeoutMs: 600_000,
  environment: 'macOS 26',
  providers: 'Model 5',
  seed: 'seed'
}

const text = () => document.body.textContent ?? ''
const status = () => document.getElementById('status-line')?.textContent
const buttons = () => [...document.querySelectorAll('button')]

async function click(name: string) {
  const target = await vi.waitFor(() => {
    const found = buttons().find((button) => button.textContent === name)
    if (!found) {
      throw new Error(`No ${name} button in: ${text().slice(0, 2000)}`)
    }
    return found
  })
  target.click()
}

const said = (message: string) =>
  vi.waitFor(() => expect(status()).toContain(message), { timeout: 20_000 })

it('takes the built-in cases from draft to an exploratory freeze that can’t back a release', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'evaluations-panel-'))
  cleanups.push(() => rmSync(profile, { recursive: true, force: true }))
  await open('desktop', profile)
  await click('Add the built-in cases')
  await vi.waitFor(() => expect(text()).toContain(SEED))

  for (const index of [0, 1]) {
    const link = await vi.waitFor(() => {
      const found = buttons().filter((button) => button.textContent === SEED)[index]
      if (!found) {
        throw new Error('The cases are not listed')
      }
      return found
    })
    link.click()
    await click('Admit')
    await said('Write a short note first')
    const note = document.querySelector<HTMLTextAreaElement>('#review-note')
    if (!note) {
      throw new Error('Expected the review note')
    }
    note.value = 'Read the whole case.'
    await click('Admit')
    await said('Run the checks first')
    await click('Run checks')
    await said('Done.')
    expect(text()).toContain('Participants can’t find the answers')
    await click('Admit')
    await vi.waitFor(() => expect(text()).toContain('Admitted'))
    await click('Back to datasets')
  }

  const partition = await vi.waitFor(() => {
    const found = document.querySelector<HTMLSelectElement>(
      '#partition-issue-1012-stale-completion'
    )
    if (!found) {
      throw new Error('Expected the family')
    }
    return found
  })
  partition.value = 'holdout'
  await click('Freeze partitions')
  await vi.waitFor(() => expect(text()).toContain('Exploratory only'))
  expect(text()).toContain('Answers to holdout cases are published.')
  expect(text()).toContain('1/3 families, 1/5 defects, 1/5 controls')

  evaluations.dispose?.()
  vi.resetModules()
  await open('paired-device', profile)
  await vi.waitFor(() => expect(text()).toContain('only in the desktop app'))
  expect(text()).not.toMatch(/stale completion|issue-1012|Clean control/)
})

it('asks once for checks that end just after the panel was told they are still running', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'evaluations-panel-'))
  cleanups.push(() => rmSync(profile, { recursive: true, force: true }))
  await open('desktop', profile)
  await click('Add the built-in cases')
  await click(SEED)
  const { invoke } = host
  const requests: string[] = []
  host.invoke = async (command, input) => {
    const result = await invoke(command, input)
    if (command === 'datasets.act') {
      requests.push(JSON.stringify(input))
      return { running: true }
    }
    return result
  }
  await click('Run checks')
  await said('Done.')
  expect(requests).toHaveLength(1)
  expect(text()).toContain('Participants can’t find the answers')
})

it('keeps a case document that arrives late out of the section opened since', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'evaluations-panel-'))
  cleanups.push(() => rmSync(profile, { recursive: true, force: true }))
  await open('desktop', profile)
  await click('Add the built-in cases')
  await click(SEED)
  const { invoke } = host
  const held: (() => void)[] = []
  let answered = false
  host.invoke = async (command, input) => {
    const result = await invoke(command, input)
    if (JSON.stringify(input).includes('"view":"text"')) {
      await new Promise<void>((resolve) => held.push(resolve))
      setTimeout(() => {
        answered = true
      })
    }
    return result
  }
  await click('Hidden tests')
  await vi.waitFor(() => expect(held).toHaveLength(1))
  await click('Overview')
  await vi.waitFor(() => expect(text()).toContain('No pipeline runs'))
  held[0]()
  await vi.waitFor(() => expect(answered).toBe(true))
  expect(text()).toContain('No pipeline runs')
  expect(text()).not.toContain(SEED)
})

it('deletes only what a lost key sealed, and never because the secret store can’t be read', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'evaluations-panel-'))
  cleanups.push(() => rmSync(profile, { recursive: true, force: true }))
  const keys = new Map<string, string>()
  let isLocked = false
  const callAs = await open('desktop', profile, {
    get: async (key) => {
      if (isLocked) {
        throw new Error('The key store is locked')
      }
      return { value: keys.get(key) ?? null }
    },
    set: async (key, value) => {
      keys.set(key, value)
      return { ok: true }
    }
  })
  const owner = callAs('desktop')
  const act = (input: object, projectKey = PROJECT) =>
    owner('datasets.act', { projectKey, ...input })
  const list = async (projectKey = PROJECT) =>
    z
      .looseObject({
        problem: z.string().optional(),
        keyIsLost: z.boolean().optional(),
        cases: z.array(z.object({ caseKey: z.string(), title: z.string() })).default([])
      })
      .parse(await owner('datasets.read', { projectKey, view: 'list' }))
  const importPrivate = async (answer: number) => {
    const value = JSON.stringify(smallCase('total', 'clean-control', answer))
    await owner('datasets.upload', { projectKey: PROJECT, uploadId: 'case', index: 0, text: value })
    return act({ action: 'import', uploadId: 'case' })
  }
  const caseKeyOf = (value: unknown) => z.object({ caseKey: z.string() }).parse(value).caseKey
  const admit = async (caseKey: string) => {
    await act({ action: 'verify', caseKey, revision: 1 })
    expect(await act({ action: 'admitted', caseKey, revision: 1, note: 'Read it.' })).toEqual({
      ok: true
    })
  }
  const review = (input: object) => owner('reviews.act', { projectKey: PROJECT, ...input })
  const compare = async () => {
    const added = z.object({ reviewId: z.string() }).parse(await review({ action: 'add-sample' }))
    const read = async () =>
      z
        .object({ experiment: z.object({ planDigest: z.string(), state: z.string() }) })
        .parse(await owner('reviews.read', { projectKey: PROJECT, view: 'experiment', ...added }))
        .experiment
    await review({ action: 'approve', ...added, planDigest: (await read()).planDigest })
    await vi.waitFor(
      async () => {
        await review({ action: 'continue', ...added })
        expect((await read()).state).toBe('finished')
      },
      { timeout: 20_000 }
    )
    return added.reviewId
  }
  const experiments = (action: string, input: object = {}) =>
    owner('experiments.act', { projectKey: PROJECT, action, ...input })
  const experimentIn = (value: unknown) =>
    z.object({ experimentId: z.string() }).parse(value).experimentId
  const experimentNow = (experimentId: string) =>
    owner('experiments.read', { projectKey: PROJECT, view: 'experiment', experimentId })
  const foldersOf = async (experimentId: string) =>
    z
      .object({ folders: z.array(z.object({ workspaceId: z.string() })) })
      .parse(
        await owner('experiments.read', { projectKey: PROJECT, view: 'folders', experimentId })
      )
      .folders.map(({ workspaceId }) => workspaceId)
  /** Has one attempt's result and folders for the others. */
  const startExperiment = async () => {
    await owner('datasets.upload', {
      projectKey: PROJECT,
      uploadId: 'plan',
      index: 0,
      text: JSON.stringify(recordedPlan)
    })
    const experimentId = experimentIn(await experiments('add', { uploadId: 'plan' }))
    const { preview } = z
      .object({ preview: z.object({ digest: z.string() }) })
      .parse(await experimentNow(experimentId))
    await experiments('approve', { experimentId, shownDigest: preview.digest })
    await experiments('open-folders', { experimentId })
    const [workspaceId] = await foldersOf(experimentId)
    const statement = {
      ended: 'answered',
      durationMs: null,
      spend: null,
      isNewSession: true,
      environment: null,
      providers: null,
      repair: null
    }
    expect(
      await experiments('take-results', { experimentId, results: [{ workspaceId, ...statement }] })
    ).toMatchObject({ taken: 1 })
    return experimentId
  }
  const withDb = <T>(work: (db: DatabaseSync) => T): T => {
    const db = new DatabaseSync(join(profile, 'evaluations.db'))
    try {
      return work(db)
    } finally {
      db.close()
    }
  }
  const tables = () =>
    withDb((db) =>
      Object.fromEntries(
        z
          .array(z.object({ name: z.string() }))
          .parse(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all())
          .map(({ name }) => [name, db.prepare(`SELECT * FROM ${name}`).all()])
      )
    )
  const files = () =>
    readdirSync(profile)
      .filter((file) => file.startsWith('evaluations.db'))
      .map((file) => readFileSync(join(profile, file), 'latin1'))
      .join('')
  const historyIn = (stored: ReturnType<typeof tables>) =>
    Object.fromEntries(
      Object.entries(stored).filter(
        ([name]) => !/^(dataset|evaluation|reviewer|sqlite)_/.test(name)
      )
    )

  await act({ action: 'add-seeds' })
  await act({ action: 'add-seeds' }, OTHER_PROJECT)
  const seeds = (await list()).cases
  for (const { caseKey } of seeds.filter(({ title }) => title === SEED)) {
    await admit(caseKey)
  }
  const publicOnly = { 'issue-1012-stale-completion': 'development' }
  await act({ action: 'freeze', partitions: publicOnly })
  const publicReview = await compare()
  const publicExperiment = await startExperiment()
  for (const workspaceId of await foldersOf(publicExperiment)) {
    await experiments('close-folder', { workspaceId })
  }
  const privateKey = caseKeyOf(await importPrivate(1))
  await admit(privateKey)
  await act({ action: 'freeze', partitions: { ...publicOnly, total: 'development' } })
  const sealedReview = await compare()
  const draftKey = caseKeyOf(await importPrivate(2))
  const sealedExperiment = await startExperiment()
  expect(await foldersOf(sealedExperiment)).toHaveLength(3)
  withDb((db) => {
    db.exec(`INSERT INTO observed_events VALUES ('${PROJECT}', 'event-1', 'run-1', 1, 'completed', '');
      INSERT INTO outcome_issues VALUES ('${PROJECT}', 'issue-1', 'quirky', 'SHOP-1', NULL, 1)`)
    // As if the app had closed during its last review.
    db.prepare(
      `UPDATE dataset_workspaces SET removed_at = NULL WHERE workspace_id IN
         (SELECT workspace_id FROM reviewer_reviews WHERE review_id = ? AND position = 0)`
    ).run(sealedReview)
  })
  expect(files()).toContain('"kind":"sealed"')
  const before = tables()
  const remove = { action: 'delete-unreadable' }

  // The key is there, then it can't be read, then it is gone.
  expect(await act(remove)).toMatchObject({ problem: 'key_not_lost' })
  isLocked = true
  expect(await list()).toMatchObject({ problem: 'vault_unavailable' })
  await click('Datasets')
  await said('can’t keep or read the key')
  expect(text()).not.toContain('Delete unreadable cases')
  expect(await act(remove)).toMatchObject({ problem: 'key_not_lost' })
  isLocked = false
  keys.clear()
  expect(await list()).toMatchObject({ problem: 'vault_key_lost' })
  expect(await list(OTHER_PROJECT)).toMatchObject({ keyIsLost: true, total: 6 })
  expect(await owner('experiments.read', { projectKey: PROJECT, view: 'list' })).toMatchObject({
    problem: 'vault_key_lost'
  })
  expect(await importPrivate(3)).toMatchObject({ problem: 'vault_key_lost' })
  for (const caller of ['paired-device', 'local-cli', 'plugin']) {
    await expect(
      callAs(caller)('datasets.act', { projectKey: PROJECT, ...remove })
    ).rejects.toThrow('scope_denied')
  }
  expect(tables()).toEqual(before)

  await click('Datasets')
  await click('Delete unreadable cases…')
  await click('Cancel')
  await click('Delete unreadable cases…')
  await click('Delete unreadable cases')
  await said('Done.')
  expect(text()).toContain(SEED)
  expect(text()).not.toContain('Private cases can’t be read')

  const after = tables()
  expect(historyIn(after)).toEqual(historyIn(before))
  for (const gone of [
    privateKey,
    draftKey,
    sealedReview,
    sealedExperiment,
    '\\"kind\\":\\"sealed\\"'
  ]) {
    expect(JSON.stringify(before)).toContain(gone)
    expect(JSON.stringify(after)).not.toContain(gone)
  }
  expect(files()).not.toContain('"kind":"sealed"')
  expect(after.dataset_workspaces.filter((row) => row.removed_at === null)).toEqual([])
  expect(readdirSync(join(profile, 'attempts'))).toEqual([])
  expect((await list()).cases).toEqual(seeds)
  expect(await list(OTHER_PROJECT)).toMatchObject({ keyIsLost: false, total: 6 })
  expect(
    await owner('reviews.read', { projectKey: PROJECT, view: 'experiment', reviewId: publicReview })
  ).toMatchObject({ experiment: { state: 'finished', done: 8 } })
  expect(await owner('experiments.read', { projectKey: PROJECT, view: 'list' })).toMatchObject({
    folders: 0,
    experiments: [{ experimentId: publicExperiment, state: 'attempts', done: 1 }]
  })

  const added = caseKeyOf(await importPrivate(3))
  expect((await list()).cases.map(({ caseKey }) => caseKey)).toContain(added)
  expect(await act(remove)).toMatchObject({ problem: 'key_not_lost' })

  // A withdrawal that can't be read any more could be about what this one would still add.
  withDb((db) =>
    db.exec(`INSERT INTO evaluation_states VALUES
      ('${PROJECT}', 'frontier-event', 'event-1', NULL, 1, 1, '{"kind":"sealed"}', 1, 1)`)
  )
  keys.clear()
  await act(remove)
  expect(await experimentNow(publicExperiment)).toMatchObject({ problem: 'experiment_not_found' })
}, 60_000)
