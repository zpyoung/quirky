import { translate } from '@/i18n/i18n'
import {
  ObjectiveDependencyProblemSchema,
  type ObjectiveDependencyProblem
} from '../../../shared/fork-heimdall-objective/dependency-wait-types'

function problemLabel(problem: ObjectiveDependencyProblem): string {
  switch (problem) {
    case 'provider-removed':
      return translate(
        'fork.heimdall.dependencyProblem.providerRemoved',
        'The plan no longer has that task.'
      )
    case 'dependency-cycle':
      return translate(
        'fork.heimdall.dependencyProblem.cycle',
        'Both tasks would wait for each other.'
      )
    case 'request-limit':
      return translate(
        'fork.heimdall.dependencyProblem.requestLimit',
        'This task has already waited as often as it may.'
      )
    case 'provider-output-missing':
      return translate(
        'fork.heimdall.dependencyProblem.outputMissing',
        'That task is done, but it did not leave the needed files.'
      )
    case 'base-superseded':
      return translate(
        'fork.heimdall.dependencyProblem.baseSuperseded',
        'The branch no longer contains the commit these edits started from.'
      )
    case 'isolation-unavailable':
      return translate(
        'fork.heimdall.dependencyProblem.isolationUnavailable',
        'That task is not done, and it cannot run while these edits sit in the shared workspace.'
      )
    case 'worker-not-stopped':
      return translate(
        'fork.heimdall.dependencyProblem.workerNotStopped',
        'Its earlier worker may still be running, and the host could not confirm that it ended.'
      )
  }
}

/** Null for a problem a newer host reports, which this build cannot explain. */
export function dependencyProblemLabel(problem: unknown): string | null {
  const parsed = ObjectiveDependencyProblemSchema.safeParse(problem)
  return parsed.success ? problemLabel(parsed.data) : null
}
