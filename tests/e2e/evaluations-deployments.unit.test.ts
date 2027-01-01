// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { decisionReasons } from '../../plugins/evaluations/src/ui/decision-reasons.js'
import { deploymentPanel } from '../../plugins/evaluations/src/ui/deployment-panel.js'
import { runValues } from '../../plugins/evaluations/src/ui/run-values.js'
import experimentTexts from '../../plugins/evaluations/src/ui/translations-experiments.json'
import runTexts from '../../plugins/evaluations/src/ui/translations.json'

const PAGE = 20
const COUNT = 21
const host = vi.hoisted(() => ({ asked: new Array<Record<string, unknown>>() }))
vi.mock('@quirky/plugin-sdk/panel', () => ({
  invoke: async (_command: string, input: Record<string, unknown>) => {
    host.asked.push(input)
    const offset = Number(input.offset)
    const units = Array.from({ length: COUNT }, (_, index) => `unit-${index + 1}`)
    return {
      name: 'Shadow rollout',
      phase: 'shadow',
      isCandidateSelected: false,
      qualified: null,
      blockers: [],
      spentKnownMicros: 0,
      unknownOutcomes: 0,
      pageSize: PAGE,
      assignments: units
        .slice(offset, offset + PAGE)
        .map((unitId) => ({ unitId, arm: 'shadow', outcome: null })),
      assignmentCount: COUNT,
      events: [],
      verdicts: []
    }
  }
}))

const texts = new Map<string, string>(Object.entries({ ...runTexts.en, ...experimentTexts.en }))
const has = (name: string) => texts.has(name)
const t = (name: string, values: Record<string, unknown> = {}) =>
  (texts.get(name) ?? name).replaceAll(/\{(\w+)\}/g, (_match, field: string) =>
    String(values[field])
  )

afterEach(() => {
  document.body.innerHTML = ''
})

it('turns to the assignments after the first page', async () => {
  const panel = deploymentPanel({
    t,
    has,
    ...decisionReasons({ t, has }),
    language: 'en',
    values: runValues({ t, language: 'en' }),
    state: { projectKey: 'folder:/work/notes', section: 'experiments' },
    say: () => {},
    draw: (nodes: Node[]) => document.body.replaceChildren(...nodes),
    explain: (error: unknown) => {
      throw error
    },
    back: () => {}
  })
  panel.reset({ deploymentId: 'deployment-1' })
  await panel.show('heading')
  const text = () => document.body.textContent ?? ''
  const buttonOf = (name: string) =>
    [...document.querySelectorAll('button')].find((item) => item.textContent === name)
  expect([...document.querySelectorAll('th')].map((title) => title.textContent)).toEqual([
    'Unit (run or case ID)',
    'Assigned to',
    'Outcome'
  ])
  expect(text()).toContain('Showing 1–20 of 21')
  expect(text()).not.toContain('unit-21')
  expect(buttonOf('Previous')).toBeUndefined()
  buttonOf('Next')?.click()
  await vi.waitFor(() => expect(text()).toContain('unit-21'))
  expect(host.asked.at(-1)).toMatchObject({ view: 'deployment', offset: PAGE })
  expect(buttonOf('Next')).toBeUndefined()
  expect(buttonOf('Previous')).toBeDefined()
})
