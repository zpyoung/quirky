export class RetryableProcessExitProof<Result> {
  private latest?: Promise<Result>

  constructor(private readonly isProven: (result: Result) => boolean) {}

  run(proveExit: () => Promise<Result>): Promise<Result> {
    if (this.latest) {
      return this.latest
    }
    const proof = proveExit()
    this.latest = proof
    const retry = () => {
      if (this.latest === proof) {
        this.latest = undefined
      }
    }
    void proof.then((result) => {
      if (!this.isProven(result)) {
        retry()
      }
    }, retry)
    return proof
  }
}
