import type { BehaviorChange } from '../behavior/behavior-contract'
import { baselineOf, described, lookUp, type PinnedIndex } from '../flow/pinned-index'
import type { OpenIndex } from '../flow-provider'
import {
  answerMapping,
  confirmWorkspace,
  unanswered,
  type MappingAnswer,
  type MappingQuestion
} from '../mapping/mapping-answer'
import { answerChanged } from '../mapping/objective-page'
import type { IndexContext } from '../refresh/index-context'
import { linkedPlaces } from '../verification/changed-links'
import { compareVersions } from '../verification/compared-versions'
import { indexesOf, runningObjective } from '../verification/question-target'
import { askVerifier, joinVerdicts } from '../verification/verdict-provider'
import { rulesOfObjective, type ConfirmedRule } from './confirmed-rules'
import { countsOf, fittingAnswer, UNREAD } from './drift-answer'
import { DETECTOR, type DriftAnswer, type DriftInput } from './drift-contract'
import { judgeRules, whatChanged } from './judged-runs'
import { outcomeOfRule } from './scenario-drift'

const COMPARE_MS = 4000

type Compared = { changes: BehaviorChange[] | null; with: PinnedIndex | null; limits: string[] }

/** What changed in the files of the rules since the version before, or since the indexed base. */
async function changesOfRules(
  { open, projectKey }: MappingQuestion,
  rules: readonly ConfirmedRule[],
  asked: PinnedIndex,
  { before, wanted }: { before: PinnedIndex | null; wanted: boolean }
): Promise<Compared> {
  const base = wanted ? undefined : baselineOf(open.store, projectKey, asked.record)
  const from = base ? lookUp(open.store, projectKey, { generationId: base.id }) : before
  const files = rules
    .flatMap(({ evaluated }) => linkedPlaces(evaluated))
    .flatMap(({ was, now }) => (now ? [was.path, now.path] : [was.path]))
  const { changes, summary } = await compareVersions(
    { ...open, budget: { elapsedMs: COMPARE_MS, ...open.budget } },
    { before: from, after: asked },
    [...new Set(files)]
  )
  return summary.status === 'unavailable'
    ? { changes: null, with: from, limits: ['baseline_unavailable'] }
    : { changes, with: from, limits: summary.complete ? [] : ['comparison_incomplete'] }
}

async function readDrift(
  question: MappingQuestion,
  input: DriftInput
): Promise<DriftAnswer | MappingAnswer> {
  const { context, projectKey } = question
  const { workspaceId, runsOnly } = input
  await confirmWorkspace(question, workspaceId)
  const indexes = await indexesOf(question, input)
  if ('refusal' in indexes) {
    return indexes.refusal
  }
  const { found: asked, before } = indexes
  if (!asked) {
    return unanswered('unavailable', 'not_indexed')
  }
  const chosen = input.of ? { of: input.of } : await runningObjective(question, workspaceId)
  if ('refusal' in chosen) {
    return chosen.refusal
  }
  const { objectiveId, requirementId } = chosen.of
  const ruled = await rulesOfObjective(question, workspaceId, chosen.of, asked)
  if ('refusal' in ruled) {
    return ruled.refusal
  }
  const { scope, obligations, links, rules, scenariosWithout } = ruled
  const head = {
    status: 'ok' as const,
    detector: DETECTOR,
    objectiveId,
    approvalRevision: scope.revision,
    generation: described(asked.record),
    rules: { total: rules.length, scenariosWithout },
    ownership: 'unavailable' as const
  }
  const workspaceIds = [workspaceId, ...(before ? [before.record.source.workspaceId] : [])]
  if (rules.length === 0) {
    const changed = await whatChanged(question, {
      workspaceIds,
      scope,
      indexes: [asked, before],
      runs: []
    })
    return changed ?? fittingAnswer({ ...head, ...UNREAD }, { outcomes: [], findings: [], runs: 0 })
  }

  const [runs, answer, compared] = await Promise.all([
    judgeRules(question, rules, obligations, { asked, before }),
    runsOnly ? null : askVerifier(context, projectKey, { objectiveId, requirementId }),
    runsOnly
      ? null
      : changesOfRules(question, rules, asked, { before, wanted: input.before !== undefined })
  ])
  const joined = runsOnly ? null : joinVerdicts(answer, scope, { workspaceId, requirementId })
  if (!runsOnly && !joined) {
    return answerChanged()
  }
  const verdicts = joined?.verification.state === 'unavailable' ? null : joined
  const changes = compared?.changes ?? null
  const surroundings = {
    projectKey,
    objectiveId,
    obligations,
    links,
    observed: runs.observed,
    changes,
    proofs: verdicts?.proofs ?? null,
    asksVerifier: !runsOnly
  }
  const outcomes = runs.rules.map((rule) => outcomeOfRule(rule, surroundings))
  const findings = [
    ...new Map(outcomes.flatMap((one) => one.findings).map((one) => [one.id, one])).values()
  ]
  const { observed } = runs
  const verification = verdicts?.verification
  const limits = [
    ...(observed === 'runs'
      ? ['configuration_not_recorded', 'files_not_indexed', 'steps_taken_as_complete']
      : []),
    ...(compared?.limits ?? (input.before && !before ? ['baseline_unavailable'] : [])),
    ...(scope.complete ? [] : ['requirements_left_out']),
    ...ruled.limits,
    ...runs.limits
  ]
  const changed = await whatChanged(question, {
    workspaceIds,
    scope,
    indexes: [asked, before, compared?.with ?? null],
    runs: runs.rules
  })
  return (
    changed ??
    fittingAnswer(
      {
        ...head,
        observed,
        counts: countsOf(
          outcomes,
          findings.length,
          { observed, isCompared: changes !== null },
          verdicts !== null
        ),
        verification: verification
          ? {
              state: verification.state,
              asOfMs: verification.asOfMs,
              workspaceRead: verification.workspaceRead
            }
          : null,
        limits: [...new Set(limits)].sort()
      },
      { outcomes, findings, runs: runs.omitted }
    )
  )
}

/**
 * Shows where approved scenarios, their code and recorded runs disagree. It judges no requirement,
 * starts nothing and stores nothing.
 */
export function findBehaviorDrift(
  context: IndexContext,
  open: OpenIndex,
  input: DriftInput
): Promise<DriftAnswer | MappingAnswer> {
  return answerMapping<DriftAnswer>(context, open, (question) => readDrift(question, input))
}
