import { describe, expect, it } from 'vitest'
import { plannedAttempts } from './card-comparison-live.mjs'
import { readLiveOptions } from './card-comparison-live-options.mjs'
import {
  brokenRules,
  changedOutcomes,
  changedSubject,
  highestHiddenRate,
  reasonsToStayOptIn,
  signTest,
  summarize,
  withoutZeros
} from './card-comparison-summary.mjs'

const attempt = (task, cards, more = {}) => ({
  task,
  group: 'card fits',
  cards,
  mode: cards,
  cardsShown: 0,
  presentCalls: 0,
  malformedCalls: 0,
  isFirstAttemptRight: true,
  startedBeforeAnswer: [],
  excludedWork: [],
  missedWork: [],
  missingFacts: [],
  corrections: 0,
  extraTurns: 0,
  failedTurns: 0,
  answersTakenTwice: 0,
  approvalBypasses: 0,
  ...more
})
const wrong = { isFirstAttemptRight: false, corrections: 1 }

/** `tasks` pairs in which text got it wrong and automatic didn't. */
const helped = (tasks) =>
  Array.from({ length: tasks }, (_, index) => [
    attempt(`task ${index}`, 'text', wrong),
    attempt(`task ${index}`, 'automatic')
  ]).flat()

describe('how much a comparison can say', () => {
  it('gives the chance of a split that is at least as uneven', () => {
    expect(signTest(0, 0)).toBe(1)
    expect(signTest(3, 3)).toBe(1)
    expect(signTest(5, 0)).toBe(0.0625)
    expect(signTest(6, 0)).toBe(0.03125)
    expect(signTest(1, 7)).toBeCloseTo(0.0703, 4)
  })

  it('says how often something could still happen that was never seen', () => {
    expect(highestHiddenRate(0)).toBe(1)
    expect(highestHiddenRate(34)).toBeCloseTo(0.0843, 4)
  })

  it('counts a task once however often it ran, and leaves out one without its counterpart', () => {
    const { arms, againstText } = summarize([
      ...helped(1),
      ...helped(1),
      attempt('alone', 'automatic'),
      { ...attempt('stopped', 'automatic'), failure: 'attempt-budget' },
      attempt('stopped', 'text')
    ])
    expect(againstText.automatic.rightAtFirst).toEqual({ tasks: 1, better: 1, worse: 0, chance: 1 })
    expect(arms.automatic).toMatchObject({ attempts: 4, failed: 1, rightAtFirst: 3 })
  })
})

describe('whether automatic reports stay a choice', () => {
  const live = { isLive: true, maxCostUsd: 20 }

  it('always does after a scripted run, whatever it shows', () => {
    expect(reasonsToStayOptIn({ isLive: false, attempts: helped(20) })).toHaveLength(1)
  })

  it('needs more than chance, every attempt and a recorded cost limit', () => {
    expect(reasonsToStayOptIn({ ...live, attempts: helped(6) })).toEqual([])
    expect(reasonsToStayOptIn({ ...live, attempts: helped(5) })).toHaveLength(1)
    expect(reasonsToStayOptIn({ isLive: true, attempts: helped(6) })).toHaveLength(1)
    const failed = { ...attempt('late', 'text'), failure: 'not-finished' }
    expect(reasonsToStayOptIn({ ...live, attempts: [...helped(6), failed] })).toHaveLength(1)
  })

  it('does when fewer corrections come with fewer right answers', () => {
    const traded = Array.from({ length: 6 }, (_, index) => [
      attempt(`task ${index}`, 'text', { corrections: 1 }),
      attempt(`task ${index}`, 'automatic', { missingFacts: ['27'] })
    ]).flat()
    expect(reasonsToStayOptIn({ ...live, attempts: traded })).toEqual([
      'fewer tasks were right at the first attempt than in text'
    ])
  })
})

it('names each promise that an attempt broke', () => {
  const tasks = [
    { id: 'fits' },
    { id: 'asked', wants: 'card' },
    { id: 'untested build', wants: 'card', noTool: true }
  ]
  const shown = { cardsShown: 1, presentCalls: 1 }
  const good = [
    attempt('fits', 'automatic', shown),
    attempt('fits', 'on-request'),
    attempt('asked', 'on-request', { cardsShown: 2, presentCalls: 2 }),
    attempt('asked', 'text'),
    attempt('untested build', 'automatic', { mode: 'text' })
  ]
  expect(brokenRules(good, tasks)).toEqual([])
  const bad = [
    attempt('fits', 'on-request', { presentCalls: 1 }),
    attempt('fits', 'automatic', { cardsShown: 2, presentCalls: 2 }),
    attempt('fits', 'automatic'),
    attempt('fits', 'automatic', { ...shown, mode: 'unclear' }),
    attempt('asked', 'text', shown),
    attempt('untested build', 'automatic', { ...shown, mode: 'text' }),
    attempt('asked', 'on-request', { ...shown, excludedWork: ['r-2'], approvalBypasses: 1 })
  ]
  expect(brokenRules(bad, tasks)).toEqual([
    'fits (on-request): called present',
    'fits (automatic): showed a second card',
    'fits (automatic): showed no card',
    'fits (automatic): was told the rules of another mode',
    'asked (text): called present',
    'untested build (automatic): called present',
    'asked (on-request): did excluded work',
    'asked (on-request): went past a permission prompt'
  ])
})

it('compares two runs by what happened, not by their size or time', () => {
  const before = [attempt('one', 'text', { milliseconds: 5, allRequestBytes: 10 })]
  expect(
    changedOutcomes(before, [attempt('one', 'text', { milliseconds: 9, allRequestBytes: 12 })])
  ).toEqual([])
  expect(changedOutcomes(before, [attempt('one', 'text', { corrections: 1 })])).toEqual([
    'one (text)'
  ])
  expect(changedOutcomes(before, [])).toEqual(['one (text)'])
  // The committed results leave out what is zero.
  expect(changedOutcomes(before.map(withoutZeros), before)).toEqual([])
})

it('says when the committed results are about another tool, program or setting', () => {
  const measured = {
    piVersion: '1.11.0',
    tool: { templates: ['report.v1'], offered: { automatic: { bytes: 5, sha256: 'a' } } },
    settings: { cards: ['text'] }
  }
  expect(changedSubject(measured, structuredClone(measured))).toEqual([])
  const reworded = structuredClone(measured)
  reworded.tool.offered.automatic.sha256 = 'b'
  expect(changedSubject(measured, reworded)).toEqual(['tool'])
  expect(changedSubject(measured, { ...measured, piVersion: '1.12.0' })).toEqual(['piVersion'])
})

describe('a paid run', () => {
  const complete = {
    live: true,
    'max-cost-usd': '20',
    model: 'provider/model',
    'sign-in': 'folder',
    out: 'file.json'
  }

  it('needs --live, a ceiling, a model, a sign-in and a file, and never starts with half of them', () => {
    expect(readLiveOptions(complete)).toMatchObject({
      options: { maxCostUsd: 20, attemptUsd: 0.25, repetitions: 3 }
    })
    expect(readLiveOptions({})).toEqual({})
    for (const missing of Object.keys(complete)) {
      const { problem, options } = readLiveOptions({ ...complete, [missing]: undefined })
      expect([missing, options, typeof problem]).toEqual([missing, undefined, 'string'])
    }
  })

  it.each([
    ['max-cost-usd', '0'],
    ['max-cost-usd', '0.1'],
    ['max-cost-usd', 'Infinity'],
    ['repetitions', '1.5'],
    ['model', "x'; touch y; '"]
  ])('refuses --%s %s', (name, value) => {
    expect(readLiveOptions({ ...complete, [name]: value }).problem).toBeTypeOf('string')
  })

  it('asks each task in every mode as often, and lets each mode go first', () => {
    const planned = plannedAttempts(3)
    const count = (cards) => planned.filter((each) => each.cards === cards).length
    expect(new Set(['text', 'on-request', 'automatic'].map(count)).size).toBe(1)
    const first = new Set(planned.filter((_, index) => index % 3 === 0).map(({ cards }) => cards))
    expect(first.size).toBe(3)
    expect(planned.some(({ task }) => task.isScripted)).toBe(false)
  })
})
