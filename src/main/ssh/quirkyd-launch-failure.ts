import { QuirkydLaunchReadinessError } from './quirkyd-active-readiness'

/** A launch that ended a run: it never became ready. */
export function isQuirkydLaunchFailure(error: unknown): error is Error {
  return error instanceof QuirkydLaunchReadinessError
}

/** Only a readiness failure had a running quirkyd, whose death the next quirkyd will report. */
export function quirkydLaunchFailureRanProcess(error: Error): boolean {
  return error instanceof QuirkydLaunchReadinessError
}
