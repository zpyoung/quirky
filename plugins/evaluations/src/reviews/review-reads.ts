import { DatasetProblem } from '../dataset/case-store'
import type { Datasets } from '../dataset/dataset-commands'
import { EXPERIMENT_PARTITIONS } from '../dataset/dataset-experiments'
import type { FamilyPartitions } from '../dataset/family-partitions'
import type { BehaviorEntry, BehaviorPlan } from './behavior-plan'
import { judgeBehavior, nextClaim } from './claim-judgement'
import type { ReportedFinding } from './finding-groups'
import { judgeExperiment, nextUndecided } from './review-judgement'
import type { ReviewPlan } from './review-plan'
import { reviewResults, unknownTimes, type ReviewResults } from './review-results'
import { scoreArm, type ArmMetrics } from './review-scoring'
import type { ReviewExperiment, ReviewStore } from './review-store'
import { recordSection } from './reviewer-brief'

const CASE_PAGE = 20
const FINDING_PAGE = 20
const TEXT_SHOWN = 600
const REQUIREMENTS_SHOWN = 6000
const DEFECTS_SHOWN = 20

const frozenMembers = (partitions: FamilyPartitions, purpose: ReviewPlan['purpose']) =>
  partitions
    .list()[0]
    ?.members.filter(({ partition }) => partition === EXPERIMENT_PARTITIONS[purpose]) ?? []

/** `isWorking` says whether a pass over its reviews runs right now. */
export function describeExperiment(
  { partitions }: Pick<Datasets, 'partitions'>,
  store: ReviewStore,
  { plan, ...experiment }: ReviewExperiment,
  isWorking: (reviewId: string) => boolean
) {
  const { runner, arms, repeats, purpose } = plan
  const members = frozenMembers(partitions, purpose)
  const reviews = store.reviews(experiment.reviewId)
  return {
    ...experiment,
    name: plan.name,
    purpose,
    runner: runner.kind,
    source: runner.kind === 'recorded' ? runner.source : null,
    armNames: arms.map(({ name }) => name),
    planned: experiment.experimentId ? reviews.length : members.length * arms.length * repeats,
    done: reviews.filter(({ state }) => state === 'completed' || state === 'incomplete').length,
    working: isWorking(experiment.reviewId)
  }
}

function describePlan({ arms, change, repeats, eligible, rubric, budget }: ReviewPlan) {
  return {
    arms: arms.map(({ skills, ...arm }) => ({
      ...arm,
      skills: skills.map(({ name, revision }) => ({ name, revision }))
    })),
    change,
    repeats,
    eligible,
    rubric,
    budget
  }
}

/** What a plan says about its records, and how many of its cases have one. */
function describeRecords(
  { cohort, promotion, records: { comparer, extractorVersion } }: BehaviorPlan,
  inputs: readonly string[],
  records: ReadonlyMap<string, BehaviorEntry>
) {
  const chosen = inputs.flatMap((input) => records.get(input) ?? [])
  const times = chosen.flatMap(({ preparedMs }) => preparedMs ?? [])
  return {
    cohort,
    promotion,
    comparer,
    extractorVersion,
    cases: { count: chosen.length, of: inputs.length },
    characters: chosen.reduce((sum, { answer }) => sum + recordSection(answer).length, 0),
    preparation: {
      ms: times.reduce((sum, ms) => sum + ms, 0),
      measured: times.length,
      missing: inputs.length - times.length
    }
  }
}

const clip = (text: string | null, shown = TEXT_SHOWN) =>
  text && text.length > shown ? `${text.slice(0, shown)}…` : text

/** Until every finding and claim is decided, these would tell whose it is to whoever decides. */
function blinded(metrics: ArmMetrics) {
  return {
    ...metrics,
    cleanFalsePositives: null,
    cleanUndecided: null,
    unresolved: null,
    duplicates: null
  }
}

function shownResults(results: ReviewResults) {
  return results.undecided === 0 && !results.undecidedClaims
    ? results
    : {
        ...results,
        arms: results.arms.map(({ all, eligible, ...arm }) => ({
          ...arm,
          all: blinded(all),
          eligible: eligible && blinded(eligible)
        })),
        panels: results.panels.map(({ smaller, larger, ...panel }) => ({
          ...panel,
          smaller: { ...smaller, cleanFalsePositives: null },
          larger: { ...larger, cleanFalsePositives: null }
        }))
      }
}

export function readExperiment(
  datasets: Pick<Datasets, 'cases' | 'experiments' | 'partitions'>,
  store: ReviewStore,
  wanted: string,
  from: number,
  isWorking: (reviewId: string) => boolean
) {
  const experiment = store.get(wanted)
  const judged = judgeExperiment(datasets.experiments, store, experiment)
  const behavior = judgeBehavior(datasets.experiments, store, experiment)
  const { plan } = experiment
  // Before it is approved, these are the frozen cases that it would use.
  const inputs = experiment.experimentId
    ? judged.cases.map(({ inputDigest }) => inputDigest)
    : frozenMembers(datasets.partitions, plan.purpose).map(
        ({ caseKey, revision }) => datasets.cases.get(caseKey, revision).participantDigest
      )
  const eligible = new Set(judged.cases.filter((item) => item.eligible).map(({ taskId }) => taskId))
  const byTitle = [...judged.cases].sort(
    (a, b) => a.title.localeCompare(b.title) || b.label.localeCompare(a.label)
  )
  return {
    experiment: describeExperiment(datasets, store, experiment, isWorking),
    plan: {
      ...describePlan(plan),
      ...(plan.behavior && {
        behavior: describeRecords(plan.behavior, inputs, store.records(wanted))
      })
    },
    results: experiment.experimentId
      ? shownResults(reviewResults(experiment, judged, behavior))
      : null,
    // Totals of time leave these out.
    unknownTimes: unknownTimes(judged.reviews),
    addedTimes: plan.arms.map(({ id }) => {
      const own = judged.reviews.filter(({ taskId, armId }) => armId === id && eligible.has(taskId))
      return {
        armId: id,
        measured: own.filter(({ durationMs }) => durationMs !== null).length,
        missing: unknownTimes(own)
      }
    }),
    offset: from,
    pageSize: CASE_PAGE,
    caseCount: judged.cases.length,
    cases: byTitle.slice(from, from + CASE_PAGE).map((item) => ({
      taskId: item.taskId,
      title: item.title,
      label: item.label,
      eligible: item.eligible,
      // Not by reviewer, so that whoever decides doesn't learn whose finding it is.
      undecided: judged.groups.filter(
        ({ taskId, verdict }) => taskId === item.taskId && verdict === 'unresolved'
      ).length,
      arms: plan.arms.map(({ id }) => {
        const { recall, falseAlarms, completed, planned, incomplete, time, spend } = scoreArm(
          [item],
          judged.reviews.filter(({ taskId, armId }) => taskId === item.taskId && armId === id)
        )
        return {
          armId: id,
          recall,
          falseAlarms,
          completed,
          planned,
          incomplete,
          medianMs: time.medianMs,
          spend
        }
      })
    }))
  }
}

export function readReviewedCase(
  { experiments }: Pick<Datasets, 'experiments'>,
  store: ReviewStore,
  wanted: string,
  taskId: string,
  from: number
) {
  const experiment = store.get(wanted)
  const { cases, groups, reviews } = judgeExperiment(experiments, store, experiment)
  const found = cases.find((item) => item.taskId === taskId)
  if (!found) {
    throw new DatasetProblem('task_not_found')
  }
  const inputs = store.reviews(wanted).filter((review) => review.taskId === taskId)
  const about = groups.filter((group) => group.taskId === taskId)
  const claims = judgeBehavior(experiments, store, experiment)?.claims ?? []
  const isUndecided = [...about, ...claims.filter((claim) => claim.taskId === taskId)].some(
    ({ verdict }) => verdict === 'unresolved'
  )
  const caught = new Set(
    about.filter(({ verdict }) => verdict === 'defect').map(({ target }) => target)
  )
  return {
    taskId,
    armNames: Object.fromEntries(experiment.plan.arms.map(({ id, name }) => [id, name])),
    caseKey: found.caseKey,
    title: found.title,
    label: found.label,
    // One entry, unless something went wrong: every review reads the same commit.
    inputs: [...new Set(inputs.flatMap(({ input }) => input?.commit ?? []))],
    defects: found.knownDefects.slice(0, DEFECTS_SHOWN).map((defect) => ({
      ...defect,
      expected: clip(defect.expected),
      observed: clip(defect.observed),
      caught: caught.has(defect.id)
    })),
    reviews: reviews
      .filter((review) => review.taskId === taskId)
      .map(({ armId, repeat, outcome, reason, durationMs, spend, findings }) => ({
        armId,
        repeat,
        outcome,
        reason,
        durationMs,
        spend,
        findings: isUndecided ? null : findings.length
      }))
      .sort((a, b) => a.repeat - b.repeat || a.armId.localeCompare(b.armId)),
    findingCount: about.length,
    offset: from,
    pageSize: FINDING_PAGE,
    findings: about.slice(from, from + FINDING_PAGE).map(({ finding, reports, ...group }) => ({
      ...group,
      reports: group.verdict === 'unresolved' ? null : reports,
      ...shownFinding(finding)
    }))
  }
}

function shownFinding(finding: ReportedFinding) {
  return {
    ...finding,
    expected: clip(finding.expected),
    observed: clip(finding.observed),
    reproduction: clip(finding.reproduction)
  }
}

/** The next finding, or the next claim once every finding is decided. Neither says whose it is. */
export function readUndecided(
  { experiments }: Pick<Datasets, 'experiments'>,
  store: ReviewStore,
  wanted: string
) {
  const experiment = store.get(wanted)
  const judged = judgeExperiment(experiments, store, experiment)
  const behavior = judgeBehavior(experiments, store, experiment)
  const { remaining, next } = nextUndecided(experiment, judged)
  const claims = behavior && nextClaim(experiment, judged, behavior)
  return {
    remaining,
    next: next && {
      ...next,
      requirements: clip(next.requirements, REQUIREMENTS_SHOWN),
      defects: next.defects.slice(0, DEFECTS_SHOWN).map((defect) => ({
        ...defect,
        expected: clip(defect.expected),
        observed: clip(defect.observed)
      }))
    },
    ...(claims && {
      claims: {
        remaining: claims.remaining,
        next: claims.next && {
          ...claims.next,
          requirements: clip(claims.next.requirements, REQUIREMENTS_SHOWN),
          expected: claims.next.expected.map((change) => ({
            ...change,
            statement: clip(change.statement)
          }))
        }
      }
    })
  }
}
