import { StoredLoops } from '../loops/loop-store'
import type { EvaluationsDb } from '../store/evaluations-db'
import { RunObservations } from '../store/run-observations'
import { OutcomeLedger } from './outcome-ledger'
import { buildOutcomeReport, type Cohort } from './outcome-report'

/** The report over everything stored for a project, under the rule in force. */
export function reportFor(db: EvaluationsDb, project: string, cohort: Cohort, now: number) {
  const ledger = new OutcomeLedger(db, project)
  const observations = new RunObservations(db)
  const rules = ledger.rules()
  const [current] = rules
  const records = ledger.records()
  const runs = observations.runs(project)
  const loopsByIssue = new StoredLoops(db, project).loopsByIssue()
  return {
    ledger,
    observations,
    records,
    runs,
    loopsByIssue,
    rules,
    tracking: ledger.tracking(),
    built: current
      ? buildOutcomeReport(records, runs, current.rule, cohort, now, loopsByIssue)
      : null
  }
}
