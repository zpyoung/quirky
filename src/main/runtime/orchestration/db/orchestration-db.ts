import Database from '../../../sqlite/sync-database'
import { attachOrchestrationDbMethods } from './attach-orchestration-db-methods'
import type { MailHandBack } from './messages/helper-mailbox-hand-back'
import { hardenOrchestrationDatabaseFiles } from './database-file-permissions'
import { backfillFederatedStubHomeRuns } from './federation/federated-stub-home-run-backfill'
import { stopRunMailboxReader } from './maintenance/orchestration-mailbox-reader'
import type { OrchestrationDbMethods } from './orchestration-db-methods'
import {
  createCoordinatorMailRoutingTrigger,
  createRunCoordinatorAddressTriggers,
  rememberCurrentRunCoordinatorHandles
} from './runs/run-coordinator-mail-routing'
import { createTables } from './schema/create-tables'
import { migrate } from './schema/migrate'
import { refreshOutstandingDeliveryTrigger } from './schema/migrate-v41'
import { backfillStructuredWorkerQuirkySessionIds } from './schema/structured-worker-quirky-session-backfill'
import { reconcileSettledWorkerDispatches } from './worker-dispatch/worker-dispatch-settlement'

// Settled-Run retention and the coordinator hot paths read these tables by Run, Dispatch or handle;
// tasks, messages and Dispatches by Run use the (run_id, ...) indexes the schema migrations create.
const RETENTION_INDEXES_SQL = `
  CREATE INDEX IF NOT EXISTS idx_question_threads_run ON question_threads(run_id);
  CREATE INDEX IF NOT EXISTS idx_decision_gates_run ON decision_gates(run_id);
  CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_origin
    ON worker_terminal_resources(origin_dispatch_id);
  CREATE INDEX IF NOT EXISTS idx_attempt_observation_facts_task
    ON attempt_observation_facts(task_id);
  CREATE INDEX IF NOT EXISTS idx_worker_dispatches_agent_terminal_handle
    ON worker_dispatches(agent_terminal_handle) WHERE agent_terminal_handle IS NOT NULL;
  CREATE TABLE IF NOT EXISTS orchestration_maintenance (
    id        INTEGER PRIMARY KEY CHECK(id = 1),
    pruned_at INTEGER NOT NULL
  );
`

class OrchestrationDbCore {
  db: Database.Database

  // Why: the orchestration DB is created lazily for ALL users, but only the
  // small minority who dispatch work ever have dispatch_contexts rows. The
  // renderer graph publish rebuilds orchestration context on every 16ms tick
  // (buildAgentOrchestrationByPaneKey), issuing 2 queries per terminal. Cache
  // emptiness so the non-orchestration majority short-circuits the whole
  // per-terminal fan-out. Only createDispatchContext flips this false→true.
  hasAnyDispatchContextsCache: boolean | undefined
  localMutationCallerFingerprint: string | undefined
  // Why: in memory only; the re-armed rows themselves are what restart recovery reads.
  pendingMailHandBacks: MailHandBack[] = []
  /** The runtime's wake for mail a settlement handed to a Run, called once the transaction ends. */
  mailHandBackListener: ((handBack: MailHandBack) => void) | undefined
  /** The runtime's auto-release timer, re-armed whenever a deadline moves. */
  workerTerminalAutoReleaseListener: (() => void) | undefined
  /** The user's auto-close switch; this runtime's choice also governs the remote workers it coordinates. */
  workerAutoReleaseEnabled: (() => boolean) | undefined

  constructor(readonly filename: string) {
    this.db = new Database(filename)
    // Before WAL and any table, so a new file returns free pages in bounded steps; an existing one keeps its mode.
    this.db.pragma('auto_vacuum = INCREMENTAL')
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('synchronous = NORMAL')
    this.db.pragma('busy_timeout = 5000')
    createTables.call(this as unknown as OrchestrationDb)
    migrate.call(this as unknown as OrchestrationDb)
    refreshOutstandingDeliveryTrigger(this.db)
    this.db.exec(RETENTION_INDEXES_SQL)
    createRunCoordinatorAddressTriggers(this.db)
    backfillFederatedStubHomeRuns(this.db)
    backfillStructuredWorkerQuirkySessionIds(this.db)
    reconcileSettledWorkerDispatches(this.db)
    createCoordinatorMailRoutingTrigger.call(this as unknown as OrchestrationDb)
    rememberCurrentRunCoordinatorHandles.call(this as unknown as OrchestrationDb)
    hardenOrchestrationDatabaseFiles(filename)
  }

  close(): void {
    stopRunMailboxReader(this)
    this.db.close()
  }
}

export type OrchestrationDb = OrchestrationDbCore & OrchestrationDbMethods

attachOrchestrationDbMethods(OrchestrationDbCore)

// Why: attach adds methods on the prototype; oxlint forbids class/interface merging, so the construct type is asserted.
export const OrchestrationDb = OrchestrationDbCore as new (
  dbPath: (string & {}) | ':memory:'
) => OrchestrationDb
