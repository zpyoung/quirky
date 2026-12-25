import { DatasetProblem } from '../dataset/case-store'
import type { DatasetExperiments } from '../dataset/dataset-experiments'
import { newWorkspaceId, type EvaluationWorkspaces } from '../dataset/evaluation-workspaces'
import { contentDigest } from '../dataset/evaluation-case'
import type { FamilyPartitions } from '../dataset/family-partitions'
import { isolatedGit } from '../dataset/participant-repository'
import {
  budgetReached,
  planSubjects,
  randomOrder,
  reviewSpendLimit,
  type ReviewPlan
} from './review-plan'
import { checkRecords } from './record-checks'
import { incompleteOutcome, reviewOutcome } from './review-outcome'
import type {
  ReviewEnd,
  ReviewExperiment,
  ReviewInput,
  ReviewStore,
  StoredReview
} from './review-store'
import type { ReviewProgress, Reviewer } from './reviewer'
import { CHANGE_FILE, MAX_PROMPT, reviewerBrief, sharedBrief } from './reviewer-brief'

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
      } else if (startsAgents(plan)) {
        for (const { body } of tasks) {
          const long = plan.arms.find(
            (arm) => body && reviewerBrief(body.participant, arm).length > MAX_PROMPT
          )
          if (long) {
            throw new DatasetProblem('reviewer_brief_too_long', long.id)
          }
        }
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

  /**
   * Starts nothing more. `waiting` means that a reviewer may still be at work: then the comparison
   * ends in a later pass, once that one has.
   */
  async stop(reviewId: string, reason = 'by_owner'): Promise<'waiting' | 'ended'> {
    this.store.requestStop(reviewId, reason)
    const experiment = this.store.get(reviewId)
    if (experiment.state !== 'approved' || !experiment.experimentId) {
      return 'ended'
    }
    const active = this.store.reviews(reviewId).find(({ state }) => state === 'running')
    if (active) {
      const step = await this.settle(experiment, experiment.experimentId, active, 'stopped')
      if (step === 'waiting') {
        return 'waiting'
      }
    }
    this.store.end(reviewId, 'stopped', experiment.stopReason)
    return 'ended'
  }

  private async step(
    experiment: ReviewExperiment,
    experimentId: string
  ): Promise<'working' | 'waiting' | 'ended'> {
    const { reviewId, plan } = experiment
    if (experiment.stopReason) {
      return this.stop(reviewId)
    }
    if (this.datasets.experiments.get(experimentId).unreplayableReason) {
      return this.stop(reviewId, 'case_erased')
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
    return this.start(experiment, experimentId, next, reviews)
  }

  private async start(
    experiment: ReviewExperiment,
    experimentId: string,
    review: StoredReview,
    reviews: readonly StoredReview[]
  ): Promise<'working' | 'waiting'> {
    const { experiments, workspaces } = this.datasets
    const { reviewId, plan } = experiment
    const { position, taskId } = review
    const task = this.task(experimentId, taskId)
    const workspaceId = newWorkspaceId()
    this.store.opening(reviewId, position, workspaceId)
    const isLive = startsAgents(plan)
    const startedAt = this.now()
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
      const asksForClaims = plan.behavior !== undefined
      input = {
        digest: task.inputDigest,
        commit: commit.trim(),
        ...(isLive && {
          material: await this.addMaterial(experimentId, taskId, workspaceId, asksForClaims)
        }),
        ...(plan.behavior && { brief: contentDigest(brief.text) })
      }
      const earlier = reviews.find((other) => other.taskId === taskId && other.input)?.input
      if (earlier && INPUT_PARTS.some((part) => earlier[part] !== input[part])) {
        throw new DatasetProblem('input_differs')
      }
      if (this.store.get(reviewId).stopReason) {
        await workspaces.close(workspaceId)
        this.store.unopened(reviewId, position)
        return 'working'
      }
      this.store.running(reviewId, position, {
        input,
        isPublic: task.isPublic,
        hostWorkspaceId,
        startedAt,
        // An agent whose start nobody confirms may have started late, and then has its full time.
        deadlineAt: startedAt + timeLimit(plan) * (isLive ? 2 : 1)
      })
    } catch (error) {
      await workspaces.close(workspaceId)
      if (error instanceof DatasetProblem && !TRY_LATER.includes(error.reason)) {
        this.store.finish(reviewId, position, notRun(error.reason), task.isPublic)
        if (isLive && error.reason === 'workspace_refused') {
          this.store.end(reviewId, 'stopped', error.reason)
        }
        return 'working'
      }
      this.store.unopened(reviewId, position)
      throw error
    }
    const opened = { ...review, input, workspaceId, hostWorkspaceId, startedAt }
    const launched = await this.launch(experiment, experimentId, opened, false)
    return launched === 'unknown' ? 'waiting' : 'working'
  }

  /** The same for every reviewer of a case. Made before an agent exists that could change it. */
  private async addMaterial(
    experimentId: string,
    taskId: string,
    workspaceId: string,
    asksForClaims: boolean
  ): Promise<string> {
    const change = await this.datasets.workspaces.writeChange(workspaceId, CHANGE_FILE)
    if (!change) {
      throw new DatasetProblem('nothing_to_review')
    }
    const task = this.participantTask(experimentId, taskId)
    return contentDigest([change, sharedBrief(task, asksForClaims)])
  }

  /** The instructions. Without its record the second reviewer gets none, not those of the first. */
  private brief(
    { reviewId, plan }: ReviewExperiment,
    experimentId: string,
    review: StoredReview
  ): { text: string } | { problem: string } {
    const arm = armOf(plan, review)
    const task = this.participantTask(experimentId, review.taskId)
    if (!plan.behavior) {
      return { text: reviewerBrief(task, arm) }
    }
    const { inputDigest } = this.task(experimentId, review.taskId)
    const record = arm.evidence ? this.store.records(reviewId).get(inputDigest)?.answer : null
    return record === undefined
      ? { problem: 'records_missing' }
      : { text: reviewerBrief(task, arm, { record }) }
  }

  /** Repeats safely: the operation ID makes a second request return the first session. */
  private async launch(
    experiment: ReviewExperiment,
    experimentId: string,
    review: StoredReview,
    isRepeat: boolean
  ): Promise<'started' | 'ended' | 'unknown'> {
    const { workspaces } = this.datasets
    const { reviewId, plan } = experiment
    const { position, repeat, taskId, hostWorkspaceId } = review
    const workspaceId = review.workspaceId ?? ''
    const arm = armOf(plan, review)
    const directory = workspaces.directory(workspaceId)
    if (!directory) {
      throw new DatasetProblem('task_not_found')
    }
    const { inputDigest, isPublic } = this.task(experimentId, taskId)
    const brief = this.brief(experiment, experimentId, review)
    const planned = review.input?.brief
    const isSame = 'text' in brief && (!planned || contentDigest(brief.text) === planned)
    const isLive = startsAgents(plan)
    if (!isSame && isLive && isRepeat) {
      // The first request may have started an agent, which still needs its folder.
      return 'unknown'
    }
    if (!isSame) {
      const reason = 'problem' in brief ? brief.problem : 'input_differs'
      // A crash may have hidden that it was started.
      this.store.finish(reviewId, position, { ...notRun(reason), ran: true }, isPublic)
      await workspaces.close(workspaceId)
      return 'ended'
    }
    const reviewer = this.reviewerFor(experiment)
    const operationId = operationOf(reviewId, position)
    const { maxSpend, maxReviews } = plan.budget
    const started = await reviewer.start({
      operationId,
      arm,
      repeat,
      inputDigest,
      brief: brief.text,
      directory,
      hostWorkspaceId,
      limits: {
        activeMs: timeLimit(plan),
        costMicros: maxSpend && Number(reviewSpendLimit(maxSpend.micros, maxReviews))
      }
    })
    // The first request may have started an agent, and a refused repeat says nothing about it.
    if ('isUnknown' in started || ('refused' in started && isLive && isRepeat)) {
      return 'unknown'
    }
    if ('refused' in started) {
      this.store.finish(reviewId, position, notRun(started.refused), isPublic)
      await workspaces.close(workspaceId)
      if (isLive) {
        // The next one would be refused too, and leave the reviewers with different cases.
        this.store.end(reviewId, 'stopped', started.refused)
      }
      return 'ended'
    }
    const { sessionId, problem } = started
    const startedAt = started.startedAt ?? review.startedAt ?? this.now()
    const deadlineAt = startedAt + timeLimit(plan)
    this.store.started(reviewId, position, { sessionId, startedAt, deadlineAt })
    if (!problem) {
      return 'started'
    }
    const stopped = await attempt(() => reviewer.stop(sessionId, operationId))
    if (!stopped) {
      return 'started'
    }
    const end = { ...notRun(problem), ran: true, ...stopped.answer }
    this.store.finish(reviewId, position, end, isPublic)
    await workspaces.close(workspaceId)
    return 'ended'
  }

  /** Ends a review that is over, or waits. Its folder stays while an agent may still be in it. */
  private async settle(
    experiment: ReviewExperiment,
    experimentId: string,
    review: StoredReview,
    cutShort: string | null = null
  ): Promise<'working' | 'waiting'> {
    const { workspaces } = this.datasets
    const { reviewId, plan } = experiment
    const { position, taskId, sessionId } = review
    const now = this.now()
    const startedAt = review.startedAt ?? now
    const deadlineAt = review.deadlineAt ?? 0
    const { body, isPublic } = this.task(experimentId, taskId)
    const directory = workspaces.directory(review.workspaceId ?? '')
    const isLive = startsAgents(plan)
    if (!directory && !cutShort && !isLive) {
      // Nobody was at work while the app was closed, so its time can't have run out.
      await workspaces.close(review.workspaceId ?? '')
      this.store.unopened(reviewId, position)
      return 'working'
    }
    // A late repeat could start an agent that outlives its folder. One after a stop could start a new one.
    const mayLaunch = cutShort === null && (!isLive || now < startedAt + timeLimit(plan))
    if (!sessionId && directory && body && mayLaunch) {
      const launched = await this.launch(experiment, experimentId, review, true)
      return launched === 'unknown' ? 'waiting' : 'working'
    }
    // An agent may still be at work when its folder is gone, so only its time ends the wait.
    const mustRelease =
      workspaces.reviewerHasLeft(review.workspaceId ?? '') || (!directory && !isLive)
    if (!sessionId) {
      if (!mustRelease && isLive) {
        return 'waiting'
      }
      const reason = isLive ? 'launch_unknown' : cutShort
      this.store.finish(reviewId, position, { ...notRun(reason), ran: isLive }, isPublic)
      await workspaces.close(review.workspaceId ?? '')
      return 'working'
    }
    const reviewer = this.reviewerFor(experiment)
    const isOverdue = now >= deadlineAt
    const looked = cutShort
      ? { answer: { state: 'running' } as const }
      : await attempt(() =>
          reviewer.poll(sessionId, {
            operationId: operationOf(reviewId, position),
            arm: armOf(plan, review),
            directory,
            isLastLook: isOverdue || !directory
          })
        )
    const progress: ReviewProgress | undefined = looked?.answer
    const mustEnd = isOverdue || cutShort !== null || !directory
    if (progress?.state === 'running' && !mustEnd) {
      return 'waiting'
    }
    // Before anything is read or deleted, so the agent can't write in between.
    const stopped =
      progress || mustRelease || !directory
        ? await attempt(() => reviewer.stop(sessionId, operationOf(reviewId, position)))
        : null
    if (!stopped && !mustRelease) {
      return 'waiting'
    }
    const outcome = await attempt(() =>
      reviewOutcome(workspaces, review, progress, {
        cutShort,
        isOverdue,
        hasFolder: directory !== null,
        elapsedMs: now - startedAt,
        limitMs: timeLimit(plan),
        asksForClaims: plan.behavior !== undefined
      })
    )
    if (!outcome && !mustRelease) {
      return 'waiting'
    }
    const end: ReviewEnd = {
      ...(outcome?.answer ?? incompleteOutcome('unverifiable', null)),
      ran: true,
      ...(stopped?.answer ?? { spend: null, tokens: null })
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

  private task(experimentId: string, taskId: string) {
    const found = this.datasets.experiments
      .evaluatorTasks(experimentId)
      .find((task) => task.taskId === taskId)
    if (!found) {
      throw new DatasetProblem('task_not_found')
    }
    return found
  }

  private participantTask(experimentId: string, taskId: string) {
    const { body } = this.task(experimentId, taskId)
    if (!body) {
      throw new DatasetProblem('case_withdrawn')
    }
    return body.participant
  }
}

const INPUT_PARTS = ['digest', 'commit', 'material'] as const
const startsAgents = ({ runner }: ReviewPlan) => runner.kind === 'sessions'
const timeLimit = ({ budget }: ReviewPlan) => budget.minutesPerReview * 60_000

function armOf({ arms }: ReviewPlan, { armId }: StoredReview) {
  const found = arms.find(({ id }) => id === armId)
  if (!found) {
    throw new DatasetProblem('task_not_found')
  }
  return found
}

/** Null when the host didn't answer. The next pass asks again. */
async function attempt<T>(ask: () => Promise<T>): Promise<{ answer: T } | null> {
  try {
    return { answer: await ask() }
  } catch (error) {
    console.error('Could not finish a step of a review', error)
    return null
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
