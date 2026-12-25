import type { ParticipantTask } from '../dataset/dataset-experiments'
import type { BehaviorRecord } from './behavior-record'
import type { ReviewerArm } from './review-plan'

export const REPORT_FILE = 'review.json'

const REPORT_EXAMPLE = {
  version: 1,
  findings: [
    {
      path: 'src/example.js',
      line: 12,
      severity: 'low | medium | high | critical',
      expected: 'What the code should do',
      observed: 'What it does instead, and when',
      reproduction: 'Commands or steps that show the failure, or null',
      evidence: [{ path: 'src/example.js', line: 12 }]
    }
  ]
}

const CLAIM_EXAMPLE = {
  path: 'src/example.js',
  line: 12,
  basis: 'observed | conditional',
  statement: 'What the change does here'
}

/** All that the second reviewer of a comparison with behaviour records gets more than the first. */
export function recordSection(record: BehaviorRecord): string {
  return `# Behaviour records

A program compared the source before and after the change. It ran nothing. It can miss changes, and no listed change doesn't mean that the behaviour is the same. Check a record in the code before you rely on it.

${JSON.stringify(record)}`
}

/** All a reviewer is told. It takes only participant material, so nothing else can slip in. */
export function reviewerBrief(
  { requirements, environment }: Omit<ParticipantTask, 'taskId'>,
  { prompt, skills, tools }: ReviewerArm,
  /** Set in a comparison with behaviour records, for both reviewers. One gets no record. */
  behavior: { record: BehaviorRecord | null } | null = null
): string {
  const example = behavior ? { ...REPORT_EXAMPLE, claims: [CLAIM_EXAMPLE] } : REPORT_EXAMPLE
  const runtime = `${environment.runtime} ${environment.minimumMajor ?? ''}`.trim()
  return [
    prompt,
    ...skills.map(({ name, revision, text }) => `# Skill: ${name} (${revision})\n\n${text}`),
    `# The change

The folder "repository" holds one commit for the code before the change and one for the change. See it with: git -C repository diff HEAD~1 HEAD

It is a copy for you alone, and it is deleted afterwards. You may run checks in it. Don't change anything outside this folder, and don't contact other systems.

Tools you may use: ${tools.join(', ')}`,
    `# Requirements\n\n${requirements}`,
    `# Environment\n\n${[runtime, environment.notes].filter(Boolean).join('\n\n')}`,
    ...(behavior?.record ? [recordSection(behavior.record)] : []),
    `# Your report

Write "${REPORT_FILE}" next to the folder "repository". It must be JSON in exactly this form, with an empty list if you have no objection:

${JSON.stringify(example, null, 2)}

Paths are relative to "repository". "line" is a line number after the change, or null. Every finding needs a reproduction or at least one place as evidence.`,
    ...(behavior
      ? [
          `Also list what the change does, in "claims". Give the place, the statement, and "observed" if the code shows it or "conditional" if it depends on something you can't see. A claim isn't an objection.`
        ]
      : [])
  ].join('\n\n')
}
