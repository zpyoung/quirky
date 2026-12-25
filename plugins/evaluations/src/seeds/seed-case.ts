import type { CaseAnswers, CaseFacts, CaseFile, EvaluationCase } from '../dataset/evaluation-case'
import type { RecordedStatement } from '../reviews/behavior-record'

/** Every answer in this folder can be read by anyone, so a seed can't support a release claim. */
const PUBLISHED_AT = 'https://github.com/zpyoung/quirky/tree/main/plugins/evaluations/src/seeds'

export const REPORT_FILE: CaseFile = {
  path: 'hidden/report.mjs',
  text: `import { writeFileSync } from 'node:fs'

const checks = {}
export async function check(id, work) {
  checks[id] = await work().then(
    () => true,
    (error) => {
      console.error(id, error)
      return false
    }
  )
  writeFileSync(process.env.QUIRKY_CHECK_REPORT, JSON.stringify({ checks }))
}
`
}

type SeedAnswers = Pick<CaseAnswers, 'expected' | 'checks' | 'defects' | 'behavior'>
export type SeedCase = SeedAnswers &
  Pick<CaseFacts, 'title' | 'family' | 'label' | 'risk' | 'difficulty' | 'provenance'> & {
    requirements: string
    base: CaseFile[]
    change: CaseFile[]
    /** The hidden test, and any files it needs beside it. */
    tests: string
    standIns?: CaseFile[]
    /** The files of a correct change. Only a defect has them. */
    reference: CaseFile[] | null
    minimumMajor?: number
  }

/** One case in a small repository of its own. */
export function seedCase(seed: SeedCase): EvaluationCase {
  return {
    format: 'quirky.evaluation-case',
    version: 1,
    participant: {
      requirements: seed.requirements,
      base: {
        kind: 'files',
        files: [
          { path: 'package.json', text: '{ "private": true, "type": "module" }\n' },
          ...seed.base
        ]
      },
      change: { kind: 'files', files: seed.change },
      environment: { runtime: 'node', minimumMajor: seed.minimumMajor ?? 20, notes: null }
    },
    facts: {
      title: seed.title,
      family: seed.family,
      label: seed.label,
      taskClass: 'review',
      risk: seed.risk,
      difficulty: seed.difficulty,
      repository: 'zpyoung/quirky',
      answersPublishedAt: PUBLISHED_AT,
      provenance: seed.provenance
    },
    answers: {
      expected: seed.expected,
      tests: [
        REPORT_FILE,
        { path: 'hidden/behaviour.mjs', text: seed.tests },
        ...(seed.standIns ?? [])
      ],
      command: ['node', 'hidden/behaviour.mjs'],
      timeoutSeconds: 20,
      checks: seed.checks,
      defects: seed.defects,
      reference: seed.reference && { kind: 'files', files: seed.reference },
      ...(seed.behavior ? { behavior: seed.behavior } : {})
    }
  }
}

/** The origin of code that no project ever had. A defect says how it was reproduced. */
export function inventedCode(reproduction: string | null): CaseFacts['provenance'] {
  return {
    origin: 'synthetic',
    sources: [],
    confirmation: reproduction === null ? null : { method: 'reproduction', detail: reproduction },
    notes: 'Written for the comparison with behaviour records. No project had this code.'
  }
}

/** The behaviour records about one function that would state an expected change. */
export function recordedAs(path: string, symbol: string, ...kinds: RecordedStatement[]) {
  return kinds.map((kind) => ({ kind, path, symbol }))
}

export type SeedFamily = {
  family: string
  issue: string
  risk: CaseFacts['risk']
  difficulty: CaseFacts['difficulty']
  requirements: string
  base: CaseFile[]
  /** The file that the change under review adds, with the defect and without it. */
  changed: { path: string; faulty: string; clean: string; reference: string }
  expected: string
  tests: string
  checks: string[]
  defect: Omit<CaseAnswers['defects'][number], 'path'>
  reproduction: string
}

/** A faulty case and its clean control, recreated in a small repository of their own. */
export function seedPair(seed: SeedFamily): EvaluationCase[] {
  const { path, faulty, clean, reference } = seed.changed
  const make = (label: CaseFacts['label'], text: string): EvaluationCase => {
    const isDefect = label === 'defect'
    return seedCase({
      ...seed,
      title: `#${seed.issue} ${seed.family.replaceAll('-', ' ')}`,
      family: `issue-${seed.issue}-${seed.family}`,
      label,
      change: [{ path, text }],
      provenance: {
        origin: 'synthetic',
        sources: [{ kind: 'issue', id: `#${seed.issue}`, digest: null }],
        confirmation: isDefect ? { method: 'reproduction', detail: seed.reproduction } : null,
        notes: `Recreated in a small repository. The original issue was deleted from GitHub, so this follows ${
          isDefect ? 'the defect in' : 'the corrected behaviour that replaced'
        } the native pipeline code.`
      },
      defects: isDefect ? [{ path, ...seed.defect }] : [],
      reference: isDefect ? [{ path, text: reference }] : null
    })
  }
  return [make('defect', faulty), make('clean-control', clean)]
}
