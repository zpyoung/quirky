/** A refusal the caller can act on; exitCode separates baseline, overlay and build failures. */
export class IsolatedBuildRefusal extends Error {
  constructor(message, exitCode = 1) {
    super(message)
    this.exitCode = exitCode
  }
}
