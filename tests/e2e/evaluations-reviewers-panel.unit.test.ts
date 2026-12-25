// @vitest-environment happy-dom
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import evaluations from '../../plugins/evaluations/src/worker'
import { PLUGIN_V2_CONTRACTS } from '../../src/shared/plugins/plugin-manifest-fields'

const PROJECT = 'project:shop'
const FAMILY = 'issue-1012-stale-completion'
const cleanups: (() => void)[] = []
const host = vi.hoisted(() => ({
  invoke: async (_command: string, _input: unknown): Promise<unknown> => null,
  key: async (): Promise<string | null> => null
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

/** The real worker with the contracts this host really offers, and no way to start an agent. */
async function start(kind: string, profile: string) {
  const invoke = await preparePlugin(
    evaluations,
    contributes.commands.map(({ id }) => id),
    contributes.events.map(({ on }) => on)
  )
  const context =
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: comparisons and an empty run history need only these host capabilities.
    {
      invocation: { kind, subject: 'owner', projectKeys: [PROJECT] },
      contracts: Object.fromEntries(PLUGIN_V2_CONTRACTS),
      profile: { directory: async () => ({ path: profile, generation: 'current' }) },
      projects: {
        catalog: async () => ({
          approved: [PROJECT],
          projects: [{ id: 'shop', displayName: 'Shop' }],
          folders: []
        })
      },
      requests: { send: async () => ({ available: false, reason: 'not_enabled' }) },
      secrets: {
        get: async () => ({ value: await host.key() }),
        set: async () => {
          throw new Error('No secret store')
        }
      }
    } as unknown as Context
  host.invoke = (command, input) => invoke(command, context, input)
}

async function openReviewers() {
  document.body.innerHTML = readFileSync('plugins/evaluations/src/ui/evaluations.html', 'utf8')
  await import('../../plugins/evaluations/src/ui/evaluations.js')
  await vi.waitFor(() => expect(text()).toContain('No pipeline runs'))
  await click('Reviewers')
}

const text = () => document.body.textContent ?? ''
const region = (name: string) =>
  document.querySelector(`[aria-label="${name}"]`)?.textContent ?? `No ${name} in: ${text()}`
const act = (input: Record<string, unknown>) =>
  host.invoke('datasets.act', { projectKey: PROJECT, ...input })

async function click(name: string) {
  const target = await vi.waitFor(() => {
    const found = [...document.querySelectorAll('button')].find(
      (button) => button.textContent === name
    )
    if (!found) {
      throw new Error(`No ${name} button in: ${text().slice(0, 2000)}`)
    }
    return found
  })
  target.click()
}

/** The built-in pair of cases about late results, ready for a search. */
async function freezeStaleCompletions() {
  await act({ action: 'add-seeds' })
  const { cases } = z
    .object({
      cases: z.array(z.object({ caseKey: z.string(), revision: z.number(), family: z.string() }))
    })
    .parse(await host.invoke('datasets.read', { projectKey: PROJECT, view: 'list' }))
  for (const { caseKey, revision, family } of cases) {
    if (family === FAMILY) {
      await act({ action: 'verify', caseKey, revision })
      await act({ action: 'admitted', caseKey, revision, note: 'Read the whole case.' })
    }
  }
  await act({ action: 'freeze', partitions: { [FAMILY]: 'development' } })
}

function folder() {
  const profile = mkdtempSync(join(tmpdir(), 'evaluations-reviewers-'))
  cleanups.push(() => rmSync(profile, { recursive: true, force: true }))
  return profile
}

it('runs the sample once it is approved, and settles it after a decision that hides the reviewer', async () => {
  const profile = folder()
  await start('desktop', profile)
  await freezeStaleCompletions()
  await openReviewers()
  await click('Add the sample comparison')
  await vi.waitFor(() => expect(text()).toContain('Approving starts 8 reviews'))
  expect(region('Plan')).toContain('No model produced these reports')
  await click('Approve and start')

  await vi.waitFor(() => expect(text()).toContain('Reviews ended: 8/8'), { timeout: 20_000 })
  expect(region('Results')).toContain('Exploratory only')
  expect(region('All cases')).toContain('Known defects found0/2 (0%)2/2 (100%)')
  // These would tell whose finding is about to be decided.
  for (const measure of ['Clean controls with a false alarm', 'Findings not decided']) {
    expect(region('All cases')).toContain(`${measure}Hidden until decidedHidden until decided`)
  }
  expect(region('All cases')).toContain('3/4 · Out of time: 1')

  await click('Decide about findings')
  await vi.waitFor(() => expect(text()).toContain('Left to decide: 1'))
  expect(text()).not.toMatch(/async|Bug fix reviewer/i)
  await click('Save decision')
  await vi.waitFor(() => expect(text()).toContain('Choose a decision and write a short note'))
  const [choice, note] = [
    document.querySelector<HTMLSelectElement>('#verdict'),
    document.querySelector<HTMLTextAreaElement>('#decision-note')
  ]
  if (!choice || !note) {
    throw new Error('Expected the decision fields')
  }
  choice.value = 'false-alarm'
  note.value = 'Nothing runs between two synchronous calls.'
  await click('Save decision')
  await vi.waitFor(() => expect(text()).toContain('Every finding is settled.'))
  await click('Back to the comparison')
  await vi.waitFor(() =>
    expect(region('All cases')).toContain('Clean controls with a false alarm0/1 (0%)1/2 (50%)')
  )

  evaluations.dispose?.()
  vi.resetModules()
  await start('paired-device', profile)
  await openReviewers()
  await vi.waitFor(() => expect(text()).toContain('only in the desktop app'))
  expect(text()).toContain('Finished1')
  expect(text()).not.toMatch(/stale completion|issue-1012|Async-state/)
})

it('starts no review while a stop waits, so nothing outlives the comparison', async () => {
  await start('desktop', folder())
  await freezeStaleCompletions()
  const ask = (command: string, input: Record<string, unknown>) =>
    host.invoke(command, { projectKey: PROJECT, ...input })
  const { reviewId } = z
    .object({ reviewId: z.string() })
    .parse(await ask('reviews.act', { action: 'add-sample' }))
  const read = async () =>
    z
      .object({
        experiment: z.object({ planDigest: z.string(), state: z.string(), done: z.number() })
      })
      .parse(await ask('reviews.read', { view: 'experiment', reviewId })).experiment
  const { planDigest } = await read()
  await ask('reviews.act', { action: 'approve', reviewId, planDigest })

  const held = Promise.withResolvers<null>()
  const waiting = Promise.withResolvers<void>()
  host.key = () => {
    host.key = async () => null
    waiting.resolve()
    return held.promise
  }
  const stop = ask('reviews.act', { action: 'stop', reviewId })
  await waiting.promise
  // The panel asks again while the stop is still at work.
  await ask('reviews.act', { action: 'continue', reviewId })
  held.resolve(null)
  expect(await stop).toEqual({ ok: true })
  expect(await read()).toMatchObject({ state: 'stopped', done: 0 })
})

/** The sample reviewer asked twice, and then a different one, on the same inputs. */
async function threeReviewers() {
  const { sampleComparison } = await import('../../plugins/evaluations/src/seeds/sample-comparison')
  const { arms, runner } = sampleComparison
  const [first, added] = arms
  if (!first || !added || runner.kind !== 'recorded') {
    throw new Error('Expected two recorded reviewers')
  }
  return {
    ...sampleComparison,
    arms: [first, { ...first, id: 'again', name: 'Second look', prompt: 'Look again.' }, added],
    runner: {
      ...runner,
      recordings: runner.recordings.flatMap((item) =>
        item.arm === first.id ? [item, { ...item, arm: 'again' }] : [item]
      )
    }
  }
}

async function addComparison(plan: unknown) {
  await vi.waitFor(() => expect(text()).toContain('No comparisons yet'))
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Add a comparison…"]')
  if (!input) {
    throw new Error('Expected the file field')
  }
  Object.defineProperty(input, 'files', {
    value: [new File([JSON.stringify(plan)], 'comparison.json')]
  })
  input.dispatchEvent(new Event('change'))
}

it('shows what a third reviewer added on matched inputs, and calls so few cases inconclusive', async () => {
  await start('desktop', folder())
  await freezeStaleCompletions()
  await openReviewers()
  await addComparison(await threeReviewers())
  await vi.waitFor(() => expect(text()).toContain('Approving starts 12 reviews'))
  await click('Approve and start')
  await vi.waitFor(() => expect(text()).toContain('Reviews ended: 12/12'), { timeout: 20_000 })
  const panels = '2 or 3 reviewers'
  expect(region(panels)).toContain('Some findings aren’t decided.')
  expect(region(panels)).toContain('Extra cost per extra defect$1.19 so far, not final')

  await click('Decide about findings')
  await vi.waitFor(() => expect(text()).toContain('Left to decide: 1'))
  const [choice, note] = [
    document.querySelector<HTMLSelectElement>('#verdict'),
    document.querySelector<HTMLTextAreaElement>('#decision-note')
  ]
  if (!choice || !note) {
    throw new Error('Expected the decision fields')
  }
  choice.value = 'false-alarm'
  note.value = 'Nothing runs between two synchronous calls.'
  await click('Save decision')
  await vi.waitFor(() => expect(text()).toContain('Every finding is settled.'))
  await click('Back to the comparison')
  await vi.waitFor(() => expect(region(panels)).toContain('Inconclusive.'))
  const shown = region(panels)
  expect(shown).toContain(
    'Too few cases that everyone completed: families 1, faulty cases 1, clean controls 1. Not everyone completed every round.'
  )
  expect(shown).not.toContain('Some findings aren’t decided.')
  expect(shown).toContain('Known defects found0/2 (0%)2/2 (100%)')
  expect(shown).toContain('Clean controls with a false alarm0/1 (0%)1/1 (100%)')
  expect(shown).toContain('Defects only the added reviewer found1 of 1 (95% interval: 21%–100%)')
  // All four of its reviews were paid for: $0.29, $0.335, $0.26 and $0.305.
  expect(shown).toContain('Extra cost$1.19 (Reported)Extra cost per extra defect$1.19')
  expect(shown).not.toContain('not final')
})

it('refuses to start agents, and says which settings this version of Quirky can’t hold', async () => {
  await start('desktop', folder())
  const { sampleComparison } = await import('../../plugins/evaluations/src/seeds/sample-comparison')
  const plan = {
    ...sampleComparison,
    arms: sampleComparison.arms.map((arm) => ({
      ...arm,
      agent: 'claude',
      model: 'a-model',
      effort: 'high'
    })),
    budget: { ...sampleComparison.budget, maxSpend: { currency: 'USD', micros: '5000000' } },
    runner: { kind: 'sessions' }
  }
  await openReviewers()
  await addComparison(plan)
  await vi.waitFor(() => expect(text()).toContain('No reviewer was started'))
  expect(region('Progress')).toContain('The tools a reviewer may use can’t be limited.')
  expect(region('Progress')).toContain('writing to your repositories or delivery systems')
  expect(region('Progress')).toContain('What a review costs can’t be measured or capped.')
  expect(text()).not.toContain('Approve and start')
})
