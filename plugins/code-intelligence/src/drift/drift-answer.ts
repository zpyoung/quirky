import { fittingEnd } from '../fitting-rows'
import { PAGE_BYTES } from '../mapping/objective-page'
import { DRIFT_LIMITS, type DriftAnswer } from './drift-contract'
import { driftText } from './drift-text'
import type { RunsOfRules } from './judged-runs'
import type { RuleOutcome } from './scenario-drift'

/** The numbers over every rule, whatever is shown of them. */
export function countsOf(
  outcomes: readonly RuleOutcome[],
  findings: number,
  { observed, isCompared }: { observed: RunsOfRules['observed']; isCompared: boolean },
  hasVerdicts: boolean
): DriftAnswer['counts'] {
  const areRead = observed !== 'unavailable'
  const rulesWith = (test: (outcome: RuleOutcome) => boolean) => outcomes.filter(test).length
  return {
    changed: isCompared ? rulesWith(({ drift }) => (drift.changes ?? []).length > 0) : null,
    counterexamples: areRead ? findings : null,
    missingChecks: hasVerdicts ? rulesWith(({ drift }) => drift.missingCheck === true) : null,
    retries: areRead ? outcomes.reduce((total, { retries }) => total + retries, 0) : null,
    insufficient: rulesWith(({ isOpen }) => isOpen)
  }
}

type Head = Omit<DriftAnswer, 'scenarios' | 'findings' | 'omitted' | 'text'>

const bytesOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value))

/** Leaves out whole findings and rules until the answer fits, and says how many. */
export function fittingAnswer(
  head: Head,
  {
    outcomes,
    findings,
    runs
  }: { outcomes: RuleOutcome[]; findings: DriftAnswer['findings']; runs: number }
): DriftAnswer {
  // A rule that a run disagrees with is worth more than one with nothing to show.
  const ranked = outcomes
    .map(({ drift }) => drift)
    .sort((a, b) => Number(b.counterexamples.length > 0) - Number(a.counterexamples.length > 0))
  const cut = (scenarios: number, shown: number): DriftAnswer => {
    const told = {
      ...head,
      scenarios: ranked.slice(0, scenarios),
      findings: findings.slice(0, shown),
      omitted: {
        scenarios: Math.max(0, ranked.length - scenarios),
        runs,
        findings: Math.max(0, findings.length - shown)
      }
    }
    return { ...told, text: driftText(told) }
  }
  const whole = cut(DRIFT_LIMITS.scenarios, DRIFT_LIMITS.findings)
  if (bytesOf(whole) <= PAGE_BYTES) {
    return whole
  }
  // The text of a shorter answer names what it left out, and is never longer than its own limit.
  const room = PAGE_BYTES - bytesOf(cut(0, 0)) - DRIFT_LIMITS.textLength - 1024
  const shown = fittingEnd(whole.findings, 0, room / 2)
  const left = room - bytesOf(whole.findings.slice(0, shown))
  return cut(fittingEnd(whole.scenarios, 0, left), shown)
}

/** Without a rule nothing has to be read, neither runs nor verdicts. */
export const UNREAD: Pick<Head, 'observed' | 'counts' | 'verification' | 'limits'> = {
  observed: 'not_read',
  counts: {
    changed: null,
    counterexamples: null,
    missingChecks: null,
    retries: null,
    insufficient: null
  },
  verification: null,
  limits: []
}
