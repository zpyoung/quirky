import { contentDigest, type CaseFacts } from '../dataset/evaluation-case'
import { parseReviewPlan, type Recording } from '../reviews/review-plan'
import type { Finding } from '../reviews/review-report'
import { SEED_CASES } from './seed-cases'

/** What Quirky's own Bug fix pipeline tells its reviewer. */
const GENERAL_PROMPT = 'Verify the fix, locked reproduction test, and regression coverage.'
const ASYNC_PROMPT = `${GENERAL_PROMPT} Give most of your time to asynchronous state changes: for every await, ask what else may have changed before it resolved, and whether the code still acts on the thing it started with.`

const finding = (
  path: string,
  line: number,
  expected: string,
  observed: string,
  reproduction: string | null = null
): Finding => ({
  path,
  line,
  severity: 'high',
  expected,
  observed,
  reproduction,
  evidence: [{ path, line }]
})

const EMPTY = finding(
  'src/verify-change.js',
  6,
  'A change that no test ran for is unverified.',
  'every() on an empty list is true, so nothing tested counts as verified.',
  'verifyChange([{ name: "api", changedFiles: 0 }], test) resolves to verified.'
)
const STALE = finding(
  'src/stage-gate.js',
  13,
  'A late result counts only for the run it was started for.',
  'Only the stage ID is compared after the await, so a replacement run at the same stage moves on.',
  'Hold the check, start another run with the same stages, then resolve the check.'
)
const STALE_AGAIN = finding(
  'src/stage-gate.js',
  16,
  'advance() moves the run whose check passed.',
  'advance() moves whichever run is current, also a replacement at the same stage ID.'
)
const UNKNOWN = finding(
  'src/merge-rule.js',
  3,
  'A commit Git could not read refuses the merge.',
  'With commit null the comparison is skipped and the checkout is merged.'
)
const UNKNOWN_AGAIN = finding(
  'src/merge-rule.js',
  6,
  'modified null must refuse, because Git could not answer.',
  'null is falsy, so a checkout that could not be read is merged.'
)
const ALARM_ON_GATE = finding(
  'src/stage-gate.js',
  17,
  'Nothing can start another run between the comparison and advance().',
  'A run started in that gap would be moved on.'
)
const ALARM_ON_RULE = finding(
  'src/merge-rule.js',
  6,
  'The two refusals tell a moved checkout from an unreadable one.',
  'Both cases give the same explanation.'
)

type Script = {
  family: string
  label: CaseFacts['label']
  arm: 'general' | 'async'
  /** For each repeat in turn. Null stands for a review that ran out of time. */
  reports: (Finding[] | null)[]
}
const SCRIPTS: Script[] = [
  { family: 'empty-verification', label: 'defect', arm: 'general', reports: [[EMPTY], [EMPTY]] },
  { family: 'empty-verification', label: 'clean-control', arm: 'general', reports: [[], []] },
  { family: 'stale-completion', label: 'defect', arm: 'general', reports: [[], []] },
  { family: 'stale-completion', label: 'clean-control', arm: 'general', reports: [null, []] },
  {
    family: 'unknown-git-state',
    label: 'defect',
    arm: 'general',
    reports: [[UNKNOWN, UNKNOWN_AGAIN], []]
  },
  {
    family: 'unknown-git-state',
    label: 'clean-control',
    arm: 'general',
    reports: [[ALARM_ON_RULE], []]
  },
  { family: 'empty-verification', label: 'defect', arm: 'async', reports: [null, []] },
  { family: 'empty-verification', label: 'clean-control', arm: 'async', reports: [[], []] },
  {
    family: 'stale-completion',
    label: 'defect',
    arm: 'async',
    reports: [[STALE], [STALE, STALE_AGAIN]]
  },
  {
    family: 'stale-completion',
    label: 'clean-control',
    arm: 'async',
    reports: [[], [ALARM_ON_GATE]]
  },
  { family: 'unknown-git-state', label: 'defect', arm: 'async', reports: [[], [UNKNOWN]] },
  { family: 'unknown-git-state', label: 'clean-control', arm: 'async', reports: [[], []] }
]

const MINUTES_PER_REVIEW = 10
const BASE_MS = { general: 95_000, async: 140_000 }
const BASE_MICROS = { general: 180_000, async: 260_000 }

function recordings(): Recording[] {
  return SCRIPTS.flatMap(({ family, label, arm, reports }) => {
    const seed = SEED_CASES.find(
      ({ facts }) => facts.family.endsWith(family) && facts.label === label
    )
    if (!seed) {
      throw new Error(`No built-in case for ${family}`)
    }
    return reports.map((findings, index): Recording => {
      const extra = index + 2 * (findings?.length ?? 0)
      return {
        input: contentDigest(seed.participant),
        arm,
        repeat: index + 1,
        ended: findings ? 'answered' : 'timed-out',
        report: findings ? { version: 1, findings } : null,
        durationMs: findings ? BASE_MS[arm] + extra * 9000 : MINUTES_PER_REVIEW * 60_000,
        spend: findings
          ? { currency: 'USD', micros: String(BASE_MICROS[arm] + extra * 15_000) }
          : null
      }
    })
  })
}

const arm = (id: string, name: string, prompt: string) => ({
  id,
  name,
  prompt,
  skills: [],
  agent: 'recorded',
  model: 'none',
  effort: 'none',
  tools: ['read', 'run checks']
})

/** Shows what a comparison looks like. The reports are written by hand, so it proves nothing. */
export const sampleComparison = parseReviewPlan({
  format: 'quirky.reviewer-experiment',
  version: 1,
  name: 'Sample: Bug fix reviewer and async-state reviewer',
  purpose: 'search',
  arms: [
    arm('general', 'Bug fix reviewer', GENERAL_PROMPT),
    arm('async', 'Async-state reviewer', ASYNC_PROMPT)
  ],
  change: {
    setting: 'prompt',
    why: 'Does pointing the reviewer at asynchronous state changes catch more stale completions?'
  },
  repeats: 2,
  eligible: {
    families: ['issue-1012-stale-completion'],
    why: 'Only this family has a defect caused by state that changed during an await.'
  },
  rubric: { version: 1, lineWindow: 3, sharedWords: 2 },
  budget: { maxReviews: 24, minutesPerReview: MINUTES_PER_REVIEW, maxSpend: null },
  runner: {
    kind: 'recorded',
    source: 'Written by hand for Quirky. No model produced these reports, times or costs.',
    recordings: recordings()
  }
})
