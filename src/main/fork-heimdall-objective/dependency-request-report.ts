import {
  ObjectiveDependencyRequestSchema,
  type ObjectiveDependencyProblem,
  type ObjectiveDependencyRequest
} from '../../shared/fork-heimdall-objective/dependency-wait-types'
import type { ObjectiveStore } from './objective-store'

/** The v1 report stays strict, so the request is read beside it. */
export function separateDependencyRequest(input: unknown): { report: unknown; request: unknown } {
  if (input === null || typeof input !== 'object' || !('dependencyRequest' in input)) {
    return { report: input, request: undefined }
  }
  const { dependencyRequest: request, ...report } = input
  return { report, request }
}

/** Throws with a message the worker can act on while its session is still open. */
export function readDependencyRequest(input: unknown): ObjectiveDependencyRequest {
  const parsed = ObjectiveDependencyRequestSchema.safeParse(input)
  if (parsed.success) {
    return parsed.data
  }
  const issue = parsed.error.issues[0]
  throw new Error(
    `dependencyRequest${issue ? `.${issue.path.join('.')}: ${issue.message}` : ': invalid.'}`
  )
}

function refusal(
  problem: ObjectiveDependencyProblem,
  { provider }: ObjectiveDependencyRequest
): string {
  switch (problem) {
    case 'provider-removed':
      return `dependencyRequest.provider: ${JSON.stringify(provider)} is not a task of this plan.`
    case 'dependency-cycle':
      return `dependencyRequest.provider: ${JSON.stringify(provider)} already waits for this task, so waiting for it would never end.`
    case 'request-limit':
      return 'dependencyRequest: this task has used all of its dependency requests.'
    case 'provider-output-missing':
    case 'base-superseded':
    case 'isolation-unavailable':
    case 'worker-not-stopped':
      return `dependencyRequest: ${problem}.`
  }
}

/** Refuses a wait that could never end while the worker can still choose another way. */
export function assertDependencyRequest(
  objectiveStore: ObjectiveStore,
  requester: { watcherId: string; revisionId: string; taskKey: string },
  input: unknown
): void {
  const request = readDependencyRequest(input)
  const problem = objectiveStore.dependencyWaits.requestProblem({
    ...requester,
    providerTaskKey: request.provider
  })
  if (problem) {
    throw new Error(`${refusal(problem, request)} Finish the task without it or report a failure.`)
  }
}
