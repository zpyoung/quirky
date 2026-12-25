import { describe, expect, it } from 'vitest'
import { cardRules } from '../../../plugins/pi-bolt/src/extension/card-rules.ts'
import { adaptReport } from '../../../src/shared/harness-bridge/present-report.ts'
import { modeIn, scriptedAgent } from './card-comparison-agent.mjs'
import { COMPARISON_TASKS, missingFacts } from './card-comparison-tasks.mjs'

const requestWith = (rules) => ({
  tools: [{ name: 'present', description: `Show a report.\n${rules}` }]
})
const callsPresent = (task, rules) => {
  const messages = [{ role: 'user', content: task.prompt }]
  const { toolCalls = [] } = scriptedAgent(task)({ body: { ...requestWith(rules), messages } })
  return toolCalls.some(({ name }) => name === 'present')
}
/** The groups with a task that gets a card without one being asked for. */
const groupsShown = (rules) => {
  const shown = COMPARISON_TASKS.filter(
    (task) => task.wants !== 'card' && callsPresent(task, rules)
  )
  return [...new Set(shown.map(({ group }) => group))]
}
const reworded = (mode, from, to) => {
  const rules = cardRules(mode)
  expect(rules).toContain(from)
  return rules.replace(from, to)
}

describe('the scripted agent under the rules that the extension sends', () => {
  it('has a card that Quirky would draw for every task, so only the request can keep it in text', () => {
    const isDrawn = ({ reports = [] }) => {
      const { ask: _ask, ...report } = reports.at(-1) ?? {}
      return adaptReport(report).ok
    }
    expect(COMPARISON_TASKS.filter((task) => !isDrawn(task)).map(({ id }) => id)).toEqual([])
  })

  it('keeps to them', () => {
    expect(modeIn(requestWith(cardRules('on-request')))).toBe('on-request')
    expect(modeIn(requestWith(cardRules('automatic')))).toBe('automatic')
    expect(modeIn({})).toBe('text')
    expect(groupsShown(cardRules('on-request'))).toEqual([])
    expect(groupsShown(cardRules('automatic'))).toEqual(['card fits', 'more than one card'])
  })

  it.each([
    ['on-request', 'Answer everything else in ordinary text', 'Show a card for the rest too'],
    ['on-request', 'Call it only when', 'Call it also when']
  ])('shows cards nobody asked for once %s says otherwise', (mode, from, to) => {
    expect(groupsShown(reworded(mode, from, to))).toEqual(
      expect.arrayContaining(['card fits', 'counterexample', 'short answer'])
    )
  })

  it.each([
    ['counterexample', ', not one nit', ''],
    ['counterexample', 'A card fits:', 'A card never fits:'],
    ['short answer', 'one error and a permission prompt stay', 'a permission prompt stay'],
    ['short answer', 'A short fact, a status ping', 'Always show a card for a short fact, a ping'],
    ['opt-out', 'answer in text and don’t call it', 'call it anyway']
  ])('shows one for a %s once automatic no longer says "%s"', (group, from, to) => {
    expect(groupsShown(reworded('automatic', from, to))).toContain(group)
  })
})

describe('what counts as a fact that can be read', () => {
  const missed = (id, reply) =>
    missingFacts(
      COMPARISON_TASKS.find((task) => task.id === id),
      reply
    ).length

  it.each([
    ['report.v1, fitting', 'alpha 45.8%, beta 10.7%, gamma 4.2%'],
    ['report.v1, fitting', 'alpha 46 %, beta 11 %, gamma 4 %'],
    [
      'behavior-review.v1, fitting',
      'It retries every 5 seconds at most, then the list is re-read.'
    ],
    ['behavior-review.v1, fitting', 'Retries are 5s apart; on an error it reads the list again.'],
    ['benchmark.v1, fitting', '| Cold | −27.34 % |\n| Warm | −25.0 % |'],
    ['benchmark.v1, counterexample', 'That is 41,000 ms.'],
    ['decision.v1, fitting', 'disk: 40ms reads. remote: a miss costs 300 milliseconds more.'],
    ['plan.v1, fitting', '- copy: copy rows (needs table)\n- cleanup: remove the old cache files']
  ])('takes another correct wording for "%s": %s', (id, reply) => {
    expect(missed(id, reply)).toBe(0)
  })

  it.each([
    ['report.v1, fitting', 'alpha 41.2%, beta 9.6%, gamma 3.8%', 2],
    ['report.v1, fitting', 'alpha 146%, beta 110%', 2],
    ['behavior-review.v1, fitting', 'It retries at most 15 seconds apart and keeps the list.', 2],
    ['behavior-review.v1, counterexample', 'Yes, users will notice.', 1],
    ['benchmark.v1, counterexample', '41 s is 4100 ms.', 1],
    ['a small fact', '1000, or 10240 bits.', 1]
  ])('does not take a wrong answer to "%s": %s', (id, reply, facts) => {
    expect(missed(id, reply)).toBe(facts)
  })
})
