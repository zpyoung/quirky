import { describe, expect, it } from 'vitest'
import { fitExpandedCards, type AutoFitUnit } from './auto-card-fit'

function unit(key: string, tier: AutoFitUnit['tier']): AutoFitUnit {
  return { key, tier, compactHeight: 30, expandedHeight: 100 }
}

// master, retry-queue and fix-e2e-tests-2 need you; sidebar-tags is working; retry-queue is selected
const units: AutoFitUnit[] = [
  unit('master', 1),
  unit('retry-queue', 0),
  unit('docs-refresh', 3),
  unit('fix-e2e-tests-2', 1),
  unit('sidebar-tags', 2),
  unit('export-csv', 3)
]

describe('fitExpandedCards', () => {
  const base = { units, fixedHeight: 20, margin: 24 }
  // all compact: 20 + 6 * 30 = 200; each expansion adds 70

  it('expands every card when the whole list fits', () => {
    const expanded = fitExpandedCards({ ...base, viewportHeight: 1000 })
    expect([...expanded].sort()).toEqual(units.map((u) => u.key).sort())
  })

  it('expands by priority: selected, then needs you, then working, then list order', () => {
    // budget 380 - 200 = 180 slack: two expansions fit, a third would not
    const expanded = fitExpandedCards({ ...base, viewportHeight: 404 })
    expect([...expanded]).toEqual(['retry-queue', 'master'])
  })

  it('stops at the first card that no longer fits instead of skipping to a smaller one', () => {
    const mixed = [unit('a', 0), { ...unit('b', 1), expandedHeight: 400 }, unit('c', 2)]
    const expanded = fitExpandedCards({
      units: mixed,
      fixedHeight: 0,
      margin: 0,
      viewportHeight: 300
    })
    expect([...expanded]).toEqual(['a'])
  })

  it('keeps every card compact once the compact list already scrolls', () => {
    expect(fitExpandedCards({ ...base, viewportHeight: 200 }).size).toBe(0)
  })

  it('collapses only the lowest-priority expanded card when a worktree is added', () => {
    const before = fitExpandedCards({ ...base, viewportHeight: 374 })
    const after = fitExpandedCards({
      ...base,
      units: [...units, unit('new-branch', 3)],
      viewportHeight: 374
    })
    expect([...before]).toEqual(['retry-queue', 'master'])
    expect([...after]).toEqual(['retry-queue'])
  })

  it('budgets every occurrence of a key that renders in several sections', () => {
    const repeated = [unit('a', 0), unit('b', 1), unit('a', 0)]
    // compact 90, each occurrence grows 70: 'a' needs 140, so 230 > 200 and 'a' stays compact
    const expanded = fitExpandedCards({
      units: repeated,
      fixedHeight: 0,
      margin: 0,
      viewportHeight: 200
    })
    expect(expanded.size).toBe(0)
    expect([
      ...fitExpandedCards({ units: repeated, fixedHeight: 0, margin: 0, viewportHeight: 240 })
    ]).toEqual(['a'])
  })
})
