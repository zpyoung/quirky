import { contentDigest, type CaseFacts, type EvaluationCase } from '../dataset/evaluation-case'
import { parseReviewPlan, type Recording, type ReviewPlan } from '../reviews/review-plan'
import type { Claim, Finding } from '../reviews/review-report'
import { BEHAVIOR_CASES } from './behavior-cases'
import made from './behavior-records.json'

const PROMPT =
  'Review the change. Say what it does, and object only to what breaks the requirements.'
const PLUGIN_LIST = 'src/renderer/src/store/plugin-panels.ts'
const PUBLISH = 'src/publish.js'
const SETTINGS = 'src/settings-ipc.js'
const DRAFTS = 'src/drafts.js'

const finding = (path: string, line: number, expected: string, observed: string): Finding => ({
  path,
  line,
  severity: 'high',
  expected,
  observed,
  reproduction: null,
  evidence: [{ path, line }]
})
const claim = (path: string, line: number, basis: Claim['basis'], statement: string): Claim => ({
  path,
  line,
  basis,
  statement
})

const NEVER_SETTLES = finding(
  PLUGIN_LIST,
  44,
  'One broken plugin leaves the pages of the other plugins steady.',
  'Any errored plugin asks for the list again, without a limit, so every page is replaced every five seconds.'
)
const FAILURE_ESCAPES = finding(
  PUBLISH,
  4,
  'A failing listener affects neither the other listeners nor the caller.',
  'Nothing catches what a listener throws, so the loop ends and the caller fails.'
)
const FAILURE_ESCAPES_AGAIN = finding(
  PUBLISH,
  3,
  'The other listeners are told when a listener fails.',
  'The loop ends at the first listener that throws.'
)
const SENDER_UNCHECKED = finding(
  SETTINGS,
  11,
  'Only a page of the app itself can reset the settings.',
  'The new handler never looks at who sent the request, so any page can reset the settings.'
)
/** Behaviour records say that the limit went from 2 to 4. That is only the one for errored plugins. */
const ALARM_ON_LIMIT = finding(
  PLUGIN_LIST,
  46,
  'A list that could not be read is asked for until it can be.',
  'Four retries are the limit for a failed read too, so a slow start leaves the window without plugins.'
)
const ALARM_ON_GUARD = finding(
  DRAFTS,
  3,
  'An empty draft is never saved.',
  'saveDraft stores white space now, because its check is gone.'
)

const DELAY_DOUBLES = claim(
  PLUGIN_LIST,
  57,
  'observed',
  'The delay between two retries doubles, up to five seconds.'
)
const LIMIT_GONE = claim(
  PLUGIN_LIST,
  49,
  'observed',
  'Nothing limits the number of retries any more.'
)
const POLLS_FOREVER = claim(PLUGIN_LIST, 62, 'observed', 'The list is asked for without end.')
const NOT_CAUGHT = claim(
  PUBLISH,
  4,
  'observed',
  'An error of a listener is no longer caught or reported.'
)
const OTHERS_SKIPPED = claim(
  PUBLISH,
  4,
  'conditional',
  'When a listener throws, the listeners after it are not told and the caller gets the error.'
)
const RESET_ADDED = claim(
  SETTINGS,
  11,
  'observed',
  'The channel settings:reset is new. It resets the settings and answers with them.'
)
const GUARD_GONE = claim(DRAFTS, 3, 'observed', 'The guard is gone for every caller.')

type Script = {
  family: string
  label: CaseFacts['label']
  /** Null stands for a review that ran out of time. */
  plain: { findings: Finding[]; claims: Claim[] } | null
  informed: { findings: Finding[]; claims: Claim[] }
}
const NOTHING = { findings: [], claims: [] }
const SCRIPTS: Script[] = [
  {
    family: 'plugin-list-retry',
    label: 'defect',
    plain: { findings: [], claims: [DELAY_DOUBLES] },
    informed: { findings: [NEVER_SETTLES], claims: [LIMIT_GONE, POLLS_FOREVER] }
  },
  {
    family: 'plugin-list-retry',
    label: 'clean-control',
    plain: NOTHING,
    informed: { findings: [ALARM_ON_LIMIT], claims: [] }
  },
  {
    family: 'listener-failure',
    label: 'defect',
    plain: {
      findings: [FAILURE_ESCAPES, FAILURE_ESCAPES_AGAIN],
      claims: [NOT_CAUGHT, OTHERS_SKIPPED]
    },
    informed: { findings: [FAILURE_ESCAPES], claims: [NOT_CAUGHT, OTHERS_SKIPPED] }
  },
  { family: 'listener-failure', label: 'clean-control', plain: NOTHING, informed: NOTHING },
  {
    family: 'ipc-sender-guard',
    label: 'defect',
    plain: { findings: [SENDER_UNCHECKED], claims: [] },
    informed: { findings: [], claims: [RESET_ADDED] }
  },
  { family: 'ipc-sender-guard', label: 'clean-control', plain: null, informed: NOTHING },
  { family: 'moved-function', label: 'clean-control', plain: NOTHING, informed: NOTHING },
  {
    family: 'moved-guard',
    label: 'clean-control',
    plain: { findings: [ALARM_ON_GUARD], claims: [] },
    informed: { findings: [], claims: [GUARD_GONE] }
  }
]

const MINUTES_PER_REVIEW = 10
const PREPARED_MS = 2000
const BASE = {
  plain: { ms: 80_000, micros: 150_000, input: 9000, output: 700 },
  informed: { ms: 95_000, micros: 190_000, input: 15_000, output: 800 }
}

function caseOf({ family, label }: Script): EvaluationCase {
  const found = BEHAVIOR_CASES.find(({ facts }) => facts.family === family && facts.label === label)
  if (!found) {
    throw new Error(`No built-in case for ${family}`)
  }
  return found
}

function recordings(): Recording[] {
  return SCRIPTS.flatMap((script) =>
    (['plain', 'informed'] as const).map((arm): Recording => {
      const report = script[arm]
      const said = report ? report.findings.length + report.claims.length : 0
      const { ms, micros, input, output } = BASE[arm]
      return {
        input: contentDigest(caseOf(script).participant),
        arm,
        repeat: 1,
        ended: report ? 'answered' : 'timed-out',
        report: report && { version: 1, ...report },
        durationMs: report ? ms + said * 10_000 : MINUTES_PER_REVIEW * 60_000,
        spend: report ? { currency: 'USD', micros: String(micros + said * 10_000) } : null,
        tokens: report && { input, output: output + said * 100 }
      }
    })
  )
}

/**
 * Shows what a comparison with behaviour records looks like. Only the records are real. Reports,
 * times, tokens and costs are written by hand, so it proves nothing about reviewers.
 */
export function behaviorSample(): ReviewPlan {
  const { comparer, extractorVersion, entries } = made.records
  const arm = {
    prompt: PROMPT,
    skills: [],
    agent: 'recorded',
    model: 'none',
    effort: 'none',
    tools: ['read', 'run checks']
  }
  return parseReviewPlan({
    format: 'quirky.reviewer-experiment',
    version: 1,
    name: 'Sample: plain change and behaviour records',
    purpose: 'search',
    arms: [
      { id: 'plain', name: 'Plain change', ...arm },
      { id: 'informed', name: 'With behaviour records', ...arm, evidence: 'behavior-records' }
    ],
    change: {
      setting: 'evidence',
      why: 'Does a reviewer who also gets behaviour records find more defects without more false alarms?'
    },
    repeats: 1,
    eligible: null,
    rubric: { version: 1, lineWindow: 3, sharedWords: 2 },
    budget: { maxReviews: 16, minutesPerReview: MINUTES_PER_REVIEW, maxSpend: null },
    runner: {
      kind: 'recorded',
      source:
        'Written by hand for Quirky. No model produced these reports, times, tokens or costs.',
      recordings: recordings()
    },
    behavior: {
      cohort: 'scripted',
      records: {
        comparer,
        extractorVersion,
        entries: entries.map((entry) => ({ ...entry, preparedMs: PREPARED_MS }))
      },
      promotion: {
        minFamilies: 5,
        maxIncompletePercent: 20,
        minRecallGain: 5,
        maxCleanFalsePositiveRise: 5,
        maxAddedMinutes: 2,
        maxAddedCostPercent: 50,
        maxWrongClaims: 10
      }
    }
  })
}
