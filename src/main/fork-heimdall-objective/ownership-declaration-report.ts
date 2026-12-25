import { OwnershipDeclarationSchema } from '../../shared/fork-heimdall-objective/ownership-review-types'
import type { ObjectivePlanTask } from '../../shared/fork-heimdall-objective/plan-schema'
import type { WatcherEnrollment } from '../../shared/fork-heimdall/watcher-types'
import type { ObjectiveStore } from './objective-store'
import type { StoredOwnershipDeclaration } from './objective-store-ownership'
import { readOwnershipReviewSettings } from './ownership-review-mode'

const PROBLEM_MAX_CHARS = 500

/** The plan keeps its strict v1 shape, so the declaration is read beside it. */
export function separateOwnershipDeclaration(input: unknown): {
  plan: unknown
  declaration: unknown
} {
  if (input === null || typeof input !== 'object' || !('ownership' in input)) {
    return { plan: input, declaration: undefined }
  }
  const { ownership: declaration, ...plan } = input
  return { plan, declaration }
}

/** Also true after a switch-off, for a planner that was asked for a declaration before it. */
export function acceptsOwnershipDeclaration(
  objectiveStore: ObjectiveStore,
  enrollment: WatcherEnrollment
): boolean {
  return (
    readOwnershipReviewSettings(objectiveStore.databasePath(), enrollment).mode !== 'off' ||
    objectiveStore.ownership.base(enrollment.watcherId) !== null
  )
}

/** Never rejects a plan. What can't be read is stored as a problem the review then reports. */
export function readOwnershipDeclaration(
  raw: unknown,
  plan: readonly Pick<ObjectivePlanTask, 'taskKey'>[]
): StoredOwnershipDeclaration | null {
  if (raw === undefined) {
    return null
  }
  const parsed = OwnershipDeclarationSchema.safeParse(raw)
  if (!parsed.success) {
    const [issue] = parsed.error.issues
    return {
      declaration: null,
      problem: `ownership.${issue?.path.join('.') ?? ''}: ${issue?.message ?? 'invalid'}`.slice(
        0,
        PROBLEM_MAX_CHARS
      )
    }
  }
  const known = new Set(plan.map(({ taskKey }) => taskKey))
  const unknown = parsed.data.changes.find(({ taskKey }) => !known.has(taskKey))
  return {
    declaration: parsed.data,
    problem: unknown ? `ownership names unknown task ${unknown.taskKey}` : null
  }
}
