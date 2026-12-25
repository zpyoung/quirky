import { DatasetProblem } from '../dataset/case-store'
import type { DatasetExperiments } from '../dataset/dataset-experiments'
import { newWorkspaceId, type EvaluationWorkspaces } from '../dataset/evaluation-workspaces'
import { contentDigest } from '../dataset/evaluation-case'
import type { FamilyPartitions } from '../dataset/family-partitions'
import { isolatedGit } from '../dataset/participant-repository'
import { budgetReached, planSubjects, randomOrder } from './review-plan'
import { checkRecords } from './record-checks'
import { parseReport } from './review-report'
import type {
  ReviewEnd,
  ReviewExperiment,
  ReviewInput,
  ReviewStore,
  StoredReport,
  StoredReview
} from './review-store'
import type { ReviewProgress, Reviewer } from './reviewer'
import { REPORT_FILE, reviewerBrief } from './reviewer-brief'

const MAX_REPORT = 256 * 1024
/** Nothing is wrong with the review, so it waits for its turn. */
const TRY_LATER = ['tests_running']

export type ReviewDatasets = {
  partitions: FamilyPartitions
  experiments: DatasetExperiments
  workspaces: EvaluationWorkspaces
}

/** Runs one approved experiment, a review at a time. Every step can be repeated after a crash. */
export class ReviewRuns {
  constructor(
    private readonly datasets: ReviewDatasets,
    private readonly store: ReviewStore,
    private readonly reviewerFor: (experiment: ReviewExperiment) => Reviewer,
    private readonly now: () => number = Date.now,
    /** For a test that runs the reviews in another order. */
    private readonly pick?: (below: number) => number
  ) {}

  /** The owner approves exactly the plan they were shown, with its budget. Then the order is set. */
  approve(reviewId: string, shownDigest: string, by: string): void {
    const { partitions, experiments } = this.datasets
    const experiment = this.store.get(reviewId)
    const { plan, planDigest, state } = experiment
    if (state !== 'planned') {
      throw new DatasetProblem(state === 'refused' ? 'arms_refused' : 'already_approved')
    }
    if (planDigest !== shownDigest) {
      throw new DatasetProblem('plan_changed')
    }
    const [freeze] = partitions.list()
    if (!freeze) {
      throw new DatasetProblem('no_freeze')
    }
    this.store.transaction(() => {
      const { experimentId } = experiments.register(
        freeze.freezeId,
        plan.purpose,
        planSubjects(experiment)
      )
      const tasks = experiments.evaluatorTasks(experimentId)
      if (tasks.some(({ body }) => !body?.participant.change)) {
        throw new DatasetProblem('nothing_to_review')
      }
      if (plan.behavior) {
        checkRecords(
          plan,
          this.store.records(reviewId),
          tasks.flatMap(({ body, ...task }) => (body ? [{ ...task, body }] : []))
        )
      }
      const order = randomOrder(
        tasks.map(({ taskId }) => taskId),
        plan,
        this.pick
      )
      // Running out halfway would leave the arms with different cases.
      if (order.length > plan.budget.maxReviews) {
        throw new DatasetProblem('budget_too_small', `${order.length} > ${plan.budget.maxReviews}`)
      }
      this.store.approve(reviewId, experimentId, order, by)
    })
  }

  /** Works while it may. `waiting` means that a reviewer is still at work. */
  async advance(
    reviewId: string,
    mayContinue: () => boolean
  ): Promise<'working' | 'waiting' | 'ended'> {
    do {
      const experiment = this.store.get(reviewId)
      if (experiment.state !== 'approved' || !experiment.experimentId) {
        return 'ended'
      }
      const step = await this.step(experiment, experiment.experimentId)
      if (step !== 'working') {
        return step
      }
    } while (mayContinue())
    return 'working'
  }

  async stop(reviewId: string, reason = 'by_owner'): Promise<void> {
    const experiment = this.store.get(reviewId)
    if (experiment.state !== 'approved' || !experiment.experimentId) {
      return
    }
    const active = this.store.reviews(reviewId).find(({ state }) => state === 'running')
    if (active) {
      await this.settle(experiment, experiment.experimentId, active, 'stopped')
    }
    this.store.end(reviewId, 'stopped', reason)
  }

  private async step(
    experiment: ReviewExperiment,
    experimentId: string
  ): Promise<'working' | 'waiting' | 'ended'> {
    const { reviewId, plan } = experiment
    if (this.datasets.experiments.get(experimentId).unreplayableReason) {
      await this.stop(reviewId, 'case_erased')
      return 'ended'
    }
    const reviews = this.store.reviews(reviewId)
    const interrupted = reviews.find(({ state }) => state === 'opening')
    if (interrupted) {
      await this.datasets.workspaces.close(interrupted.workspaceId ?? '')
      this.store.unopened(reviewId, interrupted.position)
      return 'working'
    }
    const running = reviews.find(({ state }) => state === 'running')
    if (running) {
      return this.settle(experiment, experimentId, running)
    }
    const next = reviews.find(({ state }) => state === 'planned')
    if (!next) {
      this.store.end(reviewId, 'finished')
      return 'ended'
    }
    const started = reviews.filter(({ ran }) => ran)
    const reached = budgetReached(plan, {
      started: started.length,
      spends: started.map(({ spend }) => spend)
    })
    if (reached) {
      this.store.end(reviewId, 'stopped', `budget_${reached}`)
      return 'ended'
    }
    await this.start(experiment, experimentId, next, reviews)
    return 'working'
  }

  private async start(
    experiment: ReviewExperiment,
    experimentId: string,
    review: StoredReview,
    reviews: readonly StoredReview[]
  ): Promise<void> {
    const { experiments, workspaces } = this.datasets
    const { reviewId, plan } = experiment
    const { position, taskId } = review
    const task = this.task(experimentId, taskId)
    const workspaceId = newWorkspaceId()
    this.store.opening(reviewId, position, workspaceId)
    let hostWorkspaceId: string | null
    let input: ReviewInput
    try {
      const opened = await experiments.openWorkspace(experimentId, taskId, workspaceId)
      hostWorkspaceId = opened.hostWorkspaceId
      const commit = await isolatedGit(['rev-parse', 'HEAD'], { cwd: opened.path })
      const brief = this.brief(experiment, experimentId, review)
      if ('problem' in brief) {
        throw new DatasetProblem(brief.problem)
      }
      input = {
        digest: task.inputDigest,
        commit: commit.trim(),
        ...(plan.behavior && { brief: contentDigest(brief.text) })
      }
      const earlier = reviews.find((other) => other.taskId === taskId && other.input)?.input
      if (earlier && (earlier.digest !== input.digest || earlier.commit !== input.commit)) {
        throw new DatasetProblem('input_differs')
      }
      const startedAt = this.now()
      this.store.running(reviewId, position, {
        input,
        isPublic: task.isPublic,
        hostWorkspaceId,
        startedAt,
        deadlineAt: startedAt + plan.budget.minutesPerReview * 60_000
      })
    } catch (error) {
      await workspaces.close(workspaceId)
      if (error instanceof DatasetProblem && !TRY_LATER.includes(error.reason)) {
        this.store.finish(reviewId, position, notRun(error.reason), task.isPublic)
        return
      }
      this.store.unopened(reviewId, position)
      throw error
    }
    await this.launch(experiment, experimentId, { ...review, input, workspaceId, hostWorkspaceId })
  }

  /** The instructions. Without its record the second reviewer gets none, not those of the first. */
  private brief(
    { reviewId, plan }: ReviewExperiment,
    experimentId: string,
    { taskId, armId }: StoredReview
  ): { text: string } | { problem: string } {
    const arm = plan.arms.find(({ id }) => id === armId)
    const task = this.datasets.experiments
      .tasks(experimentId)
      .find((item) => item.taskId === taskId)
    if (!arm || !task) {
      throw new DatasetProblem('task_not_found')
    }
    if (!plan.behavior) {
      return { text: reviewerBrief(task, arm) }
    }
    const { inputDigest } = this.task(experimentId, taskId)
    const record = arm.evidence ? this.store.records(reviewId).get(inputDigest)?.answer : null
    return record === undefined
      ? { problem: 'records_missing' }
      : { text: reviewerBrief(task, arm, { record }) }
  }

  /** Repeats safely: the operation ID makes a second request return the first session. */
  private async launch(
    experiment: ReviewExperiment,
    experimentId: string,
    review: StoredReview
  ): Promise<string | null> {
    const { workspaces } = this.datasets
    const { reviewId, plan } = experiment
    const { position, repeat, taskId, hostWorkspaceId } = review
    const workspaceId = review.workspaceId ?? ''
    const arm = plan.arms.find(({ id }) => id === review.armId)
    const directory = workspaces.directory(workspaceId)
    if (!arm || !directory) {
      throw new DatasetProblem('task_not_found')
    }
    const { inputDigest, isPublic } = this.task(experimentId, taskId)
    const brief = this.brief(experiment, experimentId, review)
    const planned = review.input?.brief
    const isSame = 'text' in brief && (!planned || contentDigest(brief.text) === planned)
    if (!isSame) {
      const reason = 'problem' in brief ? brief.problem : 'input_differs'
      // A crash may have hidden that it was started.
      this.store.finish(reviewId, position, { ...notRun(reason), ran: true }, isPublic)
      await workspaces.close(workspaceId)
      return null
    }
    const reviewer = this.reviewerFor(experiment)
    const operationId = operationOf(reviewId, position)
    const started = await reviewer.start({
      operationId,
      arm,
      repeat,
      inputDigest,
      brief: brief.text,
      directory,
      hostWorkspaceId
    })
    if ('sessionId' in started) {
      this.store.started(reviewId, position, started.sessionId)
      if (!started.problem) {
        return started.sessionId
      }
    }
    const end =
      'refused' in started
        ? notRun(started.refused)
        : {
            ...notRun(started.problem),
            ran: true,
            ...(await reviewer.stop(started.sessionId, operationId))
          }
    this.store.finish(reviewId, position, end, isPublic)
    await workspaces.close(workspaceId)
    return null
  }

  private async settle(
    experiment: ReviewExperiment,
    experimentId: string,
    review: StoredReview,
    cutShort: string | null = null
  ): Promise<'working' | 'waiting'> {
    const { workspaces } = this.datasets
    const { reviewId, plan } = experiment
    const { position, taskId } = review
    const reviewer = this.reviewerFor(experiment)
    const startedAt = review.startedAt ?? this.now()
    const elapsed = this.now() - startedAt
    const isOverdue = this.now() >= (review.deadlineAt ?? 0)
    const { body, isPublic } = this.task(experimentId, taskId)
    const directory = workspaces.directory(review.workspaceId ?? '')
    if (!directory && !cutShort && plan.runner.kind === 'recorded') {
      // Nobody was at work while the app was closed, so its time can't have run out.
      await workspaces.close(review.workspaceId ?? '')
      this.store.unopened(reviewId, position)
      return 'working'
    }
    const canLaunch = directory !== null && body !== null
    const mustEnd = isOverdue || cutShort !== null
    let sessionId = review.sessionId
    if (!sessionId && canLaunch) {
      try {
        sessionId = await this.launch(experiment, experimentId, review)
      } catch (error) {
        // A host that keeps failing must not hold the workspace, and so every test, forever.
        if (!mustEnd) {
          throw error
        }
      }
      if (!sessionId && !mustEnd) {
        return 'working'
      }
    }
    let progress: ReviewProgress = { state: 'running' }
    if (!directory) {
      const reason = isOverdue ? 'timed_out' : 'workspace_lost'
      progress = { state: 'incomplete', reason, durationMs: elapsed }
    } else if (sessionId && !cutShort) {
      progress = await reviewer.poll(sessionId, { directory, startedAt })
    }
    if (progress.state === 'running' && !mustEnd) {
      return 'waiting'
    }
    // Before anything is read or deleted, so the agent can't write in between.
    const used = sessionId
      ? await reviewer.stop(sessionId, operationOf(reviewId, position))
      : { spend: null, tokens: null }
    const durationMs = progress.state === 'running' ? elapsed : progress.durationMs
    const end: ReviewEnd = {
      state: 'incomplete',
      reason: null,
      ran: true,
      report: null,
      durationMs,
      ...used
    }
    if (progress.state === 'incomplete') {
      end.reason = progress.reason
    } else if (
      progress.state === 'running' ||
      progress.durationMs > plan.budget.minutesPerReview * 60_000
    ) {
      end.reason = cutShort ?? 'timed_out'
    } else {
      end.report = await this.readReport(experimentId, review, plan.behavior !== undefined)
      const usable = end.report && 'findings' in end.report
      end.reason = usable ? null : end.report ? 'unusable_report' : 'no_report'
      end.state = usable ? 'completed' : 'incomplete'
    }
    this.store.transaction(() => {
      // Its case may have been erased while the reviewer was being stopped.
      const isErased = this.task(experimentId, taskId).body === null
      const kept: ReviewEnd = isErased
        ? { ...end, state: 'incomplete', reason: cutShort ?? 'erased', report: null }
        : end
      this.store.finish(reviewId, position, kept, isPublic)
    })
    await workspaces.close(review.workspaceId ?? '')
    return 'working'
  }

  private async readReport(
    experimentId: string,
    { taskId, workspaceId }: StoredReview,
    asksForClaims: boolean
  ): Promise<StoredReport | null> {
    const { experiments, workspaces } = this.datasets
    const text = await workspaces.readLeftFile(workspaceId ?? '', REPORT_FILE, MAX_REPORT)
    if (text === null) {
      return null
    }
    const report = parseReport(text, asksForClaims)
    if ('problem' in report) {
      return report
    }
    const { findings, claims } = report
    const places = findings.flatMap((finding) => [finding, ...finding.evidence])
    const lines = await experiments.givenLines(
      experimentId,
      taskId,
      workspaceId ?? '',
      [...places, ...(claims ?? [])].map(({ path }) => path)
    )
    const exists = ({ path, line }: { path: string; line: number | null }) =>
      (lines.get(path) ?? 0) >= (line ?? 1)
    return {
      findings: findings.map((finding) => ({
        ...finding,
        located: [finding, ...finding.evidence].every(exists)
      })),
      ...(claims && { claims: claims.map((claim) => ({ ...claim, located: exists(claim) })) })
    }
  }

  private task(experimentId: string, taskId: string) {
    const found = this.datasets.experiments
      .evaluatorTasks(experimentId)
      .find((task) => task.taskId === taskId)
    if (!found) {
      throw new DatasetProblem('task_not_found')
    }
    return found
  }
}

const operationOf = (reviewId: string, position: number) => `${reviewId}:${position}`
const notRun = (reason: string | null): ReviewEnd => ({
  state: 'incomplete',
  reason,
  ran: false,
  report: null,
  durationMs: null,
  spend: null,
  tokens: null
})
