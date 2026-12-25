import type {
  BehaviorReviewState,
  ObservedRunResults,
  RequirementFindings,
  RequirementReason,
  RequirementResults
} from './behavior-review'
import type { BehaviorWords } from './behavior-review-text'

type Verdict = 'met' | 'partial' | 'missing' | 'unverified'

/** The words for requirements, so a host's text and a client's own language say the same. */
export type RequirementWords = {
  kinds: BehaviorWords['kinds']
  time: (at: number) => string
  reading: string
  objectiveNeeded: string
  /** The analyzer gave up an index that the comparison was made from. */
  notIndexed: string
  failed: string
  /** Why nobody can say what is verified. */
  unjudged: Record<'timed_out' | 'unread' | 'unavailable', string>
  checked: (time: string) => string
  /** Nothing changed at a link, and nothing else is open. */
  nothingOpen: (time: string) => string
  noLinkedChangeAt: (time: string) => string
  noLinkedChange: string
  scenario: (id: string, title: string) => string
  linkedChange: (changes: string) => string
  change: (kind: string, symbol: string) => string
  more: string
  unclearChange: string
  verdicts: Record<Verdict, string>
  /** What the review said whose result doesn't count any more. */
  said: Record<Exclude<Verdict, 'unverified'>, string>
  reasons: Record<RequirementReason, string>
  notApproved: string
  changedOmitted: (count: number) => string
  noReview: string
  others: (contradicted: number, unverified: number) => string
  othersVerified: string
  all: (contradicted: number, unverified: number) => string
  allVerified: string
  comparedInPart: string
  approvalInPart: string
  unlinkedChanges: (count: number) => string
  runs: {
    used: Record<'before' | 'after', (run: string, environment: string) => string>
    completed: (symbol: string, count: number) => string
    expectsOnce: (scenario: string) => string
    omitted: (count: number) => string
    notCompared: (count: number, commit: string | undefined) => string
  }
}

type Changed = RequirementFindings['changed'][number]

function verdictSentences({ verdict, recorded, why }: Changed, words: RequirementWords): string[] {
  if (verdict === null) {
    return [words.notApproved]
  }
  return verdict === 'unverified'
    ? [
        words.verdicts.unverified,
        ...(recorded === null || recorded === 'unverified' ? [] : [words.said[recorded]]),
        ...why.map((reason) => words.reasons[reason])
      ]
    : [words.verdicts[verdict]]
}

function changedSentence(one: Changed, isJudged: boolean, words: RequirementWords): string {
  const { requirementId, changes, hasMoreChanges, hasUnclearChange } = one
  const listed = (names: readonly string[], hasMore: boolean): string =>
    [...names, ...(hasMore ? [words.more] : [])].join(', ')
  const scenarios = one.scenarios.map(({ id, title }) => words.scenario(id, title))
  const named = changes.map(({ kind, symbol }) =>
    symbol === null ? words.kinds[kind] : words.change(words.kinds[kind], symbol)
  )
  return [
    scenarios.length === 0
      ? `${requirementId}:`
      : `${requirementId} (${listed(scenarios, one.hasMoreScenarios)}):`,
    ...(named.length > 0 ? [words.linkedChange(listed(named, hasMoreChanges))] : []),
    ...(hasUnclearChange ? [words.unclearChange] : []),
    ...(isJudged || one.verdict === null ? verdictSentences(one, words) : [])
  ].join(' ')
}

/** Whether a current review verified everything that the owner approved. */
function isAllVerified({ others, verification, changed, complete }: RequirementFindings): boolean {
  return (
    verification === 'read' &&
    complete &&
    others?.contradicted === 0 &&
    others.unverified === 0 &&
    changed.every(({ verdict }) => verdict === 'met')
  )
}

function otherSentences(
  { others, verification, changed, complete }: RequirementFindings,
  words: RequirementWords
): string[] {
  if (verification === 'no_review') {
    return [words.noReview]
  }
  if (others === null) {
    return []
  }
  const { contradicted, unverified } = others
  const isRest = changed.length > 0
  if (contradicted + unverified > 0) {
    return [(isRest ? words.others : words.all)(contradicted, unverified)]
  }
  return complete ? [isRest ? words.othersVerified : words.allVerified] : []
}

/** What the verifier says beside a comparison, one sentence or more on each line. It adds no judgment. */
export function requirementLines(
  { state, findings }: Omit<RequirementResults, 'text'>,
  words: RequirementWords
): string[] {
  if (state === 'reading') {
    return [words.reading]
  }
  if (state === 'objective_needed') {
    return [words.objectiveNeeded]
  }
  if (state === 'not_indexed') {
    return [words.notIndexed]
  }
  if (state !== 'ready' || !findings) {
    return [words.failed]
  }
  const { checkedAtMs, verification, comparedComplete, complete, changed } = findings
  const judgedAt =
    checkedAtMs !== null && (verification === 'read' || verification === 'no_review')
      ? words.time(checkedAtMs)
      : null
  const isUntouched = comparedComplete && changed.length === 0
  const isSettled = isUntouched && isAllVerified(findings)
  return [
    ...(judgedAt === null
      ? [
          words.unjudged[
            verification === 'timed_out' || verification === 'unread' ? verification : 'unavailable'
          ],
          ...(isUntouched ? [words.noLinkedChange] : [])
        ]
      : [
          isUntouched
            ? (isSettled ? words.nothingOpen : words.noLinkedChangeAt)(judgedAt)
            : words.checked(judgedAt)
        ]),
    ...changed.map((one) => changedSentence(one, judgedAt !== null, words)),
    ...(findings.changedOmitted > 0 ? [words.changedOmitted(findings.changedOmitted)] : []),
    ...(judgedAt === null || isSettled ? [] : otherSentences(findings, words)),
    ...(comparedComplete ? [] : [words.comparedInPart]),
    ...(complete ? [] : [words.approvalInPart]),
    ...(findings.unlinkedChanges > 0 ? [words.unlinkedChanges(findings.unlinkedChanges)] : [])
  ]
}

/** What recorded runs show, one sentence or more on each line. A run is never a verdict. */
export function observedRunLines(
  { findings, omitted, notCompared, missingCommit }: Omit<ObservedRunResults, 'text'>,
  { runs, scenario }: RequirementWords
): string[] {
  return [
    ...findings.map(({ scenarioId, title, symbol, run, environment, side, completions }) =>
      [
        runs.used[side](run, environment),
        runs.completed(symbol, completions),
        runs.expectsOnce(scenario(scenarioId, title))
      ].join(' ')
    ),
    ...(omitted > 0 ? [runs.omitted(omitted)] : []),
    ...(notCompared > 0 ? [runs.notCompared(notCompared, missingCommit)] : [])
  ]
}

const endingOf = ({ text, observed }: RequirementResults): string =>
  [text, ...(observed ? [observed.text] : [])].map((part) => `\n${part}`).join('')

/** Puts the results last in the summary, for a client that draws no more than that. */
export function withRequirementText(state: BehaviorReviewState): BehaviorReviewState {
  return state.state === 'ready' && state.requirements
    ? { ...state, summary: `${state.summary}${endingOf(state.requirements)}` }
    : state
}

/** The comparison alone. What the verifier said is only for as long as somebody can check it again. */
export function withoutRequirements<State extends BehaviorReviewState>(state: State): State {
  if (state.state !== 'ready' || !state.requirements) {
    return state
  }
  const { summary, requirements } = state
  const ending = endingOf(requirements)
  return {
    ...state,
    summary: summary.endsWith(ending) ? summary.slice(0, -ending.length) : summary,
    requirements: undefined
  }
}
