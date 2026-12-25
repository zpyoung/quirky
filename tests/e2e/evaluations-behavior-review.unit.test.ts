// @vitest-environment happy-dom
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import evaluations from '../../plugins/evaluations/src/worker'
import { PLUGIN_V2_CONTRACTS } from '../../src/shared/plugins/plugin-manifest-fields'

const PROJECT = 'project:shop'
const UI = 'plugins/evaluations/src/ui'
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

function folder() {
  const profile = mkdtempSync(join(tmpdir(), 'evaluations-behavior-'))
  cleanups.push(() => rmSync(profile, { recursive: true, force: true }))
  return profile
}

/** Adds one of the built-in sets and freezes these families of it for a search. */
async function freeze(set: 'pipeline' | 'behavior', families: string[]) {
  await act({ action: 'add-seeds', set })
  const { cases } = z
    .object({
      cases: z.array(z.object({ caseKey: z.string(), revision: z.number(), family: z.string() }))
    })
    .parse(await host.invoke('datasets.read', { projectKey: PROJECT, view: 'list' }))
  for (const { caseKey, revision, family } of cases) {
    if (families.includes(family)) {
      await act({ action: 'verify', caseKey, revision })
      await act({ action: 'admitted', caseKey, revision, note: 'Read the whole case.' })
    }
  }
  await act({
    action: 'freeze',
    partitions: Object.fromEntries(families.map((family) => [family, 'development']))
  })
}

function field<T extends Element>(type: new () => T, selector: string): T {
  const found = document.querySelector(selector)
  if (!(found instanceof type)) {
    throw new Error(`No ${selector} in: ${text()}`)
  }
  return found
}

const setBox = (selector: string, checked: boolean) => {
  field(HTMLInputElement, selector).checked = checked
}
const setNote = (note: string) => {
  field(HTMLTextAreaElement, '#decision-note').value = note
}

/** They come in an order that differs in every run. */
const DECISIONS = [
  { claim: 'An error of a listener', verdict: 'correct', change: 'failure-not-caught' },
  {
    claim: 'When a listener throws',
    verdict: 'correct',
    change: 'later-listeners-may-not-run'
  },
  { claim: 'The guard is gone', verdict: 'wrong', change: 'empty-check-in-caller' }
]
const REVIEWERS = /Plain change|With behaviour records/

it('compares a plain change with behaviour records, and reports once each finding and claim is decided', async () => {
  const profile = folder()
  await start('desktop', profile)
  await freeze('behavior', ['listener-failure', 'moved-guard'])
  await openReviewers()
  await click('Add the behaviour-review sample')
  await vi.waitFor(() => expect(text()).toContain('Approving starts 6 reviews'))
  const records = region('Behaviour records')
  expect(records).toContain('Only “With behaviour records” also gets these records.')
  expect(records).toContain('Cases with a record3/3')
  expect(records).toContain('Extra costAt most 50%')
  expect(records).toContain('Behaviour records stay optional.')

  await click('Approve and start')
  await vi.waitFor(() => expect(text()).toContain('Reviews ended: 6/6'), { timeout: 20_000 })
  expect(region('Results')).toContain('Scripted. These reports')
  expect(region('Results')).toContain('appears once every finding and claim is decided')
  expect(document.querySelector('[aria-label="Side by side"]')).toBeNull()

  await click('Decide about findings')
  await vi.waitFor(() => expect(text()).toContain('Left to decide: 1'))
  expect(text()).not.toMatch(REVIEWERS)
  field(HTMLSelectElement, '#verdict').value = 'false-alarm'
  setNote('Its only caller checks now.')
  await click('Save decision')

  for (let left = 3; left > 0; left -= 1) {
    await vi.waitFor(() =>
      expect(text()).toContain(`Left to decide: ${left}. This page doesn’t say who made the claim.`)
    )
    expect(text()).not.toMatch(REVIEWERS)
    const claim = region('Claim')
    const found = DECISIONS.find((item) => claim.includes(item.claim))
    if (!found) {
      throw new Error(`No decision for: ${claim}`)
    }
    await click('Save decision')
    await vi.waitFor(() => expect(text()).toContain('Choose a decision and write a short note'))
    expect(document.activeElement).toBe(field(HTMLInputElement, '[value="correct"]'))
    setBox(`[value="${found.verdict}"]`, true)
    setNote('Read the code.')
    if (found.change === 'failure-not-caught') {
      setBox('[value="later-listeners-may-not-run"]', true)
      await click('Save decision')
      await vi.waitFor(() => expect(text()).toContain('what only happens under a condition'))
      // A refusal keeps what was chosen and written.
      expect(field(HTMLTextAreaElement, '#decision-note').value).toBe('Read the code.')
      expect(field(HTMLInputElement, '[value="correct"]').checked).toBe(true)
      setBox('[value="later-listeners-may-not-run"]', false)
    }
    setBox(`[value="${found.change}"]`, true)
    await click('Save decision')
  }
  await vi.waitFor(() => expect(text()).toContain('Every finding and claim is settled.'))
  await click('Back to the comparison')

  await vi.waitFor(() => expect(region('Side by side')).toContain('0 added, 1 avoided'))
  expect(region('Side by side')).toMatch(/\+\$0\.\d+ \(\+[\d.]+%\)/)
  expect(region('All cases')).toContain('Clean controls with a false alarm1/2 (50%)0/2 (0%)')
  const claims = region('Claims and expected changes')
  expect(claims).toContain('Correct claims, seen in the code11')
  expect(claims).toContain('Correct claims that depend on something11')
  expect(claims).toContain('Wrong claims01')
  expect(claims).toContain('Expected changes only described wrongly0/41/4')
  expect(claims).toContain('Expected changes not mentioned2/41/4')
  expect(region('What the records covered')).toContain('Expected changes that a record states4/4')
  expect(region('Criteria')).toContain('Not judged. These reviews are scripted.')
  expect(region('Each criterion')).toContain('At most 10%33.3%Missed')
  expect(text()).not.toContain('Adding With behaviour records')

  evaluations.dispose?.()
  vi.resetModules()
  await start('paired-device', profile)
  await openReviewers()
  await vi.waitFor(() => expect(text()).toContain('only in the desktop app'))
  expect(text()).toContain('Finished1')
  expect(text()).not.toMatch(/behaviour record|listener|moved-guard/i)
})

it('starts nothing when a case has no behaviour record, and names the case', async () => {
  await start('desktop', folder())
  await freeze('pipeline', ['issue-1012-stale-completion'])
  await openReviewers()
  await click('Add the behaviour-review sample')
  await vi.waitFor(() => expect(text()).toContain('Approving starts 4 reviews'))
  await click('Approve and start')
  await vi.waitFor(() =>
    expect(text()).toContain(
      'These cases have no behaviour records, so the reviewers wouldn’t be matched: #1012 stale completion'
    )
  )
  expect(text()).toContain('Waiting for approval')
})

it('sends a repeated press once, and another action although the first still waits', async () => {
  await start('desktop', folder())
  await openReviewers()
  await click('Add the behaviour-review sample')
  await vi.waitFor(() => expect(text()).toContain('Waiting for approval'))
  const sent: unknown[] = []
  const held = Promise.withResolvers<void>()
  const worker = host.invoke
  host.invoke = async (command, input) => {
    if (command === 'reviews.act') {
      const { action } = z.object({ action: z.string() }).parse(input)
      sent.push(action)
      if (action === 'approve') {
        await held.promise
      }
    }
    return worker(command, input)
  }
  await click('Approve and start')
  await click('Approve and start')
  await click('Back to reviewers')
  await click('Add the sample comparison')
  await vi.waitFor(() =>
    expect(document.querySelector('h1')?.textContent).toBe(
      'Sample: Bug fix reviewer and async-state reviewer'
    )
  )
  expect(sent).toEqual(['approve', 'add-sample'])

  held.resolve()
  await vi.waitFor(() => expect(text()).toContain('Freeze partitions in Datasets first.'))
})

it.each(readdirSync(UI).filter((name) => name.startsWith('translations')))(
  'says the same in all six languages: %s',
  (name) => {
    const catalogs = z
      .record(z.string(), z.record(z.string(), z.string()))
      .parse(JSON.parse(readFileSync(join(UI, name), 'utf8')))
    const placeholdersOf = (texts: Record<string, string>) =>
      Object.fromEntries(
        Object.entries(texts).map(([key, value]) => [key, (value.match(/\{\w+\}/g) ?? []).sort()])
      )
    expect(Object.keys(catalogs).sort()).toEqual(['en', 'es', 'fr', 'ja', 'ko', 'zh'])
    for (const texts of Object.values(catalogs)) {
      expect(placeholdersOf(texts)).toEqual(placeholdersOf(catalogs.en ?? {}))
    }
  }
)
