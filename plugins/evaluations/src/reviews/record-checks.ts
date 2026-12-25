import { createHash } from 'node:crypto'
import { answerTexts } from '../dataset/answer-leaks'
import { DatasetProblem, type CaseBody } from '../dataset/case-store'
import type { CaseFacts, CaseFile, ParticipantInputs } from '../dataset/evaluation-case'
import type { BehaviorEntry } from './behavior-plan'
import type { BehaviorRecord } from './behavior-record'
import type { ReviewPlan } from './review-plan'
import { reviewerBrief } from './reviewer-brief'

/** What `sessions.launch` takes as a prompt. */
const MAX_BRIEF = 65_536
/** Shorter answers are found in any code. */
const MIN_ANSWER = 4
const WORD = /[\p{L}\p{N}_$]+/gu
const SIDES = ['before', 'after'] as const
/** Where the comparison puts names of code, whatever they belong to. */
const NAMED: ReadonlySet<string> = new Set(['symbol', 'name', 'label', 'order'])
/** What the comparison calls code that has no name of its own. */
const UNNAMED = /@(?:function|class|computed|method|element|attribute|call)(?![\w$])/g
/** The second function with one name is called `name#2`. */
const withoutMarkers = (name: string) => name.replace(UNNAMED, '').replace(/#\d+/g, '')
const EXITS_AND_DEFAULTS = ['default', 'unknown', 'return', 'throw']

type ReviewedCase = { facts: CaseFacts; body: CaseBody; inputDigest: string }
type Sides = Record<(typeof SIDES)[number], ReadonlyMap<string, string>>

function sidesOf({ base, change }: ParticipantInputs): Sides | null {
  if (base.kind !== 'files' || change?.kind !== 'files') {
    return null
  }
  const before = new Map(base.files.map(({ path, text }) => [path, text]))
  const after = new Map(before)
  for (const { path, text } of change.files) {
    if (text === null) {
      after.delete(path)
    } else {
      after.set(path, text)
    }
  }
  return { before, after }
}

/** Every text of a record that no list of allowed words limits. */
function textsOf(record: BehaviorRecord): { names: Set<string>; paths: Set<string> } {
  const names = new Set<string>()
  const paths = new Set<string>()
  const visit = (value: unknown, key: string): void => {
    if (Array.isArray(value)) {
      value.forEach((item) => visit(item, key))
      if (NAMED.has(key)) {
        // Read one after the other, its names can say more than each alone.
        names.add(value.join('>'))
      }
    } else if (typeof value === 'object' && value !== null) {
      Object.entries(value).forEach(([name, item]) => visit(item, name))
    } else if (typeof value === 'string') {
      if (NAMED.has(key)) {
        names.add(value)
      } else if (key === 'path') {
        paths.add(value)
      } else if (key === 'surface' && value.startsWith('plugin:')) {
        names.add(value.slice('plugin:'.length))
      }
    }
  }
  visit(record, '')
  return { names, paths }
}

/** Lines count from 1 and columns from 0, as an editor's language server counts them. */
function holdsRange(text: string, [fromLine, fromColumn, toLine, toColumn]: readonly number[]) {
  const lines = text.split('\n')
  const isPlace = (line = 0, column = 0) => line >= 1 && column <= (lines[line - 1]?.length ?? -1)
  return (
    isPlace(fromLine, fromColumn) &&
    isPlace(toLine, toColumn) &&
    ((toLine ?? 0) > (fromLine ?? 0) ||
      (toLine === fromLine && (toColumn ?? 0) >= (fromColumn ?? 0)))
  )
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

/** Whether a record can be about these files. It can't prove which program made it. */
function matchesCode(record: BehaviorRecord, sides: Sides): boolean {
  const citations = record.changes.flatMap(({ before, after, match }) => [
    ...(before?.citations ?? []),
    ...(after?.citations ?? []),
    ...(match.candidates ?? [])
  ])
  const isCited = citations.every(({ side, path, contentDigest, range }) => {
    const text = sides[side].get(path)
    return text !== undefined && sha256(text) === contentDigest && holdsRange(text, range)
  })
  const known = new Set([
    ...EXITS_AND_DEFAULTS,
    ...SIDES.flatMap((side) =>
      [...sides[side]].flatMap((file) => file.flatMap((text) => text.match(WORD) ?? []))
    )
  ])
  const { names, paths } = textsOf(record)
  return (
    isCited &&
    [...paths].every((path) => SIDES.some((side) => sides[side].has(path))) &&
    [...names].every((name) =>
      (withoutMarkers(name).match(WORD) ?? []).every((word) => known.has(word))
    )
  )
}

const fold = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const filesText = (files: readonly { path: string; text: string | null }[] | CaseFile[]) =>
  files.map(({ path, text }) => `${path}\n${text ?? ''}`)

/** Whether a record tells something that only an evaluator may know, whatever joins its words. */
function quotesAnswers(
  record: BehaviorRecord,
  { facts, body: { participant, answers } }: ReviewedCase
): boolean {
  const { requirements, base, change, environment } = participant
  const given = fold(
    [
      requirements,
      environment.notes ?? '',
      ...(base.kind === 'files' ? filesText(base.files) : []),
      ...(change?.kind === 'files' ? filesText(change.files) : [])
    ].join('\n')
  )
  const hidden = [
    facts.title,
    facts.family,
    ...answers.checks,
    ...answers.defects.map(({ id }) => id),
    ...(answers.behavior?.expected.map(({ id }) => id) ?? []),
    ...answers.tests.map(({ path }) => path),
    ...answerTexts(answers).flatMap(({ lines }) => [...lines])
  ]
    .map(fold)
    .filter((answer) => answer.length >= MIN_ANSWER && !given.includes(answer))
  const { names, paths } = textsOf(record)
  const said = [...names, ...paths].flatMap((text) => [fold(text), fold(withoutMarkers(text))])
  return said.some((text) => hidden.some((answer) => text.includes(answer)))
}

/** Refuses a comparison whose records can't be matched to its cases, before anything starts. */
export function checkRecords(
  { arms }: ReviewPlan,
  records: ReadonlyMap<string, BehaviorEntry>,
  cases: readonly ReviewedCase[]
): void {
  const refuse = (reason: string, isWrong: (item: ReviewedCase) => boolean) => {
    const titles = cases.filter(isWrong).map(({ facts }) => facts.title)
    if (titles.length > 0) {
      throw new DatasetProblem(reason, titles.join(', '))
    }
  }
  const recordOf = ({ inputDigest }: ReviewedCase) => records.get(inputDigest)?.answer
  refuse('files_only', ({ body }) => sidesOf(body.participant) === null)
  refuse('records_missing', (item) => !recordOf(item))
  // First, because a record that quotes an answer rarely matches the code either.
  refuse('records_quote_answers', (item) => {
    const record = recordOf(item)
    return record !== undefined && quotesAnswers(record, item)
  })
  refuse('records_dont_match', (item) => {
    const [record, sides] = [recordOf(item), sidesOf(item.body.participant)]
    return !record || !sides || !matchesCode(record, sides)
  })
  refuse('brief_too_long', (item) =>
    arms.some((arm) => {
      const record = (arm.evidence && recordOf(item)) ?? null
      return reviewerBrief(item.body.participant, arm, { record }).length > MAX_BRIEF
    })
  )
}
