import { createRequire } from 'node:module'
import { expect, it } from 'vitest'
import { decisionReasons } from './decision-reasons.js'
import { codesIn, codesWithoutText, sourceFiles, TEXT_FILES } from './reason-codes.fixture'
import texts from './translations-reasons.json'

const COMPARISON = createRequire(import.meta.url).resolve('@quirky/plugin-sdk/objective-comparison')

/** Codes of one word or put together while running, which the search below can't see. */
const UNSEARCHABLE = [
  'environment_unrecorded',
  'environment_drifted',
  'providers_unrecorded',
  'providers_drifted',
  'allowance_closed',
  'concurrency_limit',
  'deadline_passed',
  'final_check_reserve',
  'limit_reached',
  'limit_unknown',
  'usage_unmeasured',
  'equivalent',
  'underpowered',
  'withdrawn'
]
/** Broken promises between our own parts. A person can't act on them. */
const INTERNAL = new Set([
  'already_dispatched',
  'attempt_not_planned',
  'check_already_started',
  'duplicate_id',
  'entry_malformed',
  'experiment_ledger_belongs_to_another_plan',
  'failure_reason_mismatch',
  'frontier_changed_in_store',
  'frontier_conditions_unrecorded',
  'frontier_malformed',
  'frontier_missing',
  'interval_tail_out_of_range',
  'malformed_candidate',
  'malformed_candidates',
  'malformed_comparison',
  'malformed_policy',
  'omission_conflict',
  'pair_not_open',
  'plan_not_read',
  'reason_malformed',
  'reason_mismatch',
  'result_conflict',
  'result_malformed',
  'result_mismatch',
  'scope_denied',
  'trial_already_ended',
  'trial_not_dispatched',
  'trial_not_planned',
  'trial_not_reserved',
  'trial_unknown',
  'trial_was_charged',
  'unknown_action',
  'unrecognized_keys',
  'unsupported_version'
])

it('has a text in every language for each reason a person can see', () => {
  const files = [
    ...sourceFiles('evidence'),
    ...sourceFiles('experiments'),
    ...sourceFiles('search').filter((path) => path.includes('frontier')),
    COMPARISON
  ]
  const shown = [...codesIn(files), ...UNSEARCHABLE].filter((code) => !INTERNAL.has(code))
  expect(new Set(shown).size).toBeGreaterThan(100)
  expect(codesWithoutText(shown)).toEqual([])
})

it('shows the count of a reason, and a code that it does not know', () => {
  const messages: Record<string, string> = texts.en
  const { reasonText } = decisionReasons({
    has: (key: string) => Object.hasOwn(messages, key),
    t: (key: string, values: Record<string, string>) =>
      messages[key].replace(/\{(\w+)\}/g, (_, name: string) => values[name])
  })
  expect(reasonText({ code: 'too_few_units', subject: '28/30' })).toBe(
    'Too few independent issues: 28/30.'
  )
  expect(reasonText({ code: 'from_a_newer_worker', subject: null })).toBe(
    'Something Quirky doesn’t recognize (from_a_newer_worker)'
  )
})

const blanksOf = (text: string) => [...text.matchAll(/\{\w+\}/g)].map(([blank]) => blank).toSorted()

it.each(TEXT_FILES)('says the same things in every language in $name', ({ texts: catalog }) => {
  const { en } = catalog
  expect(Object.keys(catalog)).toEqual(['en', 'es', 'fr', 'ja', 'ko', 'zh'])
  const blanks = Object.entries(en).map(([key, text]) => [key, blanksOf(text)])
  for (const [language, messages] of Object.entries(catalog)) {
    const translated = Object.entries(messages).map(([key, text]) => [key, blanksOf(text)])
    expect([language, translated]).toEqual([language, blanks])
  }
})

it('keeps each text in one file, because the panel merges them and the last one would win', () => {
  const homes = Map.groupBy(
    TEXT_FILES.flatMap(({ name, texts: { en } }) => Object.keys(en).map((key) => ({ key, name }))),
    ({ key }) => key
  )
  expect([...homes].filter(([, found]) => found.length > 1)).toEqual([])
})
