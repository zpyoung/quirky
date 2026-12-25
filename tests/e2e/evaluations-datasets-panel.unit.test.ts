// @vitest-environment happy-dom
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import evaluations from '../../plugins/evaluations/src/worker'

const PROJECT = 'project:shop'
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

/** The real panel over the real worker, on a computer that can't keep a secret. */
async function open(kind: string, profile: string) {
  const invoke = await preparePlugin(
    evaluations,
    contributes.commands.map(({ id }) => id),
    contributes.events.map(({ on }) => on)
  )
  const context =
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: datasets and an empty run history need only these host capabilities.
    {
      invocation: { kind, subject: 'owner', projectKeys: [PROJECT] },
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
        get: async () => ({ value: null }),
        set: async () => {
          throw new Error('No secret store')
        }
      }
    } as unknown as Context
  host.invoke = (command, input) => invoke(command, context, input)
  document.body.innerHTML = readFileSync('plugins/evaluations/src/ui/evaluations.html', 'utf8')
  await import('../../plugins/evaluations/src/ui/evaluations.js')
  await vi.waitFor(() => expect(text()).toContain('No pipeline runs'))
  await click('Datasets')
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
