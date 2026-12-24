const grade = (full, some = false) => (full ? 'supported' : some ? 'partial' : 'unsupported')
const showsParkedChild = (tasks) => tasks.includes('run_ci: sleeping')

/** Turns what the comparison saw into one cell per path; a cell is never written by hand. */
export function gradeCapabilities({
  receipts,
  load,
  steering,
  cancellation,
  parkedApproval,
  telemetry
}) {
  return {
    'stable request identity': {
      acp: grade(receipts.acp.foundByQuirkyId),
      privateRequests: grade(receipts.privateRequests.byPrivateId !== 'absent'),
      narrow: grade(
        receipts.narrow.reconciled[0] === 'accepted' &&
          receipts.narrow.reusedIdForOtherText === 'rejected'
      )
    },
    'load after a crash': {
      acp: grade(
        load.acp.sessionReopened && load.acp.runningTurnKnownAfterLoad && load.acp.lateAnswerShown,
        load.acp.sessionReopened
      ),
      privateRequests: grade(
        load.privateRequests.runningWorkKnownAfterLoad && load.acp.lateAnswerShown,
        load.privateRequests.runningWorkKnownAfterLoad
      ),
      narrow: grade(load.narrow.runningWorkKnownAfterLoad && load.narrow.lateAnswerRead)
    },
    'steering that keeps the running work': {
      acp: grade(!steering.acp.ciCancelled),
      privateRequests: grade(!steering.privateRequests.ciCancelled),
      narrow: grade(!steering.narrow.ciCancelled && steering.narrow.bothMessagesInOneRun)
    },
    cancellation: {
      acp: grade(
        cancellation.acp.ciCancelled &&
          cancellation.acp.workLeft === 0 &&
          cancellation.acp.runningAfterStop,
        cancellation.acp.ciCancelled && cancellation.acp.workLeft === 0
      ),
      privateRequests: grade(
        cancellation.privateRequests.ciCancelled &&
          cancellation.privateRequests.workLeft === 0 &&
          cancellation.privateRequests.sameProcessTakesNextMessage
      ),
      narrow: grade(
        cancellation.narrow.ciCancelled &&
          cancellation.narrow.workLeft === 0 &&
          cancellation.narrow.sameProcessTakesNextMessage
      )
    },
    'parked approval after a crash': {
      acp: grade(parkedApproval.acp.newCardAfterReopen),
      privateRequests: grade(parkedApproval.privateRequests.editsAfterApproval === 1),
      narrow: grade(parkedApproval.narrow.editsAfterApproval === 1)
    },
    'task telemetry': {
      acp: grade(
        telemetry.acp.parkedShown && telemetry.acp.childRows > 0,
        telemetry.acp.toolRows.length > 0
      ),
      privateRequests: grade(showsParkedChild(telemetry.privateRequests.tasks)),
      narrow: grade(showsParkedChild(telemetry.narrow.tasks))
    },
    'authoritative receipt lookup': {
      acp: grade(receipts.acp.killedAfterSaving.historyWindow !== null),
      privateRequests: grade(
        receipts.privateRequests.byPrivateId !== 'absent' &&
          receipts.privateRequests.neverSent === 'absent'
      ),
      narrow: grade(receipts.narrow.reconciled.join() === 'accepted,rejected')
    }
  }
}

const COLUMNS = ['acp', 'privateRequests', 'narrow']
const TABLE_HEADING = /^\| Capability +\| Library +\|/

/**
 * The grades in the decision document's own table, so a run fails when the document and the paths
 * disagree. The Library column is a summary of the recovery suite and is not graded here.
 */
export function readDocumentedCapabilities(markdown) {
  const lines = markdown.split('\n')
  const heading = lines.findIndex((line) => TABLE_HEADING.test(line))
  const rows = lines.slice(heading + 2)
  const table = rows.slice(
    0,
    rows.findIndex((line) => !line.startsWith('|'))
  )
  return Object.fromEntries(
    table.map((line) => {
      const [capability, , ...cells] = line
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.replaceAll('*', '').trim().toLowerCase())
      return [
        capability,
        Object.fromEntries(COLUMNS.map((column, index) => [column, cells[index]]))
      ]
    })
  )
}
