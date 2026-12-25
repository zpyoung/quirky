import type { CaseBody } from './case-store'
import type { CaseChange } from './evaluation-case'

const SHINGLE = 6
const MIN_SHINGLES = 25
const SAME_TEXT = 0.5
const SAME_STRUCTURE = 0.75
/** Unrelated tests share their setup, so only nearly the same text counts. */
const SAME_TESTS = 0.8
const KEYWORDS = new Set(
  'async await break case catch class const continue else export extends for from function if import in let new null return static switch this throw true false try typeof undefined var while yield def elif except lambda none pass raise self with func struct type interface'.split(
    ' '
  )
)

type Shingles = ReadonlySet<string>
type Fingerprint = { text: Shingles; structure: Shingles }

function shingles(tokens: readonly string[]): Shingles {
  const found = new Set<string>()
  for (let index = 0; index + SHINGLE <= tokens.length; index += 1) {
    found.add(tokens.slice(index, index + SHINGLE).join(' '))
  }
  return found
}

/** `structure` ignores names and literals, so renaming everything doesn't make a new case. */
function fingerprint(source: string): Fingerprint {
  const tokens =
    source.match(/'[^'\n]*'|"[^"\n]*"|`[^`]*`|[\p{L}_$][\p{L}\p{N}_$]*|\d+|[^\s\p{L}\p{N}]/gu) ?? []
  return {
    text: shingles(tokens),
    structure: shingles(
      tokens.map((token) =>
        /^['"`\d]/.test(token)
          ? 'literal'
          : /^[\p{L}_$]/u.test(token) && !KEYWORDS.has(token)
            ? 'name'
            : token
      )
    )
  }
}

/** The share of the smaller side found in the other, so padding a copy doesn't hide it. */
function overlap(a: Shingles, b: Shingles): number {
  const [small, large] = a.size < b.size ? [a, b] : [b, a]
  const shared = [...small].filter((shingle) => large.has(shingle)).length
  // A short text says too little, unless it is the same one.
  if (small.size < MIN_SHINGLES && small.size !== large.size) {
    return 0
  }
  return small.size > 0 ? shared / small.size : 0
}

function changeText(change: CaseChange | null): string {
  if (!change) {
    return ''
  }
  return change.kind === 'files'
    ? change.files.map(({ text }) => text ?? '').join('\n')
    : change.patch
        .split('\n')
        .filter((line) => /^[+-](?!\+\+ |-- )/.test(line))
        .map((line) => line.slice(1))
        .join('\n')
}

export type CaseFingerprint = { given: Fingerprint; solution: Fingerprint; tests: Shingles }

/** The parts that make a case what it is. */
export function caseFingerprint({ participant, answers }: CaseBody): CaseFingerprint {
  const given =
    changeText(participant.change) ||
    (participant.base.kind === 'files'
      ? participant.base.files.map(({ text }) => text).join('\n')
      : '')
  return {
    given: fingerprint(given),
    solution: fingerprint(changeText(answers.reference)),
    tests: fingerprint(answers.tests.map(({ text }) => text).join('\n')).text
  }
}

function sameCode(a: Fingerprint, b: Fingerprint): boolean {
  const longEnough = Math.min(a.structure.size, b.structure.size) >= MIN_SHINGLES
  return (
    overlap(a.text, b.text) >= (longEnough ? SAME_TEXT : 1) ||
    (longEnough && overlap(a.structure, b.structure) >= SAME_STRUCTURE)
  )
}

export function areNearDuplicates(a: CaseFingerprint, b: CaseFingerprint): boolean {
  return (
    sameCode(a.given, b.given) ||
    sameCode(a.solution, b.solution) ||
    // A change under review can also hold the solution of another case.
    sameCode(a.given, b.solution) ||
    sameCode(a.solution, b.given) ||
    overlap(a.tests, b.tests) >= SAME_TESTS
  )
}
