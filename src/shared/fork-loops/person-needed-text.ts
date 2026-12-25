import { PERSON_NEEDED_PREFIX } from './adaptive-observation'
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

/** What only a person can settle before a rubric can be judged. */
export type PersonNeeded =
  | { problem: EvidenceProblem; source: RubricEvidenceKind }
  | { problem: 'judge-disagrees' | 'pictures-missed' }
  /** A newer host's code, or one that was cut short, as words. */
  | { problem: 'other'; words: string }

function isEvidenceCode(code: string): code is keyof typeof EVIDENCE_PROBLEMS {
  return Object.hasOwn(EVIDENCE_PROBLEMS, code)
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
  return subject === 'evidence_missing' && source.success && isEvidenceCode(reason)
    ? { problem: EVIDENCE_PROBLEMS[reason], source: source.data }
    : { problem: 'other', words: code.replace(/[_-]+/g, ' ').replace(/:+/g, ', ').trim() }
}

const PERSON_NEEDED_CODE = new RegExp(`${PERSON_NEEDED_PREFIX}([\\w:-]*)`, 'g')

/** `text` with a sentence in place of each code; anything else in it stays. */
export function withPersonNeededText(
  text: string,
  textOf: (needed: PersonNeeded) => string
): string {
  return text.replace(PERSON_NEEDED_CODE, (_match, code: string) => textOf(personNeededOf(code)))
}

/** Only what a person has to do, each thing once; null when `detail` asks for nothing. */
export function personNeededIn(
  detail: string | null | undefined,
  textOf: (needed: PersonNeeded) => string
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

/** For the CLI and notifications; the UI translates its own. */
export function personNeededText(needed: PersonNeeded): string {
  switch (needed.problem) {
    case 'not-chosen':
      return `${SOURCE_TEXT[needed.source]}: a criterion needs this evidence, but the rubric doesn't include it. Add it, then resume.`
    case 'too-large':
      return `${SOURCE_TEXT[needed.source]}: this evidence is too large for the judge. Make it smaller or choose other evidence, then resume.`
    case 'not-a-picture':
      return "A screenshot isn't a PNG, JPEG or WebP picture. Replace it, then resume."
    case 'unreadable':
      return `${SOURCE_TEXT[needed.source]}: Quirky couldn't read this evidence. Repair it or choose other evidence, then resume.`
    case 'not-a-file':
      return `${SOURCE_TEXT[needed.source]}: the path doesn't lead to an ordinary file. Put a file there or change the path, then resume.`
    case 'not-text':
      return "A file isn't plain text, so the judge can't read it. Replace it or change the path, then resume."
    case 'outside-workspace':
      return `${SOURCE_TEXT[needed.source]}: the path leads outside the workspace or into its .git folder. Choose a file in the workspace, then resume.`
    case 'loop-notes':
      return `${SOURCE_TEXT[needed.source]}: this is one of the loop's own notes, which the judge never reads. Choose another file, then resume.`
    case 'judge-disagrees':
      return 'The judge gave different answers about the same work. Check the work yourself, then change it or the rubric and resume.'
    case 'pictures-missed':
      return "The judge didn't see every screenshot. Use fewer or smaller ones, then resume."
    case 'other':
      return `The rubric can't be judged until you settle this: ${needed.words}. Then resume.`
  }
}
