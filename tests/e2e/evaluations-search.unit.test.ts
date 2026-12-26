// @vitest-environment happy-dom
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  openRegisteredWorker,
  type RegisteredWorker
} from '../../plugins/evaluations/src/contracts/registered-worker.fixture'
import {
  draftFile,
  searchFile,
  setup
} from '../../plugins/evaluations/src/search/manual-search.fixture'

const FAMILIES = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta']
const host = vi.hoisted(() => ({
  invoke: async (_command: string, _input: Record<string, unknown>): Promise<unknown> => null
}))
vi.mock('@quirky/plugin-sdk/panel', async (load) => ({
  ...(await load<object>()),
  invoke: (command: string, input: Record<string, unknown>) => host.invoke(command, input),
  onPanelShown: () => {},
  onPanelSlot: () => {},
  registerView: () => {}
}))

let worker: RegisteredWorker
beforeEach(async () => {
  worker = await openRegisteredWorker()
  host.invoke = (command, input) => worker.send(command, input)
})
afterEach(() => {
  worker.close()
  document.body.innerHTML = ''
  vi.resetModules()
})

const text = () => document.body.textContent ?? ''
function region(name: string) {
  const found = document.querySelector(`[aria-label="${name}"]`)
  if (!found) {
    throw new Error(`No ${name} in: ${text()}`)
  }
  return found.textContent ?? ''
}

/** `speed` moves the worker's clock faster, because it leaves time between two looks at an attempt. */
async function until(check: () => void, speed = 10) {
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

async function choose(label: string, value: unknown) {
  const find = () => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
  await until(() => expect(find()).not.toBeNull())
  const input = find()
  if (!input) {
    throw new Error('Expected the file field')
  }
  Object.defineProperty(input, 'files', {
    value: [new File([JSON.stringify(value)], 'file.json')]
  })
  input.dispatchEvent(new Event('change'))
}

async function openSearches() {
  document.body.innerHTML = readFileSync('plugins/evaluations/src/ui/evaluations.html', 'utf8')
  await import('../../plugins/evaluations/src/ui/evaluations.js')
  await until(() => expect(text()).toContain('No pipeline runs'))
  await click('Experiments')
  await click('Searches')
}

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

/** Does the work of every open folder, and says that it cost `dollars`. */
async function workInFolders(dollars: string) {
  await click('Open folders')
  const shown = () => [...document.querySelectorAll('section.stage[aria-label^="Attempt"]')]
  // One press opens folders for 12 seconds and leaves the rest for another.
  await until(() => expect(shown()).toHaveLength(FAMILIES.length), 0)
  const solution = FAMILIES.map((family) => `export const ${family} = () => 1\n`).join('')
  for (const section of shown()) {
    const path = section.querySelector('.identifier')?.textContent ?? ''
    writeFileSync(join(path, 'answer.js'), solution)
    fill(section, 'isDone', true)
    fill(section, 'isNewSession', 'yes')
    fill(section, 'minutes', '4')
    fill(section, 'cost', dollars)
    fill(section, 'hasEnvironment', true)
    fill(section, 'hasProviders', true)
  }
  await click('Take results')
}

it('goes from a search file over two drafts to a frozen shortlist', async () => {
  await worker.admit(FAMILIES)
  await worker.freeze(Object.fromEntries(FAMILIES.map((family) => [family, 'development'])))
  await openSearches()
  await choose('New search…', { ...searchFile(), baseline: { name: 'In use' } })
  await until(() => expect(text()).toContain('missing or isn’t valid. (baseline.artifact)'))

  await choose('New search…', searchFile())
  await until(() => expect(region('Not started yet')).toContain('Attempts per setup8'))
  expect(text()).toContain('Starting a search retires validation and holdout cases')
  await click('Start search')
  await until(() => expect(text()).toContain('Trying your current setup: In use'))
  await workInFolders('0.4')
  await until(() => expect(region('Next brief')).toContain('Only development cases are shown'))

  await choose('Add a draft…', draftFile('Only the diff', setup('Read the diff.')))
  await until(() => expect(text()).toContain('Trying the draft: Only the diff'))
  await workInFolders('0.05')
  await until(() => expect(region('Best so far')).toContain('Only the diff'))
  expect(region('Best so far')).toContain('Cost per attempt$0.40')
  expect(region('Best so far')).toContain('Cost of draftingNot measured')
  // The draft folders' entered costs are the checks' spend, split from the unmeasured drafting.
  // The baseline folders cost $0.40 each but sit outside the search budget.
  expect(region('Best so far')).toContain('Spent on checksAt least $0.40')
  expect(region('Next brief')).toContain('Add a draft…')

  await choose('Add a draft…', draftFile('Edits the scoring', setup('Read the diff.', 0)))
  await until(() => expect(text()).toContain('A protected path was changed. (/scoring/passAt)'))
  await click('Stop search')
  await click('Stop search')
  await until(() => expect(region('Shortlist')).toContain('Only the diff'))
  expect(text()).toContain('Stopped: Someone stopped it.')
  await click('Freeze the shortlist')
  await until(() => expect(region('Shortlist')).toContain('Frozen:'))
  expect(text()).not.toContain('Add a draft…')
  expect(text()).not.toMatch(/wrong-answer|theta 1/)

  host.invoke = (command, input) => worker.send(command, input, 'paired-device')
  vi.resetModules()
  await openSearches()
  await until(() => expect(text()).toContain('Ended1'))
  expect(text()).not.toMatch(/Cheaper reviews|Only the diff/)
}, 180_000)
