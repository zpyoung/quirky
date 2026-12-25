import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { DatasetProblem, type CaseStore } from './case-store'
import type { RevisionRef } from '../evidence/evidence-records'
import { countEarlierComparisons } from './earlier-comparisons'
import type { CaseChange, ParticipantInputs } from './evaluation-case'
import type { EvaluationWorkspaces } from './evaluation-workspaces'
import { datasetDigest, experimentDataset } from './experiment-basis'
import type { FamilyPartitions, Freeze, Partition } from './family-partitions'
import { runHiddenTests, type TestOutcome } from './hidden-test-run'
import type { RepositoryBases } from './participant-repository'
import type { EvaluatorVault } from './evaluator-vault'

/**
 * `search` tries ideas on development cases. `shortlist` compares a fixed list of candidates on
 * validation cases. `qualification` tests one candidate on the holdout.
 */
export const EXPERIMENT_PARTITIONS = {
  search: 'development',
  shortlist: 'validation',
  qualification: 'holdout'
} as const satisfies Record<string, Partition>
export type ExperimentPurpose = keyof typeof EXPERIMENT_PARTITIONS

const experimentRow = z.object({
  experiment_id: z.string(),
  freeze_id: z.string(),
  purpose: z.enum(['search', 'shortlist', 'qualification']),
  subjects_json: z.string().transform((text) => z.array(z.string()).parse(JSON.parse(text))),
  unreplayable_reason: z.string().nullable(),
  at: z.number()
})
const taskRow = z.object({
  task_id: z.string(),
  case_key: z.string(),
  revision: z.number(),
  digest: z.string()
})
const outcomeSchema = z.enum(['passed', 'failed', 'unavailable'])
const resultRow = z.object({
  task_id: z.string(),
  subject: z.string(),
  attempt: z.number(),
  outcome: z.string(),
  detail: z.string().nullable(),
  at: z.number()
})

/**
 * What a participant is told, under a name that says nothing about the case. The base and change
 * come only as a workspace, because a commit ID would lead to the upstream fix.
 */
export type ParticipantTask = { taskId: string } & Pick<
  ParticipantInputs,
  'requirements' | 'environment'
>
export type Experiment = {
  experimentId: string
  freezeId: string
  purpose: ExperimentPurpose
  subjects: string[]
  /** Set when a case it needs was withdrawn or redacted, so it can't be repeated. */
  unreplayableReason: string | null
  at: number
}
export type SearchFeedback = {
  tasks: {
    taskId: string
    attempt: number
    outcome: TestOutcome['outcome']
    failedChecks: string[]
  }[]
  passed: number
  failed: number
  /** No result. Never read it as a pass or a failure. */
  unavailable: number
}

/** Two calls for one attempt share these tests. A worker that starts again has none running. */
const running = new Map<string, Promise<void>>()

export function forgetRunningTests(): void {
  running.clear()
}

export class DatasetExperiments {
  constructor(
    private readonly cases: CaseStore,
    private readonly partitions: FamilyPartitions,
    private readonly vault: EvaluatorVault,
    private readonly workspaces: EvaluationWorkspaces,
    private readonly repositories: RepositoryBases
  ) {}

  /**
   * Records what will be compared, and on which cases, before anything runs. A baseline is measured
   * beside the candidates without being one. It is stored last, so the candidate stays first.
   */
  register(
    freezeId: string,
    purpose: ExperimentPurpose,
    subjects: readonly string[],
    baseline: string | null = null
  ): Experiment {
    const { store, projectKey } = this.cases
    return store.transaction(() => {
      const freeze = this.partitions.get(freezeId)
      // A newer freeze may have given a search what this one still protects.
      if (this.partitions.list()[0]?.freezeId !== freezeId) {
        throw new DatasetProblem('freeze_superseded')
      }
      const candidates = [...new Set(subjects)].filter((subject) => subject !== baseline)
      if (candidates.length === 0) {
        throw new DatasetProblem('no_candidates')
      }
      const chosen = baseline === null ? candidates : [...candidates, baseline]
      this.assertAllowed(freeze, purpose, chosen, candidates.length)
      const members = freeze.members.filter(
        ({ partition }) => partition === EXPERIMENT_PARTITIONS[purpose]
      )
      if (members.length === 0) {
        throw new DatasetProblem('partition_empty')
      }
      if (purpose === 'search') {
        this.retireInformedCases()
      }
      const experimentId = `experiment-${randomUUID()}`
      store.db
        .prepare(
          `INSERT INTO dataset_experiments(project_key, experiment_id, freeze_id, purpose,
             subjects_json, at) VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(projectKey, experimentId, freezeId, purpose, JSON.stringify(chosen), Date.now())
      for (const { caseKey, revision, digest } of members) {
        if (!this.cases.get(caseKey, revision).body) {
          throw new DatasetProblem('case_withdrawn')
        }
        store.db
          .prepare(
            `INSERT INTO dataset_experiment_cases(project_key, experiment_id, task_id, case_key,
               revision, digest) VALUES (?, ?, ?, ?, ?, ?)`
          )
          .run(projectKey, experimentId, `task-${randomUUID()}`, caseKey, revision, digest)
      }
      return this.get(experimentId)
    })
  }

  list(): Experiment[] {
    return this.cases.store.db
      .prepare(
        `SELECT experiment_id, freeze_id, purpose, subjects_json, unreplayable_reason, at
         FROM dataset_experiments WHERE project_key = ? ORDER BY at, rowid`
      )
      .all(this.cases.projectKey)
      .map((row) => experimentRow.parse(row))
      .map((row) => ({
        experimentId: row.experiment_id,
        freezeId: row.freeze_id,
        purpose: row.purpose,
        subjects: row.subjects_json,
        unreplayableReason: row.unreplayable_reason,
        at: row.at
      }))
  }

  get(experimentId: string): Experiment {
    const found = this.list().find((experiment) => experiment.experimentId === experimentId)
    if (!found) {
      throw new DatasetProblem('experiment_not_found')
    }
    return found
  }

  /** In task ID order, which is random, so the order says nothing about families or labels. */
  tasks(experimentId: string): ParticipantTask[] {
    return this.taskRows(experimentId).map((task) => {
      const { requirements, environment } = this.body(task).participant
      return { taskId: task.task_id, requirements, environment }
    })
  }

  /** Covers the cases a search can see and nothing about the others, not even that they exist. */
  searchDatasetDigest(experimentId: string): string {
    this.assertSearch(experimentId)
    return datasetDigest('search', this.caseDigests(experimentId))
  }

  /** For `basis.dataset` of a plan or an objective. */
  dataset(experimentId: string): RevisionRef {
    const { freezeId, purpose } = this.get(experimentId)
    return experimentDataset(purpose, this.partitions.get(freezeId), this.caseDigests(experimentId))
  }

  private caseDigests(experimentId: string): string[] {
    return this.taskRows(experimentId).map(({ digest }) => digest)
  }

  async openWorkspace(experimentId: string, taskId: string, workspaceId?: string) {
    this.assertReplayable(experimentId)
    return this.workspaces.openForParticipant(
      this.body(this.task(experimentId, taskId)).participant,
      workspaceId
    )
  }

  /** How many lines each path has in the code a participant was given, or null without the file. */
  async givenLines(experimentId: string, taskId: string, workspaceId: string, paths: string[]) {
    return this.workspaces.givenLines(
      workspaceId,
      this.body(this.task(experimentId, taskId)).participant,
      paths
    )
  }

  /** For evaluators only: what a task is about. `body` is null once its case is erased. */
  evaluatorTasks(experimentId: string) {
    return this.taskRows(experimentId).map((task) => {
      const { facts, body, participantDigest } = this.cases.get(task.case_key, task.revision)
      return {
        taskId: task.task_id,
        caseKey: task.case_key,
        facts,
        body,
        inputDigest: participantDigest,
        isPublic: this.cases.answersArePublic(task.case_key, task.revision)
      }
    })
  }

  /** How many other experiments had already reviewed one of its cases when it ended. */
  earlierComparisons(experimentId: string): number {
    return countEarlierComparisons(this.cases.store.db, this.cases.projectKey, experimentId)
  }

  /** Takes what the participant left, deletes its workspace, then runs the hidden tests. */
  async scoreWorkspace(
    experimentId: string,
    taskId: string,
    subject: string,
    workspaceId: string
  ): Promise<void> {
    this.assertSubject(experimentId, subject)
    const { participant } = this.body(this.task(experimentId, taskId))
    let submission: CaseChange | null
    try {
      submission = await this.workspaces.submit(workspaceId, participant)
    } catch (error) {
      if (!(error instanceof DatasetProblem)) {
        throw error
      }
      this.save(experimentId, taskId, subject, {
        outcome: 'unavailable',
        reason: error.reason,
        output: error.detail ?? ''
      })
      return
    }
    await this.score(experimentId, taskId, subject, submission)
  }

  /**
   * Returns nothing: who may see the result depends on the experiment. A named `attempt` is tested
   * and stored once, however often it is asked for. Without one, every call adds an attempt.
   */
  async score(
    experimentId: string,
    taskId: string,
    subject: string,
    submission: CaseChange | null,
    attempt: number | null = null
  ): Promise<void> {
    this.assertSubject(experimentId, subject)
    if (attempt === null) {
      return this.test(experimentId, taskId, subject, submission, null)
    }
    if (this.hasResult(experimentId, taskId, subject, attempt)) {
      return
    }
    const key = JSON.stringify([this.cases.projectKey, experimentId, taskId, subject, attempt])
    const known = running.get(key)
    if (known) {
      return known
    }
    const work = this.test(experimentId, taskId, subject, submission, attempt)
    running.set(key, work)
    try {
      await work
    } finally {
      if (running.get(key) === work) {
        running.delete(key)
      }
    }
  }

  private async test(
    experimentId: string,
    taskId: string,
    subject: string,
    submission: CaseChange | null,
    attempt: number | null
  ): Promise<void> {
    const { participant, answers } = this.body(this.task(experimentId, taskId))
    const outcome = await this.workspaces.withEvaluatorDirectory((directory) =>
      runHiddenTests(directory, participant, answers, submission, this.repositories)
    )
    this.save(experimentId, taskId, subject, outcome, attempt)
  }

  private hasResult(
    experimentId: string,
    taskId: string,
    subject: string,
    attempt: number
  ): boolean {
    return (
      this.cases.store.db
        .prepare(
          `SELECT 1 FROM dataset_results WHERE project_key = ? AND experiment_id = ?
             AND task_id = ? AND subject = ? AND attempt = ?`
        )
        .get(this.cases.projectKey, experimentId, taskId, subject, attempt) !== undefined
    )
  }

  /** The only results a proposer, search worker or referee may be given. */
  searchFeedback(experimentId: string, subject: string): SearchFeedback {
    this.assertSearch(experimentId)
    const tasks = this.results(experimentId)
      .filter((result) => result.subject === subject)
      .map(({ taskId, attempt, outcome, failedChecks }) => ({
        taskId,
        attempt,
        outcome,
        failedChecks
      }))
    const count = (outcome: TestOutcome['outcome']) =>
      tasks.filter((task) => task.outcome === outcome).length
    return {
      tasks,
      passed: count('passed'),
      failed: count('failed'),
      unavailable: count('unavailable')
    }
  }

  /** For evaluators only: names cases and quotes hidden tests. */
  evaluatorResults(experimentId: string) {
    const cases = new Map(this.taskRows(experimentId).map((task) => [task.task_id, task.case_key]))
    return this.results(experimentId).map((result) => ({
      ...result,
      caseKey: cases.get(result.taskId) ?? null
    }))
  }

  private results(experimentId: string) {
    return this.cases.store.db
      .prepare(
        `SELECT task_id, subject, attempt, outcome, detail, at FROM dataset_results
         WHERE project_key = ? AND experiment_id = ? ORDER BY task_id, subject, attempt`
      )
      .all(this.cases.projectKey, experimentId)
      .map((row) => resultRow.parse(row))
      .map((row) => {
        const detail = z
          .object({ failedChecks: z.array(z.string()), note: z.string() })
          .nullable()
          .parse(
            row.detail === null
              ? null
              : JSON.parse(this.vault.unseal(row.detail, `${experimentId}/${row.task_id}`))
          )
        return {
          taskId: row.task_id,
          subject: row.subject,
          attempt: row.attempt,
          outcome: outcomeSchema.parse(
            this.vault.unseal(row.outcome, `${experimentId}/${row.task_id}/outcome`)
          ),
          failedChecks: detail?.failedChecks ?? [],
          note: detail?.note ?? null,
          at: row.at
        }
      })
  }

  private save(
    experimentId: string,
    taskId: string,
    subject: string,
    result: TestOutcome,
    attempt: number | null = null
  ): void {
    const { store, projectKey } = this.cases
    const task = this.task(experimentId, taskId)
    const { case_key: caseKey, revision } = task
    const detail =
      result.outcome === 'unavailable'
        ? { failedChecks: [], note: `${result.reason}\n${result.output}` }
        : { failedChecks: result.failedChecks, note: result.output }
    const isPublic = this.cases.answersArePublic(caseKey, revision)
    store.transaction(() => {
      // Its case may have been erased while the tests ran, and their output can quote it.
      this.body(task)
      if (attempt !== null && this.hasResult(experimentId, taskId, subject, attempt)) {
        return
      }
      const attempts = this.results(experimentId).filter(
        (earlier) => earlier.taskId === taskId && earlier.subject === subject
      ).length
      store.db
        .prepare(
          `INSERT INTO dataset_results(project_key, experiment_id, task_id, subject, attempt,
             outcome, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          projectKey,
          experimentId,
          taskId,
          subject,
          attempt ?? attempts + 1,
          this.vault.seal(result.outcome, `${experimentId}/${taskId}/outcome`, isPublic),
          this.vault.seal(JSON.stringify(detail), `${experimentId}/${taskId}`, isPublic),
          Date.now()
        )
    })
  }

  private taskRows(experimentId: string): z.infer<typeof taskRow>[] {
    return this.cases.store.db
      .prepare(
        `SELECT task_id, case_key, revision, digest FROM dataset_experiment_cases
         WHERE project_key = ? AND experiment_id = ? ORDER BY task_id`
      )
      .all(this.cases.projectKey, experimentId)
      .map((row) => taskRow.parse(row))
  }

  private task(experimentId: string, taskId: string): z.infer<typeof taskRow> {
    const found = this.taskRows(experimentId).find((task) => task.task_id === taskId)
    if (!found) {
      throw new DatasetProblem('task_not_found')
    }
    return found
  }

  private body({ case_key: caseKey, revision }: z.infer<typeof taskRow>) {
    const { body } = this.cases.get(caseKey, revision)
    if (!body) {
      throw new DatasetProblem('case_withdrawn')
    }
    return body
  }

  private assertReplayable(experimentId: string): void {
    const { unreplayableReason } = this.get(experimentId)
    if (unreplayableReason) {
      throw new DatasetProblem('experiment_unreplayable', unreplayableReason)
    }
  }

  private assertSubject(experimentId: string, subject: string): void {
    this.assertReplayable(experimentId)
    if (!this.get(experimentId).subjects.includes(subject)) {
      throw new DatasetProblem('candidate_not_registered')
    }
  }

  private assertSearch(experimentId: string): void {
    if (this.get(experimentId).purpose !== 'search') {
      throw new DatasetProblem('evaluators_only')
    }
  }

  private assertAllowed(
    freeze: Freeze,
    purpose: ExperimentPurpose,
    subjects: readonly string[],
    candidateCount: number
  ): void {
    if (purpose === 'search') {
      return
    }
    const retirable = freeze.members.filter(
      ({ partition }) => partition === EXPERIMENT_PARTITIONS[purpose]
    )
    const retired = retirable.some(({ caseKey }) =>
      this.cases.get(caseKey).exposures.some(({ kind }) => kind !== 'published')
    )
    if (retired) {
      throw new DatasetProblem('case_retired')
    }
    // A later freeze can hold the same cases, so what counts is the cases and not the freeze.
    const chosen = new Set(retirable.map(({ caseKey }) => caseKey))
    const earlier = this.list().filter(
      (experiment) =>
        experiment.purpose === purpose &&
        this.taskRows(experiment.experimentId).some(({ case_key: key }) => chosen.has(key))
    )
    if (purpose === 'shortlist') {
      // A second list chosen after seeing results would be tuning on the validation cases.
      if (earlier.some((other) => !sameSubjects(other.subjects, subjects))) {
        throw new DatasetProblem('shortlist_is_frozen')
      }
      return
    }
    const [subject = '', baseline] = subjects
    if (candidateCount !== 1) {
      throw new DatasetProblem('one_candidate_only')
    }
    const shortlisted = this.list().some(
      (experiment) =>
        experiment.freezeId === freeze.freezeId &&
        experiment.purpose === 'shortlist' &&
        experiment.subjects.includes(subject)
    )
    if (!shortlisted) {
      throw new DatasetProblem('candidate_not_shortlisted')
    }
    const isAnother = ([first, second]: readonly string[]) =>
      first !== subject || (second ?? baseline) !== (baseline ?? second)
    if (earlier.some((other) => isAnother(other.subjects))) {
      throw new DatasetProblem('holdout_already_used')
    }
  }

  /** Once a search starts after their results exist, those results may have informed it. */
  private retireInformedCases(): void {
    const { store, projectKey } = this.cases
    const informed = z.array(z.object({ case_key: z.string(), experiment_id: z.string() })).parse(
      store.db
        .prepare(
          `SELECT DISTINCT used.case_key, used.experiment_id FROM dataset_experiment_cases used
             JOIN dataset_experiments experiment
               ON experiment.project_key = used.project_key
               AND experiment.experiment_id = used.experiment_id
             WHERE used.project_key = ? AND experiment.purpose <> 'search'
               AND EXISTS (
                 SELECT 1 FROM dataset_results result
                 WHERE result.project_key = used.project_key
                   AND result.experiment_id = used.experiment_id
                 UNION ALL
                 SELECT 1 FROM reviewer_reviews review
                 WHERE review.project_key = used.project_key
                   AND review.experiment_id = used.experiment_id
                   AND review.state IN ('completed', 'incomplete')
               )`
        )
        .all(projectKey)
    )
    for (const { case_key: caseKey, experiment_id: experimentId } of informed) {
      this.cases.expose(caseKey, 'informed-search', experimentId)
    }
  }
}

function sameSubjects(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((subject) => b.includes(subject))
}
