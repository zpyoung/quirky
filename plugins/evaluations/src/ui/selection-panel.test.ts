// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { decisionReasons } from './decision-reasons.js'
import { experimentsPanel } from './experiments-panel.js'
import { runValues } from './run-values.js'
import runTexts from './translations.json'
import experimentTexts from './translations-experiments.json'
import frontierTexts from './translations-frontier.json'
import reasonTexts from './translations-reasons.json'
import searchTexts from './translations-searches.json'
import selectionTexts from './translations-selection.json'

const host = vi.hoisted(() => ({
  invoke: async (_command: string, _input: Record<string, unknown>): Promise<unknown> => null
}))
vi.mock('@quirky/plugin-sdk/panel', () => ({
  invoke: (command: string, input: Record<string, unknown>) => host.invoke(command, input)
}))

const messages = new Map(
  Object.entries({
    ...runTexts.en,
    ...reasonTexts.en,
    ...experimentTexts.en,
    ...frontierTexts.en,
    ...searchTexts.en,
    ...selectionTexts.en
  })
)
const t = (key: string, values: Record<string, unknown> = {}) =>
  (messages.get(key) ?? key).replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]))
const has = (key: string) => messages.has(key)

const recommendation = {
  version: 1,
  kind: 'default',
  isRecommendationOnly: true,
  ruleId: null,
  ruleDigest: null,
  configurationDigest: 'a'.repeat(64),
  model: 'model-default',
  scoringDigest: 'b'.repeat(64),
  rollbackDigest: 'a'.repeat(64),
  reasons: [{ code: 'selection_no_matching_rule', subject: 'project:shop', evidenceIds: [] }],
  alternatives: [],
  eligibleVerdicts: 0,
  decidedAt: 1
}

let acts: Record<string, unknown>[]
let panel: ReturnType<typeof experimentsPanel>

beforeEach(async () => {
  document.body.innerHTML = '<div id="results"></div>'
  acts = []
  host.invoke = async (command, input) => {
    if (command === 'experiments.read') {
      return { counts: { open: 0, ended: 0 }, folders: 0, experiments: [] }
    }
    if (command === 'selection.read') {
      return {
        isEnabled: true,
        rules: [
          {
            ruleId: 'rule-1',
            name: 'Ordinary bug fixes',
            cohort: { projectKey: 'project:shop', taskClass: 'bug-fix', risk: 'low' },
            targetCount: 2,
            defaultDigest: 'a'.repeat(64),
            digest: 'c'.repeat(64)
          }
        ],
        recommendations: [recommendation]
      }
    }
    if (command === 'selection.act') {
      acts.push(input)
      return { ok: true, recommendation }
    }
    return {}
  }
  panel = experimentsPanel({
    t,
    has,
    ...decisionReasons({ t, has }),
    language: 'en',
    values: runValues({ t, language: 'en' }),
    state: { section: 'experiments', projectKey: 'project:shop' },
    say: () => {},
    draw: (nodes: Node[]) => document.getElementById('results')?.replaceChildren(...nodes),
    explain: (error: unknown) => {
      throw error
    },
    openChange: () => {}
  })
  await panel.show()
})

const text = () => document.body.textContent ?? ''
const buttons = (name: string) =>
  [...document.querySelectorAll('button')].filter(({ textContent }) => textContent === name)
const press = (name: string) => {
  const [found] = buttons(name)
  if (!found) {
    throw new Error(`No ${name} in: ${text()}`)
  }
  found.click()
}

it('shows rules and the last recommendation, recommends, and toggles off', async () => {
  press('Selection')
  await vi.waitFor(() => expect(text()).toContain('Ordinary bug fixes'))
  expect(text()).toContain('Approved default')
  expect(text()).toContain('project:shop')
  const setValue = (id: string, value: string): void => {
    const input = document.querySelector<HTMLInputElement>(`#${id}`)
    if (!input) {
      throw new Error(`No ${id} in: ${text()}`)
    }
    input.value = value
  }
  setValue('selection-task-class', 'bug-fix')
  setValue('selection-risk', 'low')
  setValue('selection-signals', 'area=runner')
  press('Recommend')
  await vi.waitFor(() =>
    expect(acts).toMatchObject([
      {
        action: 'recommend',
        task: {
          projectKey: 'project:shop',
          taskClass: 'bug-fix',
          risk: 'low',
          signals: { area: 'runner' }
        }
      }
    ])
  )
  acts.length = 0
  press('Turn off recommender')
  await vi.waitFor(() => expect(acts).toMatchObject([{ action: 'set-enabled', isEnabled: false }]))
})
