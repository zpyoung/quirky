/**
 * Which run each transcript entry belongs to. The library names a run by its first entry, but only
 * while it is live; afterwards the messages one answer settled are what shows they were one run.
 */
export function createChatRuns() {
  /** Submissions with a place in the transcript, by that entry. */
  const byEntry = new Map()
  const entryOf = new Map()
  const liveRuns = new Map()

  const runOfMessage = (submission) => {
    const live = liveRuns.get(submission.id)
    if (live !== undefined) {
      return live
    }
    if (submission.answer === undefined) {
      return submission.entry
    }
    const together = [...byEntry.values()].filter(({ answer }) => answer === submission.answer)
    return Math.min(...together.map(({ entry }) => entry))
  }

  return {
    record(submission) {
      if (submission.type === 'input' && submission.entry !== undefined) {
        byEntry.set(submission.entry, submission)
        entryOf.set(submission.id, submission.entry)
      }
    },
    /** The library's own name for the run in progress, kept for the messages it holds. */
    noteLive(run) {
      if (!run) {
        return null
      }
      const first = run.first ?? Math.min(...run.inputs.flatMap((id) => entryOf.get(id) ?? []))
      if (!Number.isFinite(first)) {
        return null
      }
      run.inputs.forEach((id) => liveRuns.set(id, first))
      return first
    },
    /** The run of the newest message at or before `entry`; null when no message leads to it. */
    of(entry) {
      let newest
      for (const submission of byEntry.values()) {
        if (submission.entry <= entry && !(submission.entry <= newest?.entry)) {
          newest = submission
        }
      }
      return newest ? runOfMessage(newest) : null
    },
    messages: (run) =>
      [...byEntry.values()]
        .filter((submission) => runOfMessage(submission) === run)
        .toSorted((left, right) => left.entry - right.entry)
  }
}
