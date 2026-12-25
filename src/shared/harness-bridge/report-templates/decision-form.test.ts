import { describe, expect, it } from 'vitest'
import type { ViewNode } from '../../view-spec/view-spec-types'
import { validateViewSpec } from '../../view-spec/view-spec-validation'
import { adaptReport } from '../present-report'
import CODING_REPORTS from './coding-report-fixtures.json'
import { chosenIds } from './decision-form'

function drawn(report: unknown, asks: boolean) {
  const adapted = adaptReport(report, null, null, asks)
  if (!adapted.ok) {
    throw new Error(JSON.stringify(adapted.errors))
  }
  return adapted
}

const FORM_NODES = ['field', 'button']
const childrenOf = ({ root }: { root: ViewNode }) => root.children ?? []
const formOf = (spec: { root: ViewNode }) =>
  childrenOf(spec).filter(({ type }) => FORM_NODES.includes(type))
const questionsOf = (spec: { root: ViewNode }) =>
  formOf(spec).flatMap(({ props }) => (props?.question ? [props.question] : []))

const PLAN = CODING_REPORTS.plan
const DECISION = CODING_REPORTS.decision

describe.each([
  ['decision', DECISION],
  ['review', CODING_REPORTS.review],
  ['behavior', CODING_REPORTS.behavior],
  ['plan', PLAN]
])('the question under a %s', (_name, report) => {
  it('offers every row with its id in view, and chooses none of them', () => {
    const { spec, decision, asks } = drawn(report, true)
    expect(asks).toBe(true)
    expect(validateViewSpec(spec, { interaction: true })).toEqual({ ok: true, spec })

    const [choice, note, ...more] = questionsOf(spec)
    expect(more).toEqual([])
    const offered = decision?.options.map(({ id, label }) => ({
      value: id,
      label: `${id} · ${label}`
    }))
    expect(choice).toMatchObject({
      options: expect.arrayContaining((offered ?? []).map((row) => expect.objectContaining(row)))
    })
    expect(choice).toMatchObject(
      decision?.choose === 'one' ? { required: true } : { type: 'multiselect', default: [] }
    )
    expect(decision?.choose === 'one' ? choice : note).not.toHaveProperty('default')
    for (const { id } of decision?.options ?? []) {
      expect(spec.interaction).toMatchObject({ text: expect.stringContaining(id) })
    }
  })

  it('leaves the report above it as complete as without a question', () => {
    const { spec } = drawn(report, true)
    const still = drawn(report, false)
    expect(still.asks).toBe(false)
    expect(still.spec.interaction).toBeUndefined()
    expect(formOf(still.spec)).toEqual([])
    const kinds = (nodes: ViewNode[]) => nodes.map(({ id, type }) => id ?? type)
    const above = childrenOf(spec).filter(({ type }) => !FORM_NODES.includes(type))
    expect(kinds(above)).toEqual(kinds(childrenOf(still.spec)))
  })
})

it('says which steps a step needs, and lets a single choice be none of them', () => {
  const [steps] = questionsOf(drawn(PLAN, true).spec)
  expect(steps).toMatchObject({
    options: expect.arrayContaining([
      expect.objectContaining({ value: 'client', description: 'needs contract, host' })
    ])
  })
  const [caches] = questionsOf(drawn(DECISION, true).spec)
  const values = [Object(caches).options].flat().map((option) => Object(option).value)
  expect(values).toHaveLength(DECISION.data.items.length + 1)
  // A row may itself be called "none", and this choice must not be taken for it.
  expect(values).toContain('none')
  expect(chosenIds(values.at(-1))).toEqual([])
  expect(chosenIds('none')).toEqual(['none'])
})

it('asks in neutral words where a view refuses the agent’s own, which the report then says', () => {
  const question = 'What is the API key?'
  const report = { ...DECISION, data: { ...DECISION.data, question } }
  const { spec, summary, asks } = drawn(report, true)
  expect(asks).toBe(true)
  expect(summary).toContain(question)
  expect(drawn(DECISION, true).summary).not.toContain(DECISION.data.question)
  expect(questionsOf(spec)).toEqual([
    expect.objectContaining({ question: 'Which of the items above?' })
  ])
})

it('asks only what one view can offer whole', () => {
  const items = Array.from({ length: 13 }, (_, at) => ({ id: `s-${at}`, label: `Step ${at}` }))
  const plan = (count: number) => ({
    template: 'plan.v1',
    title: 'Plan',
    data: { items: items.slice(0, count) }
  })
  expect(drawn(plan(12), true).decision?.options).toHaveLength(12)
  expect(drawn(plan(12), true).asks).toBe(true)
  for (const report of [plan(13), CODING_REPORTS.benchmark]) {
    expect(drawn(report, true)).toEqual(drawn(report, false))
  }
})
