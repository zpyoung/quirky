import { DatasetProblem } from '../dataset/case-store'
import type { DatasetExperiments } from '../dataset/dataset-experiments'
import { contentDigest, type CaseBehavior, type CaseFacts } from '../dataset/evaluation-case'
import { groupFindings, type KnownDefect, type ReportedFinding } from './finding-groups'
import type { ReviewPlan } from './review-plan'
import type { FindingRuling, ReviewExperiment, ReviewStore, StoredReview } from './review-store'
import type { Judged, ScoredCase, ScoredReview } from './review-scoring'

export type JudgedGroup = {
  groupId: string
  taskId: string
  /** The first report of it. */
  finding: ReportedFinding
  /** Who made the match: a rule, a person, or nobody yet. */
  decidedBy: 'rule' | 'person' | null
  verdict: Judged['verdict']
  target: string
  /** Every review that reported it, once for each time it did. */
  reports: { armId: string; repeat: number }[]
}
export type JudgedCase = ScoredCase & {
  caseKey: string
  title: string
  family: string
  isPublic: boolean
  /** Null once the case is erased. */
  requirements: string | null
  knownDefects: (KnownDefect & { isRuled: boolean })[]
  eligible: boolean
  /** The digest of what every reviewer got, which also finds its behaviour record. */
  inputDigest: string
  /** Null when nobody described its behaviour, or once it is erased. */
  behavior: CaseBehavior | null
  /** How its known defects were confirmed. */
  confirmation: DefectConfirmation
  isErased: boolean
}
/** None of them says that users ever met the defect. */
export type DefectConfirmation = 'reproduced' | 'later-fix' | 'unknown'
export type JudgedExperiment = {
  cases: JudgedCase[]
  reviews: ScoredReview[]
  groups: JudgedGroup[]
}

function confirmationOf({ provenance }: CaseFacts): DefectConfirmation {
  const pulls = provenance.sources.filter(({ kind }) => kind === 'pull-request')
  switch (provenance.confirmation?.method) {
    case 'reproduction':
      return 'reproduced'
    case 'git-history':
      return pulls.length > 0 && pulls.every(({ state }) => state === 'merged')
        ? 'later-fix'
        : 'unknown'
    default:
      return 'unknown'
  }
}

/** In the order of the plan, so that grouping can't depend on who happened to go first. */
export function inComparisonOrder(
  { arms }: Pick<ReviewPlan, 'arms'>,
  reviews: readonly StoredReview[]
): StoredReview[] {
  const place = ({ armId }: StoredReview) => arms.findIndex(({ id }) => id === armId)
  return [...reviews].sort((a, b) => place(a) - place(b) || a.repeat - b.repeat)
}

function scoredReview(review: StoredReview, findings: Judged[]): ScoredReview {
  const { taskId, armId, repeat, state, report, ran, durationMs, spend, tokens } = review
  // Without its report nobody can say what it found, and that isn't a clean pass.
  const isErased = state === 'completed' && !(report && 'findings' in report)
  const outcome = isErased || (state === 'incomplete' && ran) ? 'incomplete' : 'not-run'
  return {
    taskId,
    armId,
    repeat,
    outcome: state === 'completed' && !isErased ? 'completed' : outcome,
    reason: isErased ? 'erased' : review.reason,
    ran,
    findings,
    durationMs,
    spend,
    tokens
  }
}

function decide(
  groupId: string,
  defectId: string | null,
  ruling: FindingRuling | undefined
): Pick<JudgedGroup, 'verdict' | 'target' | 'decidedBy'> {
  if (defectId !== null) {
    return { verdict: 'defect', target: defectId, decidedBy: 'rule' }
  }
  if (!ruling) {
    return { verdict: 'unresolved', target: groupId, decidedBy: null }
  }
  return ruling.verdict === 'false-alarm'
    ? { verdict: 'false-alarm', target: groupId, decidedBy: 'person' }
    : {
        verdict: 'defect',
        target: ruling.verdict === 'defect' ? ruling.defectId : groupId,
        decidedBy: 'person'
      }
}

/** Matches what was reported to what is confirmed, for evaluators. It names cases. */
export function judgeExperiment(
  experiments: DatasetExperiments,
  store: ReviewStore,
  { reviewId, plan, experimentId }: ReviewExperiment
): JudgedExperiment {
  if (!experimentId) {
    return { cases: [], reviews: [], groups: [] }
  }
  const reviews = store.reviews(reviewId)
  const rulings = new Map(
    store
      .rulings(reviewId)
      .flatMap((ruling) => (ruling.verdict === 'claim' ? [] : [[ruling.groupId, ruling] as const]))
  )
  // Only new plans, because the decisions on older ones name groups made in the order they ran.
  const ordered = plan.behavior ? inComparisonOrder(plan, reviews) : reviews
  const judged = new Map<number, Judged[]>(reviews.map(({ position }) => [position, []]))
  const groups: JudgedGroup[] = []
  const cases = experiments.evaluatorTasks(experimentId).map((task): JudgedCase => {
    const { taskId, facts, body } = task
    const known = body?.answers.defects ?? []
    const reported = ordered
      .filter((review) => review.taskId === taskId && review.state === 'completed')
      .flatMap(({ report, ...review }) =>
        report && 'findings' in report
          ? report.findings.map((finding, index) => ({ review, index, finding }))
          : []
      )
    const added: KnownDefect[] = []
    for (const { members, defectId } of groupFindings(
      reported.map(({ finding }) => finding),
      known,
      plan.rubric
    )) {
      const found = members.flatMap((member) => reported[member] ?? [])
      const [first] = found
      if (!first) {
        continue
      }
      // Later reviews only add members, so the first one names the group for good.
      const groupId = contentDigest([reviewId, first.review.position, first.index]).slice(0, 32)
      const ruling = rulings.get(groupId)
      const decision = decide(groupId, defectId, ruling)
      if (ruling?.verdict === 'new-defect' && decision.target === groupId) {
        added.push({ ...first.finding, id: groupId })
      }
      groups.push({
        groupId,
        taskId,
        finding: first.finding,
        ...decision,
        reports: found.map(({ review }) => ({ armId: review.armId, repeat: review.repeat }))
      })
      for (const { review, finding } of found) {
        judged.get(review.position)?.push({
          verdict: decision.verdict,
          target: decision.target,
          severity: finding.severity
        })
      }
    }
    return {
      taskId,
      caseKey: task.caseKey,
      title: facts.title,
      family: facts.family,
      label: facts.label,
      taskClass: facts.taskClass,
      risk: facts.risk,
      isPublic: task.isPublic,
      requirements: body?.participant.requirements ?? null,
      eligible: plan.eligible?.families.includes(facts.family) ?? true,
      inputDigest: task.inputDigest,
      behavior: body?.answers.behavior ?? null,
      confirmation: confirmationOf(facts),
      isErased: body === null,
      defects: [
        ...known.map(({ id, severity }) => ({ id, severity, known: true })),
        ...added.map(({ id, severity }) => ({ id, severity, known: false }))
      ],
      knownDefects: [
        ...known.map((defect) => ({ ...defect, isRuled: false })),
        ...added.map((defect) => ({ ...defect, isRuled: true }))
      ]
    }
  })
  return {
    cases,
    groups,
    reviews: reviews.map((review) => scoredReview(review, judged.get(review.position) ?? []))
  }
}

export const hasEnded = ({ state }: ReviewExperiment) => state === 'finished' || state === 'stopped'

/**
 * The next finding that no rule could place. It says nothing about who reported it or how often, so
 * that can't sway the decision.
 */
export function nextUndecided(experiment: ReviewExperiment, { cases, groups }: JudgedExperiment) {
  // While reviews run, a decision could still favour the reviewer that goes next.
  const open = hasEnded(experiment)
    ? groups
        .filter(({ verdict }) => verdict === 'unresolved')
        .sort((a, b) => a.groupId.localeCompare(b.groupId))
    : []
  const [next] = open
  const about = cases.find(({ taskId }) => taskId === next?.taskId)
  return {
    remaining: open.length,
    next:
      next && about
        ? {
            groupId: next.groupId,
            caseKey: about.caseKey,
            requirements: about.requirements,
            finding: next.finding,
            defects: about.knownDefects
          }
        : null
  }
}

/** Saves one decision. It can't be changed, because later results build on it. */
export function decideFinding(
  store: ReviewStore,
  experiment: ReviewExperiment,
  judged: JudgedExperiment,
  groupId: string,
  ruling: FindingRuling,
  by: string
): void {
  const { reviewId, experimentId } = experiment
  const group = judged.groups.find((item) => item.groupId === groupId)
  const about = judged.cases.find(({ taskId }) => taskId === group?.taskId)
  if (!experimentId || !group || !about) {
    throw new DatasetProblem('finding_not_found')
  }
  if (!hasEnded(experiment)) {
    throw new DatasetProblem('reviews_running')
  }
  if (group.verdict !== 'unresolved') {
    throw new DatasetProblem('already_decided')
  }
  if (ruling.verdict === 'defect' && !about.defects.some(({ id }) => id === ruling.defectId)) {
    throw new DatasetProblem('defect_not_found')
  }
  const { taskId, isPublic } = about
  store.rule({ reviewId, experimentId }, { groupId, taskId, isPublic }, ruling, by)
}
