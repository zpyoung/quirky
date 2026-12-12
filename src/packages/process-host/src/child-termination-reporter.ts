export type ChildTerminationReporter = {
  report: () => void
  reportIf: (confirmed: boolean) => void
}

export function createChildTerminationReporter(callback?: () => void): ChildTerminationReporter {
  function report() {
    const pending = callback
    callback = undefined
    pending?.()
  }
  return {
    report,
    reportIf(confirmed) {
      if (confirmed) {
        report()
      }
    }
  }
}
