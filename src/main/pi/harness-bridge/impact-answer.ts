// Puts what the plugin said about each changed name together: every place once, tests apart, and what
// may be missing in plain words.

import type {
  ContractChange,
  ImpactAnswer,
  ImpactStep,
  RelatedTest
} from '../../../shared/harness-bridge/change-impact-contract'
import { CHANGE_IMPACT_LIMITS } from '../../../shared/harness-bridge/change-impact-contract'
import { bounded } from '../../language-navigation/bounded-items'
import { impactStep, type FlowAnswer, type FlowStep } from './impact-plugin-answers'

/** One question to the plugin and what it was about. */
export type AskedImpact = {
  answer: FlowAnswer
  /** About the source from before the edits, for a name that is gone. */
  before: boolean
  /** What is asked about still promises the same, so its users only matter for their tests. */
  isSamePromise: boolean
}

export type HeldStep = { raw: FlowStep; shown: ImpactStep }

export type CollectedImpact = {
  /** The steps to page through: code, nearest first, and then what the tests' list leaves out. */
  pages: HeldStep[]
  /** Those and the ones only the tests and counts speak of. */
  all: HeldStep[]
  tests: RelatedTest[]
  testsOmitted: number
  unaffected: number
  surfaces: Extract<ImpactAnswer, { status: 'ok' }>['surfaces']
  gaps: string[]
}

const LIMITS: Record<string, string> = {
  depth: 'code further away than the search goes',
  nodes: 'steps after the largest answer the plugin gives',
  time: 'what the search had no time left for',
  source_bytes: 'files after the most the search may read',
  matches: 'some uses of a name that is used very often',
  index_coverage: 'files that the index left out',
  pages: 'pages of the answer after the last one read'
}

const siteKey = ({ at }: ImpactStep) => (at ? `${at.path}#${at.symbol ?? ''}` : null)

function gapsOf(answers: readonly FlowAnswer[]): string[] {
  const limits = new Set(answers.flatMap(({ limits }) => limits))
  const unvisited = Math.max(0, ...answers.map(({ omitted }) => omitted.unvisited))
  const dynamic = answers.reduce((sum, { omitted }) => sum + omitted.dynamicCalls, 0)
  return [
    ...[...limits].map((limit) => LIMITS[limit] ?? `a limit of the plugin: ${limit}`),
    ...(unvisited > 0 ? [`functions that were found but not looked into: ${unvisited}`] : []),
    ...(dynamic > 0 ? [`calls whose target is only known when the code runs: ${dynamic}`] : [])
  ]
}

export function collectImpact(asked: readonly AskedImpact[]): CollectedImpact {
  const all = new Map<string, HeldStep>()
  const paged = new Map<string, HeldStep>()
  for (const { answer, before, isSamePromise } of asked) {
    for (const raw of answer.steps) {
      const held = all.get(raw.id) ?? { raw, shown: impactStep(raw, before) }
      all.set(raw.id, held)
      if (!isSamePromise) {
        paged.set(raw.id, held)
      }
    }
  }
  const isTest = ({ shown }: HeldStep) => Number(shown.at?.test ?? false)
  const steps = [...paged.values()].toSorted(
    (a, b) => isTest(a) - isTest(b) || a.shown.depth - b.shown.depth
  )
  const tests = new Map<string, RelatedTest>()
  for (const held of [...all.values()].toSorted((a, b) => a.shown.depth - b.shown.depth)) {
    const { id, at, cited } = held.shown
    if (!at?.test || held.shown.direction !== 'upstream') {
      continue
    }
    if (!tests.has(at.path)) {
      const uses = held.raw.to ? (held.raw.to.symbol ?? held.raw.to.path) : ''
      tests.set(at.path, {
        step: id,
        path: at.path,
        symbol: at.symbol,
        line: cited?.line ?? at.line,
        uses
      })
    }
  }
  let testsOmitted = 0
  for (const { answer } of asked) {
    testsOmitted += answer.relatedTests?.omitted ?? 0
    for (const { from, uses, citations } of answer.relatedTests?.items ?? []) {
      if (!tests.has(from.path)) {
        const line = citations[0]?.range[0] ?? null
        tests.set(from.path, { step: null, path: from.path, symbol: from.symbol, line, uses })
      }
    }
  }
  const { kept, omitted } = bounded(
    [...tests.values()],
    CHANGE_IMPACT_LIMITS.tests,
    CHANGE_IMPACT_LIMITS.answerBytes / 5
  )
  const named = new Set(kept.map(({ step }) => step))
  // A test the list has no room for is still on a page, so no step of the plugin's is lost.
  const isPaged = ({ shown }: HeldStep) => !named.has(shown.id)
  const users = steps.filter(({ shown }) => shown.direction !== 'start')
  const places = new Set(users.map(({ shown }) => siteKey(shown)))
  const unproven = steps.filter(({ raw }) => raw.stop === 'unproven').length
  const unaffected = new Set(
    [...all.values()].flatMap(({ raw, shown }) => {
      const key = siteKey(shown)
      return raw.direction === 'upstream' && !shown.at?.test && key && !places.has(key) ? [key] : []
    })
  )
  return {
    pages: steps.filter(isPaged),
    all: [...all.values()],
    tests: kept,
    testsOmitted: testsOmitted + omitted,
    unaffected: unaffected.size,
    surfaces: surfacesOf(users.map(({ shown }) => shown)),
    gaps: [
      ...gapsOf(asked.map(({ answer }) => answer)),
      // The plugin ends at the import, which names no function to go on from.
      ...(users.some(({ shown: { at, kind } }) => at?.symbol === null && kind === 'reference')
        ? ['who uses the code in files that only import what changed']
        : []),
      ...(unproven > 0 ? [`where inferred steps lead to, and their tests: ${unproven}`] : [])
    ]
  }
}

function surfacesOf(steps: readonly ImpactStep[]): CollectedImpact['surfaces'] {
  const surfaces = new Map<string, { code: Set<string>; tests: Set<string> }>()
  for (const step of steps) {
    const { at } = step
    const key = siteKey(step)
    if (at && key) {
      const known = surfaces.get(at.surface) ?? { code: new Set(), tests: new Set() }
      known[at.test ? 'tests' : 'code'].add(key)
      surfaces.set(at.surface, known)
    }
  }
  return [...surfaces]
    .toSorted(([a], [b]) => (a < b ? -1 : 1))
    .map(([surface, { code, tests }]) => ({ surface, code: code.size, tests: tests.size }))
}

export const breaksUsers = ({ change, exported }: ContractChange): boolean =>
  exported && change !== 'added' && change !== 'body'
