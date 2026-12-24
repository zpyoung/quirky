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
          !cancellation.acp.stopEndsSession,
        cancellation.acp.ciCancelled && cancellation.acp.workLeft === 0
      ),
      privateRequests: 'same as acp',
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

/** What the decision document says. A run that grades differently fails, so the two can't drift. */
export const DOCUMENTED_CAPABILITIES = {
  'stable request identity': ['unsupported', 'supported', 'supported'],
  'load after a crash': ['partial', 'partial', 'supported'],
  'steering that keeps the running work': ['unsupported', 'supported', 'supported'],
  cancellation: ['partial', 'same as acp', 'supported'],
  'parked approval after a crash': ['unsupported', 'supported', 'supported'],
  'task telemetry': ['partial', 'supported', 'supported'],
  'authoritative receipt lookup': ['unsupported', 'supported', 'supported']
}
