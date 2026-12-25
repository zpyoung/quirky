import type { ParticipantTask } from '../dataset/dataset-experiments'
import type { BehaviorRecord } from './behavior-record'
import type { ReviewerArm } from './review-plan'

/** The longest prompt that a host takes. */
export const MAX_PROMPT = 65_536
export const REPORT_FILE = 'review.json'
export const CHANGE_FILE = 'change.diff'

const REPORT_EXAMPLE = {
  version: 1,
  findings: [
    {
      path: 'src/example.js',
      line: 12,
      severity: 'low | medium | high | critical',
      expected: 'What the code should do',
      observed: 'What it does instead, and when',
      reproduction: 'Commands or steps that would show the failure, or null',
      evidence: [{ path: 'src/example.js', line: 12 }]
    }
  ]
}

type BriefedTask = Omit<ParticipantTask, 'taskId'>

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

/** What every reviewer of a case is told word for word. It can't depend on which one asks. */
export function sharedBrief(
  { requirements, environment }: BriefedTask,
  asksForClaims: boolean
): string {
  const example = asksForClaims ? { ...REPORT_EXAMPLE, claims: [CLAIM_EXAMPLE] } : REPORT_EXAMPLE
  const runtime = `${environment.runtime} ${environment.minimumMajor ?? ''}`.trim()
  return [
    `# The change

The file "${CHANGE_FILE}" holds the whole change, but only names the binary files in it. The folder "repository" holds the code after it. Paths in "${CHANGE_FILE}" are relative to "repository".

You can read and search these files. You can't run anything or write files. Use only what is in this folder.`,
    `# Requirements\n\n${requirements}`,
    `# Environment\n\n${[runtime, environment.notes].filter(Boolean).join('\n\n')}`,
    `# Your report

Your whole final reply must be the report and nothing else: JSON in exactly this form, with an empty list if you have no objection. An answer in any other form can't be used.

${JSON.stringify(example, null, 2)}

Paths are relative to "repository" and don't start with its name. "line" is a line number after the change, or null. Every finding needs a reproduction or at least one place as evidence. Give at most 100 findings, with at most 10 places each.`,
    ...(asksForClaims
      ? [
          `Also list what the change does, in "claims". Give the place, the statement, and "observed" if the code shows it or "conditional" if it depends on something you can't see. A claim isn't an objection. Give at most 50 claims.`
        ]
      : [])
  ].join('\n\n')
}

/** All a reviewer is told. It takes only participant material, so nothing else can slip in. */
export function reviewerBrief(
  task: BriefedTask,
  { prompt, skills }: Pick<ReviewerArm, 'prompt' | 'skills'>,
  /** Set in a comparison with behaviour records, for both reviewers. One gets no record. */
  behavior: { record: BehaviorRecord | null } | null = null
): string {
  return [
    // The heading keeps a prompt that starts with a slash from being read as a command.
    `# Your task\n\n${prompt}`,
    ...skills.map(({ name, revision, text }) => `# Skill: ${name} (${revision})\n\n${text}`),
    ...(behavior?.record ? [recordSection(behavior.record)] : []),
    sharedBrief(task, behavior !== null)
  ].join('\n\n')
}
