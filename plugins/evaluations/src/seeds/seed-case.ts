import type { CaseAnswers, CaseFacts, CaseFile, EvaluationCase } from '../dataset/evaluation-case'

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
  const make = (label: CaseFacts['label'], text: string): EvaluationCase => ({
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
      change: { kind: 'files', files: [{ path: seed.changed.path, text }] },
      environment: { runtime: 'node', minimumMajor: 20, notes: null }
    },
    facts: {
      title: `#${seed.issue} ${seed.family.replaceAll('-', ' ')}`,
      family: `issue-${seed.issue}-${seed.family}`,
      label,
      taskClass: 'review',
      risk: seed.risk,
      difficulty: seed.difficulty,
      repository: 'zpyoung/quirky',
      answersPublishedAt: PUBLISHED_AT,
      provenance: {
        origin: 'synthetic',
        sources: [{ kind: 'issue', id: `#${seed.issue}`, digest: null }],
        confirmation:
          label === 'defect' ? { method: 'reproduction', detail: seed.reproduction } : null,
        notes: `Recreated in a small repository. The original issue was deleted from GitHub, so this follows ${
          label === 'defect' ? 'the defect in' : 'the corrected behaviour that replaced'
        } the native pipeline code.`
      }
    },
    answers: {
      expected: seed.expected,
      tests: [REPORT_FILE, { path: 'hidden/behaviour.mjs', text: seed.tests }],
      command: ['node', 'hidden/behaviour.mjs'],
      timeoutSeconds: 20,
      checks: seed.checks,
      defects: label === 'defect' ? [{ path: seed.changed.path, ...seed.defect }] : [],
      reference:
        label === 'defect'
          ? {
              kind: 'files',
              files: [{ path: seed.changed.path, text: seed.changed.reference }]
            }
          : null
    }
  })
  return [make('defect', seed.changed.faulty), make('clean-control', seed.changed.clean)]
}
