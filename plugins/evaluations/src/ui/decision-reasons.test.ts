import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { decisionReasons } from './decision-reasons.js'
import datasetTexts from './translations.json'
import experimentTexts from './translations-experiments.json'
import texts from './translations-reasons.json'

const SOURCE = resolve(import.meta.dirname, '..')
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

function writtenCodes(): string[] {
  const files = ['evidence', 'experiments', 'search'].flatMap((folder) =>
    readdirSync(join(SOURCE, folder))
      .filter((name) => folder !== 'search' || name.includes('frontier'))
      .filter((name) => !/\.test\.|fixture/.test(name))
      .map((name) => join(SOURCE, folder, name))
  )
  return [...files, COMPARISON].flatMap((path) =>
    [...readFileSync(path, 'utf8').matchAll(/'([a-z]+(?:_[a-z]+)+)'/g)].map(([, code]) => code)
  )
}

/** A refused command says why under its own key. */
const isProblem = (code: string) =>
  [datasetTexts.en, experimentTexts.en].some((messages) =>
    Object.hasOwn(messages, `problem.${code}`)
  )

it('has a text in every language for each reason a person can see', () => {
  const shown = [...writtenCodes(), ...UNSEARCHABLE].filter(
    (code) => !INTERNAL.has(code) && !isProblem(code)
  )
  expect(new Set(shown).size).toBeGreaterThan(100)
  for (const [language, messages] of Object.entries(texts)) {
    const missing = shown.filter((code) => !Object.hasOwn(messages, `reason.${code}`))
    expect([language, [...new Set(missing)]]).toEqual([language, []])
  }
})

it('shows the count of a reason, and a code that it does not know', () => {
  const messages: Record<string, string> = texts.en
  const { reasonText } = decisionReasons({
    has: (key: string) => Object.hasOwn(messages, key),
    t: (key: string, values: Record<string, string>) =>
      messages[key].replace(/\{(\w+)\}/g, (_, name: string) => values[name])
  })
  expect(reasonText({ code: 'too_few_units', subject: '28/30' })).toBe(
    'Too few independent cases: 28/30.'
  )
  expect(reasonText({ code: 'from_a_newer_worker', subject: null })).toBe(
    'Something Quirky doesn’t recognize (from_a_newer_worker)'
  )
})

it('says the same things about experiments in every language', () => {
  const { en, ...others } = experimentTexts
  const blanks = (text: string) => [...text.matchAll(/\{\w+\}/g)].map(([blank]) => blank).toSorted()
  for (const [language, messages] of Object.entries(others)) {
    expect([language, Object.keys(messages)]).toEqual([language, Object.keys(en)])
    const translated = new Map(Object.entries(messages))
    for (const [key, text] of Object.entries(en)) {
      expect([language, key, blanks(translated.get(key) ?? '')]).toEqual([
        language,
        key,
        blanks(text)
      ])
    }
  }
})
