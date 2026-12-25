// @vitest-environment happy-dom
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { SEED_CASES } from '../../plugins/evaluations/src/seeds/seed-cases'
import evaluations from '../../plugins/evaluations/src/worker'

const PROJECT = 'project:shop'
const FAMILY = 'issue-1012-stale-completion'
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

const { contributes } = z
  .object({
    contributes: z.object({
      commands: z.array(z.object({ id: z.string() })),
      events: z.array(z.object({ on: z.literal('pullRequest.observed') }))
    })
  })
  .parse(JSON.parse(readFileSync('plugins/evaluations/quirky-plugin.json', 'utf8')))

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() }))
afterEach(() => {
  evaluations.dispose?.()
  document.body.innerHTML = ''
  vi.resetModules()
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

/** The real worker, with no way to start an agent. */
async function start(kind: string, profile: string) {
  const invoke = await preparePlugin(
    evaluations,
    contributes.commands.map(({ id }) => id),
    contributes.events.map(({ on }) => on)
  )
  const context =
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: experiments on the built-in cases need only these host capabilities.
    {
      invocation: { kind, subject: 'owner', projectKeys: [PROJECT] },
      profile: { directory: async () => ({ path: profile, generation: 'current' }) },
      projects: {
        catalog: async () => ({
          approved: [PROJECT],
          projects: [{ id: 'shop', displayName: 'Shop', sourceRepoIds: [] }],
          folders: [],
          worktrees: []
        })
      },
      requests: { send: async () => ({ available: false, reason: 'not_enabled' }) },
      secrets: {
        get: async () => ({ value: null }),
        set: async () => {
          throw new Error('No secret store')
        }
      }
    } as unknown as Context
  host.invoke = (command, input) => invoke(command, context, input)
}

const text = () => document.body.textContent ?? ''
function region(name: string) {
  const found = document.querySelector(`[aria-label="${name}"]`)
  if (!found) {
    throw new Error(`No ${name} in: ${text()}`)
  }
  return found.textContent ?? ''
}

/** `speed` moves the worker's clock faster, because it leaves time between two looks at an attempt. */
async function until(check: () => void, speed = 0) {
  const end = performance.now() + 60_000
  for (;;) {
    try {
      check()
      return
    } catch (error) {
      if (performance.now() > end) {
        throw error
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
    vi.setSystemTime(Date.now() + 50 * speed)
  }
}

async function click(name: string) {
  const find = () =>
    [...document.querySelectorAll('button')].find((button) => button.textContent === name)
  await until(() => expect(find(), `${name} in: ${text().slice(0, 2000)}`).toBeDefined())
  find()?.click()
}

async function openExperiments() {
  document.body.innerHTML = readFileSync('plugins/evaluations/src/ui/evaluations.html', 'utf8')
  await import('../../plugins/evaluations/src/ui/evaluations.js')
  await until(() => expect(text()).toContain('No pipeline runs'))
  await click('Experiments')
}

function folder() {
  const profile = mkdtempSync(join(tmpdir(), 'evaluations-experiments-'))
  cleanups.push(() => rmSync(profile, { recursive: true, force: true }))
  return profile
}

/** The built-in pair of cases about late results, ready for a search. */
async function freezeStaleCompletions() {
  const act = (input: Record<string, unknown>) =>
    host.invoke('datasets.act', { projectKey: PROJECT, ...input })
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

const plan = {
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
  constraints: ['check:replacement-untouched'],
  repetitions: 1,
  minimumEvidence: { units: 20, maximumOmittedShare: 0 },
  limits: { costMicros: 5_000_000 },
  trialTimeoutMs: 600_000,
  environment: 'macOS 26',
  providers: 'Model 5',
  seed: 'seed'
}

async function choosePlan(value: unknown) {
  const label = 'New experiment…'
  const find = () => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
  await until(() => expect(find()).not.toBeNull())
  const input = find()
  if (!input) {
    throw new Error('Expected the file field')
  }
  Object.defineProperty(input, 'files', {
    value: [new File([JSON.stringify(value)], 'plan.json')]
  })
  input.dispatchEvent(new Event('change'))
}

/** The clean version of the file that the task asks for, and the one with the known defect. */
function solutions() {
  const versionOf = (label: string) => {
    const found = SEED_CASES.find(({ facts }) => facts.family === FAMILY && facts.label === label)
    const change = found?.participant.change
    const file = change?.kind === 'files' ? change.files[0] : undefined
    if (!file?.text) {
      throw new Error('Expected a case with a changed file')
    }
    return { path: file.path, text: file.text }
  }
  return { right: versionOf('clean-control'), wrong: versionOf('defect') }
}

const foldersShown = () =>
  [...document.querySelectorAll('section.stage[aria-label^="Attempt"]')].map((section) => ({
    section,
    name: section.getAttribute('aria-label') ?? '',
    path: section.querySelector('.identifier')?.textContent ?? ''
  }))

function fill(section: Element, field: string, value: string | boolean) {
  const control = section.querySelector<HTMLInputElement | HTMLSelectElement>(`[id^="${field}-"]`)
  if (!control) {
    throw new Error(`Expected ${field}`)
  }
  if (typeof value === 'string') {
    control.value = value
  } else if ('checked' in control) {
    control.checked = value
  }
  control.dispatchEvent(new Event('change'))
}

function filesIn(path: string): string[] {
  return readdirSync(path, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
}

it('goes from a plan file to a verdict with its reasons, and never shows what a case is about', async () => {
  const profile = folder()
  await start('desktop', profile)
  await freezeStaleCompletions()
  await openExperiments()
  await choosePlan({ ...plan, scope: 'stage' })
  await until(() => expect(text()).toContain('can compare whole pipelines only'))
  expect(text()).toContain('No experiments yet')

  await choosePlan(plan)
  await until(() => expect(text()).toContain('This plan can’t change after you approve it.'))
  expect(region('Not approved yet')).toContain('Attempts4')
  await click('Approve plan')
  await until(() => expect(text()).toContain('Waiting for 4 attempts'))
  await click('Open folders')
  await until(() => expect(foldersShown()).toHaveLength(4))
  expect(text()).toContain('While a folder is open, hidden tests and case checks wait')

  const secrets = /defect|control|issue-1012|stale completion|replacement-untouched/i
  expect(text()).not.toMatch(secrets)
  const { right, wrong } = solutions()
  for (const { path } of foldersShown()) {
    expect(dirname(path).startsWith(profile)).toBe(true)
    for (const file of filesIn(path)) {
      expect(file.slice(profile.length)).not.toMatch(secrets)
      expect(readFileSync(file, 'utf8')).not.toMatch(/issue-1012|Short prompt|Long prompt|hidden/)
    }
  }

  for (const { section, name, path } of foldersShown()) {
    const { path: file, text: solution } = name.includes('Short prompt') ? wrong : right
    writeFileSync(join(path, file), solution)
    fill(section, 'isDone', true)
    fill(section, 'minutes', '4')
    fill(section, 'cost', '0.25')
    fill(section, 'hasEnvironment', true)
    fill(section, 'hasProviders', true)
  }
  await click('Take results')
  await until(() => expect(text()).toContain('say whether it had a new session'))
  for (const { section } of foldersShown()) {
    fill(section, 'isNewSession', 'yes')
  }
  await click('Take results')
  await until(() => expect(region('Results')).toContain('Breaks a condition it must meet'), 10)
  const shown = region('Short prompt')
  expect(shown).toContain(
    'It broke a condition it must meet. (Check “replacement-untouched” passes)'
  )
  expect(shown).toContain('Too few independent issues')
  expect(shown).toContain('Hidden tests passed100%')
  expect(region('Results')).toContain('Costs and times are what you entered.')

  await click('Trade-offs')
  await until(() => expect(region('Trade-offs')).toContain('Short prompt'))
  expect(region('Trade-offs')).toContain('Development cases can’t choose a candidate.')
  expect(region('Conditions')).toContain('Must always holdCheck “replacement-untouched” passes')
  expect(text()).toContain('A candidate chosen from them can’t go into live use.')
  await click('Withdraw…')
  await until(() => expect(document.querySelector('textarea')).not.toBeNull())
  fill(document.body, 'withdrawal', 'It leaks tokens.')
  await click('Withdraw results')
  await until(() => expect(region('Trade-offs')).toContain('Someone withdrew this candidate.'))
  await click('All trade-offs')
  await click('Back to experiments')
  await click('Shorter prompt')
  await until(() =>
    expect(region('Short prompt')).toContain('Withdrawn: Someone withdrew this candidate.')
  )

  evaluations.dispose?.()
  vi.resetModules()
  await start('paired-device', profile)
  await openExperiments()
  await until(() => expect(text()).toContain('only in the desktop app'))
  expect(text()).toContain('Ended1')
  await click('Trade-offs')
  await until(() => expect(text()).toContain('Trade-offs1'))
  expect(text()).not.toMatch(/Shorter prompt|Short prompt|attempts\//)
}, 180_000)

it('asks before it deletes work, and labels the sample as no evidence', async () => {
  await start('desktop', folder())
  await freezeStaleCompletions()
  await openExperiments()
  await choosePlan(plan)
  await click('Approve plan')
  await click('Open folders')
  await until(() => expect(foldersShown()).toHaveLength(4))
  const [{ section, path }] = foldersShown()
  const close = () =>
    [...section.querySelectorAll('button')].find(
      ({ textContent }) => textContent === 'Close folder'
    )
  close()?.click()
  expect(section.textContent).toContain('Work that you haven’t taken will be deleted.')
  expect(readdirSync(path)).not.toEqual([])
  close()?.click()
  await until(() => expect(foldersShown()).toHaveLength(3))
  expect(() => readdirSync(path)).toThrow()

  await click('Back to the experiment')
  await click('Back to Experiments')
  await until(() => expect(text()).toContain('Open folders: 3.'))
  await click('Try the sample')
  await until(() => expect(text()).toContain('Simulated sample. Not evidence.'))
  expect(region('Cheaper model')).toContain('Breaks a condition it must meet')
  expect(region('Two agents')).toContain('Not enough evidence')
}, 180_000)
