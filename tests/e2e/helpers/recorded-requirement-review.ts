import { randomUUID } from 'node:crypto'
import { ObjectiveDatabase } from '../../../src/main/fork-heimdall-objective/objective-database'
import { ObjectiveStore } from '../../../src/main/fork-heimdall-objective/objective-store'
import { gitTarget } from '../../../src/main/fork-heimdall-objective/objective-workspace-target-test-fixtures'
import { recordRequirementReview } from '../../../src/main/fork-heimdall-objective/recorded-requirement-review-test-fixtures'
import { objectiveResultDigest } from '../../../src/main/fork-heimdall-objective/execution-context'
import { getQuirkyProfileDirectory } from '../../../src/main/quirky-profiles/profile-storage-paths'
import {
  ObjectiveEnrollmentPayloadSchema,
  type ObjectiveEnrollmentPayload
} from '../../../src/shared/fork-heimdall-objective/contract-types'
import { resolveRequirementMappings } from '../../../src/shared/fork-heimdall-objective/requirement-coverage'
import type { RequirementVerdict } from '../../../src/shared/fork-heimdall-objective/requirement-verification'
import type { WatcherEnrollment } from '../../../src/shared/fork-heimdall/watcher-types'
import { DEFAULT_LOCAL_QUIRKY_PROFILE_ID } from '../../../src/shared/quirky-profiles'

type PlannedTask = { files: string[]; requirementIds: string[] }

/**
 * Leaves an active plan and independent reviews in the objective database of a running host, through
 * the store and the functions that a planner's and a reviewer's answers go through. Only the agents
 * are left out, so the host still decides for itself what each review proves.
 */
export class RequirementReviewer {
  private readonly contract: ObjectiveEnrollmentPayload
  private readonly profile: string

  constructor(
    userDataDir: string,
    private readonly enrollment: WatcherEnrollment
  ) {
    this.contract = ObjectiveEnrollmentPayloadSchema.parse(enrollment.kindPayload)
    this.profile = getQuirkyProfileDirectory(DEFAULT_LOCAL_QUIRKY_PROFILE_ID, userDataDir)
  }

  async plan(tasks: Record<string, PlannedTask>): Promise<void> {
    const { watcherId } = this.enrollment
    const plan = Object.entries(tasks).map(([taskKey, { files }]) => ({
      taskKey,
      title: `Build ${taskKey}`,
      spec: `Carry out what ${taskKey} is about.`,
      deps: [],
      criteria: [{ body: `${taskKey} works`, shellCheckable: false, checkCommand: null }],
      declaresDependencyChange: false,
      territory: files
    }))
    await this.withStore((store) => {
      const approved = store.requirements.approved(watcherId)
      if (!approved) {
        throw new Error('Nothing was approved to plan for')
      }
      const mappings = resolveRequirementMappings(
        {
          version: 1,
          approvedRevision: approved.revision,
          mappings: Object.entries(tasks).map(([taskKey, { requirementIds }]) => ({
            taskKey,
            requirementIds
          }))
        },
        approved,
        plan
      )
      const digest = objectiveResultDigest(plan)
      const { revisionId } = store.ingestPlan(
        {
          watcherId,
          revisionNumber: 1,
          dispatchId: 'recorded-planner',
          report: { plan },
          digest,
          createdAtMs: Date.now()
        },
        { mappings }
      )
      store.activatePlan({ watcherId, revisionId, digest, approvedAtMs: Date.now() })
    })
  }

  /** `whileReviewing` runs between the question and the answer, when a late review loses its files. */
  async review(
    results: readonly { id: string; verdict: RequirementVerdict; file: string }[],
    whileReviewing?: () => void
  ): Promise<void> {
    const { enrollment, contract } = this
    await this.withStore((objectiveStore) =>
      recordRequirementReview({
        objectiveStore,
        enrollment,
        contract,
        target: gitTarget(enrollment.workspacePath),
        attemptFingerprint: randomUUID(),
        observedAtMs: Date.now(),
        results: results.map(({ id, verdict, file }) => ({
          id,
          verdict,
          reason: `Tried what ${id} asks for.`,
          evidence: [{ kind: 'file', ref: `${file}:1` }],
          inputs: [file]
        })),
        whileReviewing: async () => whileReviewing?.()
      })
    )
  }

  private async withStore(work: (store: ObjectiveStore) => Promise<void> | void): Promise<void> {
    const database = new ObjectiveDatabase(this.profile)
    try {
      await work(new ObjectiveStore(database))
    } finally {
      database.close()
    }
  }
}
