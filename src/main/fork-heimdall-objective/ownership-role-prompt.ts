import { unsettledOwnershipFindings } from '../../shared/fork-heimdall-objective/ownership-decisions'
import {
  OWNERSHIP_DECLARATION_VERSION,
  OWNERSHIP_DECLARED_CHANGES_MAX,
  type ObjectiveOwnershipReview,
  type OwnershipAssessment
} from '../../shared/fork-heimdall-objective/ownership-review-types'
import type { ObjectiveStore } from './objective-store'
import { usableOwnershipMap } from './ownership-base'

const CONTEXT_MAX_CHARS = 12_000

export type OwnershipRolePrompt = {
  context: string
  /** Only for a planner, which declares ownership beside its plan. */
  reportContract?: string
}

const COMPARE_RULE =
  'Similar names never prove duplication. Compare what the code does: the state it writes, the reads it repeats and what it does when a launch or a write is lost.'

function clip(lines: readonly string[]): string {
  const text = lines.join('\n')
  return text.length <= CONTEXT_MAX_CHARS
    ? text
    : `${text.slice(0, CONTEXT_MAX_CHARS)}\n(Shortened. Read the ownership map in the repository for the rest.)`
}

export function plannerOwnershipPrompt(
  objectiveStore: ObjectiveStore,
  watcherId: string,
  review: ObjectiveOwnershipReview | undefined
): OwnershipRolePrompt | undefined {
  if (!review || review.mode === 'off') {
    return undefined
  }
  const mechanisms = usableOwnershipMap(objectiveStore.ownership.base(watcherId))?.mechanisms ?? []
  const open = review.targets.flatMap((assessment) =>
    unsettledOwnershipFindings(assessment, review.decisions).map(({ taskKeys, detail }) =>
      `- ${taskKeys.join(', ')}: ${detail}`.replace('- : ', '- ')
    )
  )
  return {
    context: clip([
      'EXISTING IMPLEMENTATIONS (reviewed ownership map):',
      ...(mechanisms.length === 0 ? ['(none recorded for this project)'] : []),
      ...mechanisms.map(({ id, aliases, behavior, authority }) => {
        const { modules, provider } = authority
        return [
          `- ${id} (also ${aliases.join(', ') || 'no other name'}): ${behavior}`,
          `  writer: ${modules.map(({ path, declares }) => `${path} [${declares.join(', ')}]`).join('; ')}`,
          ...(provider
            ? [
                `  contract: ${provider.plugin} ${provider.operations.join(', ')} @${provider.version}`
              ]
            : [])
        ].join('\n')
      }),
      ...(open.length > 0 ? ['OPEN OWNERSHIP FINDINGS:', ...new Set(open)] : [])
    ]),
    reportContract: [
      `Always add one top-level key: "ownership":{"version":${OWNERSHIP_DECLARATION_VERSION},"changes":[{"taskKey","behavior","role":"writer"|"consumer"|"new","paths"?,"contracts"?:[{"plugin","operation","version"}],"rationale"?,"needsWriterResult"?},...]}, at most ${OWNERSHIP_DECLARED_CHANGES_MAX} changes.`,
      'Add an entry for each task that writes shared state, retries or recovers something, calls a contract above, or adds a mechanism others could reuse. Leave out tasks that do none of that, and give an empty list when no task does.',
      'behavior is an ID or name above when the task touches that implementation. Give each behavior one writer; every other task is its consumer. Use "new" only when nothing above does the job, with a rationale that says why.',
      'paths are the exact files that carry the behavior. Set needsWriterResult and the matching dependency only when a consumer needs what the writer task changes.',
      COMPARE_RULE
    ].join('\n')
  }
}

function assessmentLines(
  assessment: OwnershipAssessment,
  include: (taskKeys: readonly string[]) => boolean
): string[] {
  const findings = assessment.findings.filter(({ taskKeys }) => include(taskKeys))
  const named = new Set(findings.flatMap(({ mechanism }) => mechanism?.id ?? []))
  return [
    ...findings.map(({ level, code, detail }) => `- ${level} ${code}: ${detail}`),
    ...assessment.mechanisms
      .filter(({ id }) => named.has(id))
      .flatMap(({ id, writers, contract, constraints, reviewRule }) => [
        `${id}`,
        ...writers.map(({ path, declares }) => `  writer: ${path} [${declares.join(', ')}]`),
        ...(contract ? [`  contract: ${contract}`] : []),
        ...constraints.map((constraint) => `  constraint: ${constraint}`),
        `  ${reviewRule.id}: ${reviewRule.text}`
      ]),
    ...assessment.references.map((reference) => `Already decided: ${reference}`)
  ]
}

/** What the finished work is compared with. The verdict still follows the plan's criteria. */
export function reviewerOwnershipPrompt(
  review: ObjectiveOwnershipReview | undefined
): OwnershipRolePrompt | undefined {
  const assessment = review?.targets.find(({ target }) => target.kind === 'diff')
  const lines = assessment ? assessmentLines(assessment, () => true) : []
  return lines.length === 0
    ? undefined
    : {
        context: clip([
          'OWNERSHIP OF THE INTEGRATED DIFF (advice, not a criterion):',
          ...lines,
          `${COMPARE_RULE} Name in the summary any second writer, competing state, repeated read or diverging retry path you find, with the file on each side.`
        ])
      }
}

export function implementerOwnershipPrompt(
  objectiveStore: ObjectiveStore,
  watcherId: string,
  review: ObjectiveOwnershipReview | undefined,
  { revisionId, taskKey }: { revisionId: string; taskKey: string }
): OwnershipRolePrompt | undefined {
  if (!review || review.mode === 'off') {
    return undefined
  }
  const entries = objectiveStore.ownership
    .declaration(watcherId, revisionId)
    ?.declaration?.changes.filter((change) => change.taskKey === taskKey)
  const names = new Set(entries?.map(({ behavior }) => behavior))
  const mechanisms = (
    usableOwnershipMap(objectiveStore.ownership.base(watcherId))?.mechanisms ?? []
  ).filter(({ id, aliases }) => names.has(id) || aliases.some((alias) => names.has(alias)))
  return !entries || entries.length === 0
    ? undefined
    : {
        context: clip([
          'OWNERSHIP OF THIS TASK:',
          ...entries.map(({ behavior, role }) => `- ${role} of ${behavior}`),
          ...mechanisms.map(
            ({ id, authority: { modules, provider } }) =>
              `${id} is implemented in ${modules.map(({ path }) => path).join(', ')}${provider ? ` and offered as ${provider.plugin} ${provider.operations.join(', ')} @${provider.version}` : ''}`
          ),
          'As a consumer, use the existing implementation instead of writing your own. If it cannot do the job, say so in your summary.'
        ])
      }
}
