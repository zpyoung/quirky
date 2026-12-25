import { PERSON_NEEDED_PREFIX } from './adaptive-observation'
import {
  ADAPTIVE_PAUSE_DETAIL_TEXT,
  isPauseDetailCode,
  type AdaptivePauseDetailCode
} from './adaptive-loop-text'
import { RUBRIC_SETUP_PROBLEM_TEXT, type RubricSetupProblem } from './loop-rubric-setup'
import { PauseReasonSchema, type PauseReason } from './loop-types'
import { pauseReasonSentence } from './pause-reason-text'
import { RubricEvidenceKindSchema, type RubricEvidenceKind } from './rubric-assessment'

const EVIDENCE_PROBLEMS = {
  not_selected: 'not-chosen',
  too_large: 'too-large',
  not_a_picture: 'not-a-picture',
  unreadable: 'unreadable',
  text_unavailable: 'unreadable',
  not_a_regular_file: 'not-a-file',
  not_text: 'not-text',
  outside_workspace: 'outside-workspace',
  worker_notes: 'loop-notes'
} as const
type EvidenceProblem = (typeof EVIDENCE_PROBLEMS)[keyof typeof EVIDENCE_PROBLEMS]

/** What the work or the next round of checks still brings. */
const ABSENT_EVIDENCE = new Set(['not_found', 'check_not_run', 'changes_unmeasured'])

const CRITERION_PROBLEMS = {
  mandatory_failed: 'criterion-failed',
  mandatory_unknown: 'criterion-unjudged',
  constraint_failed: 'constraint-failed',
  constraint_unknown: 'constraint-unmeasured'
} as const
type CriterionProblem = (typeof CRITERION_PROBLEMS)[keyof typeof CRITERION_PROBLEMS]

const PLAIN_PROBLEMS = {
  scored_below_minimum: 'too-few-passed',
  scored_minimum_unknown: 'too-few-judged',
  unsupported_version: 'rubric-unusable',
  rubric_has_no_requirement: 'rubric-unusable',
  malformed_rubric: 'rubric-unusable',
  assessor_failed: 'judge-failed',
  'assessor-failed': 'judge-failed',
  'assessor-aborted': 'judge-interrupted',
  'assessor-unparseable': 'answer-unreadable',
  score_not_an_anchor: 'answer-unreadable',
  'assessor-missed-pictures': 'pictures-dropped',
  assessors_disagree: 'answers-differ',
  assessor_unsure: 'judge-unsure',
  not_judged: 'not-judged',
  cites_other_artifact: 'answer-unsupported',
  no_evidence_cited: 'answer-unsupported',
  required_evidence_not_cited: 'answer-unsupported',
  quote_not_found: 'answer-unsupported',
  'requirements-missing': 'task-empty',
  'versions-not-kept': 'version-lost',
  'earlier-version-unavailable': 'version-lost',
  rubric_failed: 'version-failed',
  candidate_failed_requirements: 'version-failed',
  candidate_not_verified: 'version-unjudged',
  incumbent_failed_requirements: 'earlier-failed',
  incumbent_not_verified: 'earlier-unjudged',
  'workspace-unreadable': 'workspace-unreadable',
  'judgment-not-saved': 'judgment-not-saved'
} as const
type PlainProblem = (typeof PLAIN_PROBLEMS)[keyof typeof PLAIN_PROBLEMS]

const REFUSALS = new Map<string, LoopReason>([
  ['limit-reached', { problem: 'limit-reached' }],
  ['resets-limit', { problem: 'no-resets-left' }],
  ['concurrency-limit', { problem: 'other-work-first' }],
  ['allowance-closed', { problem: 'loop-ended' }],
  ['ended', { problem: 'loop-ended' }],
  ['paused', { problem: 'loop-paused' }],
  ['iterations-limit', { problem: 'pause', reason: 'cap-iterations' }],
  ['deadline-passed', { problem: 'pause', reason: 'cap-time' }],
  ['cost-limit', { problem: 'pause', reason: 'cap-cost' }],
  ['unmeasured', { problem: 'pause-detail', code: 'usage-unmeasured' }],
  ['unbounded', { problem: 'pause-detail', code: 'bound-unavailable' }]
])

/** What only a person can settle before a rubric can be judged. */
type PersonNeeded =
  | { problem: EvidenceProblem; source: RubricEvidenceKind }
  | { problem: 'judge-disagrees' | 'pictures-missed' }
  /** A newer host's code, or one that was cut short, as words. */
  | { problem: 'other'; words: string }

/** Why a check, a judge or the budget said no. The host stores each as a code. */
export type LoopReason =
  | PersonNeeded
  | { problem: CriterionProblem; name: string }
  | { problem: 'evidence-absent' | 'evidence-unusable'; source: RubricEvidenceKind }
  | { problem: 'setup'; setup: RubricSetupProblem }
  | { problem: PlainProblem }
  | {
      problem:
        | 'limit-reached'
        | 'no-resets-left'
        | 'other-work-first'
        | 'loop-ended'
        | 'loop-paused'
    }
  | { problem: 'pause'; reason: PauseReason }
  | { problem: 'pause-detail'; code: AdaptivePauseDetailCode }
  /** A code this version has no text for, as words. */
  | { problem: 'unnamed'; words: string }

export type ReasonTextOf = (reason: LoopReason) => string
/** What people call the criterion or constraint with this id; null when nobody knows. */
export type ReasonNameOf = (id: string, kind?: 'criterion' | 'constraint') => string | null

const NO_NAMES: ReasonNameOf = () => null

function has<T extends object>(table: T, key: string): key is Extract<keyof T, string> {
  return Object.hasOwn(table, key)
}

export function wordsOfCode(code: string): string {
  return code
    .replace(/[_-]+/g, ' ')
    .replace(/\s*:+\s*/g, ', ')
    .replace(/^[\s,]+|[\s,]+$/g, '')
}

function personNeededOf(code: string): PersonNeeded {
  if (code === 'assessors_disagree') {
    return { problem: 'judge-disagrees' }
  }
  if (code === 'assessor-missed-pictures') {
    return { problem: 'pictures-missed' }
  }
  const [subject, kind, reason = ''] = code.split(':')
  const source = RubricEvidenceKindSchema.safeParse(kind)
  return subject === 'evidence_missing' && source.success && has(EVIDENCE_PROBLEMS, reason)
    ? { problem: EVIDENCE_PROBLEMS[reason], source: source.data }
    : { problem: 'other', words: wordsOfCode(code) }
}

/** Why the budget started nothing: a refusal, or the pause it led to. */
export function refusalOf(code: string): LoopReason {
  const known = REFUSALS.get(code)
  if (known) {
    return known
  }
  const pause = PauseReasonSchema.safeParse(code)
  if (pause.success) {
    return { problem: 'pause', reason: pause.data }
  }
  return isPauseDetailCode(code)
    ? { problem: 'pause-detail', code }
    : { problem: 'unnamed', words: wordsOfCode(code) }
}

// two words joined as only a code joins them, so a sentence, an exit code or a file name never fits
const CODE = /^[a-z][a-z0-9]*(?:[_-][a-z0-9]+)+[_-]?(?::[\w.:-]*)?$/

/** What `text` says when it is a code and nothing else; null for anything a person can read. */
export function reasonOf(text: string, nameOf: ReasonNameOf = NO_NAMES): LoopReason | null {
  const [subject = '', ...rest] = text.split(':')
  const id = rest.join(':')
  if (!CODE.test(text)) {
    return null
  }
  if (has(CRITERION_PROBLEMS, subject) && id !== '') {
    const kind = subject.startsWith('constraint_') ? 'constraint' : 'criterion'
    return { problem: CRITERION_PROBLEMS[subject], name: nameOf(id, kind) ?? id }
  }
  if (subject === 'evidence_missing') {
    const [kind, code] = rest
    const source = RubricEvidenceKindSchema.safeParse(kind)
    if (source.success && (code === undefined || ABSENT_EVIDENCE.has(code))) {
      return { problem: 'evidence-absent', source: source.data }
    }
    if (source.success && code !== undefined && has(EVIDENCE_PROBLEMS, code)) {
      return { problem: 'evidence-unusable', source: source.data }
    }
  }
  if (subject === 'rubric-unsupported' && has(RUBRIC_SETUP_PROBLEM_TEXT, id)) {
    return { problem: 'setup', setup: id }
  }
  if (has(PLAIN_PROBLEMS, subject)) {
    return { problem: PLAIN_PROBLEMS[subject] }
  }
  const name = id === '' ? null : nameOf(id)
  return {
    problem: 'unnamed',
    words: name === null ? wordsOfCode(text) : `${wordsOfCode(subject)}, ${name}`
  }
}

const PERSON_NEEDED_CODE = new RegExp(`${PERSON_NEEDED_PREFIX}([\\w:-]*)`, 'g')
const REFUSED_CODE = /(?:budget-refused|the budget refused it): ([\w-]+)/g

/** `text` with a sentence in place of each code; anything else in it stays. */
export function withReasonText(
  text: string,
  textOf: ReasonTextOf,
  nameOf: ReasonNameOf = NO_NAMES
): string {
  const embedded = text
    .replace(PERSON_NEEDED_CODE, (_match, code: string) => textOf(personNeededOf(code)))
    .replace(REFUSED_CODE, (_match, code: string) => textOf(refusalOf(code)))
  const reason = embedded === text ? reasonOf(text, nameOf) : null
  return reason ? textOf(reason) : embedded
}

/** The same for one check's result; null when it would only repeat the name of the check. */
export function checkReasonText(
  text: string,
  textOf: ReasonTextOf,
  { nameOf, checkName }: { nameOf: ReasonNameOf; checkName: string | null }
): string | null {
  const reason = reasonOf(text, nameOf)
  return (reason?.problem === 'criterion-failed' || reason?.problem === 'criterion-unjudged') &&
    reason.name === checkName
    ? null
    : withReasonText(text, textOf, nameOf)
}

/** Only what a person has to do, each thing once; null when `detail` asks for nothing. */
export function personNeededIn(
  detail: string | null | undefined,
  textOf: ReasonTextOf
): string | null {
  const sentences = [...(detail ?? '').matchAll(PERSON_NEEDED_CODE)].map(([, code = '']) =>
    textOf(personNeededOf(code))
  )
  return sentences.length === 0 ? null : [...new Set(sentences)].join(' ')
}

const SOURCE_TEXT: Record<RubricEvidenceKind, string> = {
  text: 'A file',
  diff: 'The changes',
  'test-report': 'Output of the checks',
  screenshot: 'A screenshot'
}

const PLAIN_TEXT: Record<
  Exclude<
    LoopReason['problem'],
    | Exclude<EvidenceProblem, 'not-a-picture' | 'not-text'>
    | CriterionProblem
    | 'evidence-absent'
    | 'evidence-unusable'
    | 'setup'
    | 'pause'
    | 'pause-detail'
    | 'other'
    | 'unnamed'
  >,
  string
> = {
  'not-a-picture': "A screenshot isn't a PNG, JPEG or WebP picture. Replace it, then resume.",
  'not-text':
    "A file isn't plain text, so the judge can't read it. Replace it or change the path, then resume.",
  'judge-disagrees':
    'The judge gave different answers about the same work. Check the work yourself, then change it or the rubric and resume.',
  'pictures-missed':
    "The judge didn't see every screenshot. Use fewer or smaller ones, then resume.",
  'too-few-passed': 'Too few scored criteria passed.',
  'too-few-judged': 'Too few scored criteria could be judged.',
  'rubric-unusable': "The rubric couldn't be used.",
  'judge-failed': "The judge didn't answer.",
  'judge-interrupted': 'The judge was stopped before it answered.',
  'answer-unreadable': "The judge's answer couldn't be used.",
  'pictures-dropped': "An answer was dropped, because the judge didn't get to see every picture.",
  'answers-differ': 'Repeated calls disagreed.',
  'judge-unsure': "The judge wasn't sure.",
  'not-judged': "The judge didn't judge this.",
  'answer-unsupported': "The evidence doesn't back up the judge's answer.",
  'task-empty': 'There is no task to judge the work against.',
  'version-lost': "Quirky doesn't have the earlier version to compare with.",
  'version-failed': 'This version failed the rubric.',
  'version-unjudged': "This version couldn't be judged against the rubric.",
  'earlier-failed': 'The earlier version failed the rubric.',
  'earlier-unjudged': "The earlier version couldn't be judged against the rubric.",
  'workspace-unreadable': "Quirky couldn't read the workspace.",
  'judgment-not-saved': "Quirky couldn't save the judgment.",
  'limit-reached': 'A limit of this loop is reached.',
  'no-resets-left': 'No fresh starts are left.',
  'other-work-first': 'Other work of this loop has to finish first.',
  'loop-ended': 'This loop has ended.',
  'loop-paused': 'This loop is paused.'
}

/** For the CLI and notifications; the UI translates its own. */
export function loopReasonText(reason: LoopReason): string {
  switch (reason.problem) {
    case 'not-chosen':
      return `${SOURCE_TEXT[reason.source]}: a criterion needs this evidence, but the rubric doesn't include it. Add it, then resume.`
    case 'too-large':
      return `${SOURCE_TEXT[reason.source]}: this evidence is too large for the judge. Make it smaller or choose other evidence, then resume.`
    case 'unreadable':
      return `${SOURCE_TEXT[reason.source]}: Quirky couldn't read this evidence. Repair it or choose other evidence, then resume.`
    case 'not-a-file':
      return `${SOURCE_TEXT[reason.source]}: the path doesn't lead to an ordinary file. Put a file there or change the path, then resume.`
    case 'outside-workspace':
      return `${SOURCE_TEXT[reason.source]}: the path leads outside the workspace or into its .git folder. Choose a file in the workspace, then resume.`
    case 'loop-notes':
      return `${SOURCE_TEXT[reason.source]}: this is one of the loop's own notes, which the judge never reads. Choose another file, then resume.`
    case 'evidence-absent':
      return `${SOURCE_TEXT[reason.source]}: the judge needs this evidence, but it isn't there yet.`
    case 'evidence-unusable':
      return `${SOURCE_TEXT[reason.source]}: the judge couldn't use this evidence.`
    case 'criterion-failed':
      return `${reason.name} failed.`
    case 'criterion-unjudged':
      return `${reason.name} couldn't be judged.`
    case 'constraint-failed':
      return `The constraint ${reason.name} failed.`
    case 'constraint-unmeasured':
      return `The constraint ${reason.name} wasn't measured.`
    case 'setup':
      return `${RUBRIC_SETUP_PROBLEM_TEXT[reason.setup]}.`
    case 'pause':
      return pauseReasonSentence(reason.reason)
    case 'pause-detail':
      return ADAPTIVE_PAUSE_DETAIL_TEXT[reason.code]
    case 'other':
      return `The rubric can't be judged until you settle this: ${reason.words}. Then resume.`
    case 'unnamed':
      return reason.words
    default:
      return PLAIN_TEXT[reason.problem]
  }
}
