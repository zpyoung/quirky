import { describe, expect, it } from 'vitest'
import { matchesLocationGlob } from './workflow-location-glob'
import type { IssueMatchFacts } from './workflow-run-types'
import { matchesCriteria, matchesTrigger } from './workflow-trigger-match'
import type { WorkflowTrigger } from './workflow-types'

const DAY = 86_400_000
const NOW = 1_800_000_000_000

function facts(overrides: Partial<IssueMatchFacts> = {}): IssueMatchFacts {
  return {
    uid: 'issue-1',
    projectKey: 'project:p1',
    kind: 'bug',
    priority: 'high',
    status: 'todo',
    labels: ['flaky', 'needs-design'],
    filedBy: 'human',
    locationPath: 'src/main/quirkyd/locks.ts',
    lastExternalTouchAt: NOW,
    statusChangedAt: NOW,
    automationDepth: 0,
    workedByKind: null,
    ...overrides
  }
}

function trigger(overrides: Partial<WorkflowTrigger> = {}): WorkflowTrigger {
  return { type: 'issue', match: {}, acceptAutomationFiled: false, ...overrides }
}

describe('matchesCriteria', () => {
  it('matches everything when no criterion is set', () => {
    expect(matchesCriteria({}, facts())).toBe(true)
  })

  it('requires the issue kind, priority and status to be one of the listed values', () => {
    expect(matchesCriteria({ kind: ['bug', 'idea'] }, facts())).toBe(true)
    expect(matchesCriteria({ kind: ['task'] }, facts())).toBe(false)
    expect(matchesCriteria({ priority: ['high', 'urgent'] }, facts())).toBe(true)
    expect(matchesCriteria({ priority: ['low'] }, facts())).toBe(false)
    expect(matchesCriteria({ status: ['todo'] }, facts())).toBe(true)
    expect(matchesCriteria({ status: ['backlog'] }, facts())).toBe(false)
  })

  it('matches the filed-by criterion against a human or an agent filer', () => {
    expect(matchesCriteria({ filedBy: ['agent'] }, facts({ filedBy: 'agent' }))).toBe(true)
    expect(matchesCriteria({ filedBy: ['agent'] }, facts({ filedBy: 'human' }))).toBe(false)
    expect(matchesCriteria({ filedBy: ['human', 'agent'] }, facts())).toBe(true)
  })

  it('compares labels without regard to case', () => {
    expect(matchesCriteria({ labelsAny: ['Flaky', 'other'] }, facts())).toBe(true)
    expect(matchesCriteria({ labelsAny: ['other'] }, facts())).toBe(false)
    expect(matchesCriteria({ labelsAll: ['FLAKY', 'needs-design'] }, facts())).toBe(true)
    expect(matchesCriteria({ labelsAll: ['flaky', 'other'] }, facts())).toBe(false)
    expect(matchesCriteria({ labelsNone: ['other'] }, facts())).toBe(true)
    expect(matchesCriteria({ labelsNone: ['Needs-Design'] }, facts())).toBe(false)
  })

  it('requires every criterion that is set', () => {
    expect(
      matchesCriteria({ kind: ['bug'], priority: ['urgent'] }, facts({ priority: 'urgent' }))
    ).toBe(true)
    expect(
      matchesCriteria({ kind: ['bug'], priority: ['urgent'] }, facts({ priority: 'medium' }))
    ).toBe(false)
  })

  it('matches the location glob against the issue path and fails when the issue has no location', () => {
    expect(matchesCriteria({ location: 'src/main/**' }, facts())).toBe(true)
    expect(matchesCriteria({ location: 'src/renderer/**' }, facts())).toBe(false)
    expect(matchesCriteria({ location: 'src/main/**' }, facts({ locationPath: null }))).toBe(false)
  })
})

describe('matchesLocationGlob', () => {
  it.each([
    ['src/main/**', 'src/main/quirkyd/locks.ts', true],
    ['src/main/**', 'src/mainframe/x.ts', false],
    ['src/main/*', 'src/main/locks.ts', true],
    ['src/main/*', 'src/main/quirkyd/locks.ts', false],
    ['src/main/?.ts', 'src/main/a.ts', true],
    ['src/main/?.ts', 'src/main/ab.ts', false],
    ['src/main/?.ts', 'src/main//.ts', false],
    ['**/*.test.ts', 'a.test.ts', true],
    ['**/*.test.ts', 'src/a/b/c.test.ts', true],
    ['**/*.test.ts', 'src/a/b/c.ts', false],
    ['src/**/locks.ts', 'src/locks.ts', true],
    ['src/**/locks.ts', 'src/a/b/locks.ts', true],
    ['src/a.b', 'src/axb', false],
    ['src/(a)+[b]', 'src/(a)+[b]', true],
    ['./src/main/**', 'src/main/x.ts', true],
    ['src/main/**', './src/main/x.ts', true]
  ])('glob %s against %s is %s', (glob, path, expected) => {
    expect(matchesLocationGlob(glob, path)).toBe(expected)
  })
})

describe('matchesTrigger', () => {
  it('applies the match criteria', () => {
    const urgent = trigger({ match: { priority: ['urgent'] } })
    expect(matchesTrigger(urgent, facts({ priority: 'urgent' }), NOW)).toBe(true)
    expect(matchesTrigger(urgent, facts({ priority: 'medium' }), NOW)).toBe(false)
  })

  it('crosses the untouched condition exactly at the threshold', () => {
    const stale = trigger({ untouchedDays: 14 })
    const touchedAt = NOW - 14 * DAY
    expect(matchesTrigger(stale, facts({ lastExternalTouchAt: touchedAt + 1 }), NOW)).toBe(false)
    expect(matchesTrigger(stale, facts({ lastExternalTouchAt: touchedAt }), NOW)).toBe(true)
    expect(matchesTrigger(stale, facts({ lastExternalTouchAt: touchedAt - 1 }), NOW)).toBe(true)
  })

  it('crosses the in-status condition exactly at the threshold', () => {
    const lingering = trigger({ inStatusDays: 3 })
    const movedAt = NOW - 3 * DAY
    expect(matchesTrigger(lingering, facts({ statusChangedAt: movedAt + 1 }), NOW)).toBe(false)
    expect(matchesTrigger(lingering, facts({ statusChangedAt: movedAt }), NOW)).toBe(true)
  })

  it('needs both time conditions when both are set', () => {
    const both = trigger({ untouchedDays: 14, inStatusDays: 3 })
    const old = NOW - 14 * DAY
    expect(
      matchesTrigger(both, facts({ lastExternalTouchAt: old, statusChangedAt: NOW - DAY }), NOW)
    ).toBe(false)
    expect(
      matchesTrigger(both, facts({ lastExternalTouchAt: NOW - DAY, statusChangedAt: old }), NOW)
    ).toBe(false)
    expect(
      matchesTrigger(both, facts({ lastExternalTouchAt: old, statusChangedAt: old }), NOW)
    ).toBe(true)
  })

  it('still requires the criteria when a time condition has crossed', () => {
    const stale = trigger({ match: { kind: ['idea'] }, untouchedDays: 14 })
    expect(matchesTrigger(stale, facts({ lastExternalTouchAt: NOW - 30 * DAY }), NOW)).toBe(false)
    expect(
      matchesTrigger(stale, facts({ kind: 'idea', lastExternalTouchAt: NOW - 30 * DAY }), NOW)
    ).toBe(true)
  })
})
