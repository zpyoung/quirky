import type { AutomationRun } from '../../../shared/automations-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host'
import { automationRunUpdateInput } from '../../avatar/avatar-offer-inputs'
import { automationRunOutcome, isAvatarStartedTarget } from '../../avatar/avatar-started-work'
import { readHostLedger, type NeedsYouLedgerReader } from './ledger-port'

const REMEMBERED_RUNS = 500

export type AutomationRunSourceDeps = {
  ledger: NeedsYouLedgerReader
  /** True for a run of an automation the avatar started, which the avatar's own offer already records. */
  isAvatarStarted: (run: AutomationRun) => boolean
}

/**
 * Records every automation run that reaches a final status as a `finished` or `failed` update,
 * whoever started it. A run the avatar started keeps the avatar's own offer. The same final run
 * can be reported again, so a run already recorded is not recorded twice, even after you cleared it.
 */
export class AutomationRunSource {
  private readonly recorded = new Set<string>()

  constructor(
    private readonly deps: AutomationRunSourceDeps = {
      ledger: readHostLedger,
      isAvatarStarted: (run) =>
        isAvatarStartedTarget({
          kind: 'automation',
          id: run.automationId,
          hostId: LOCAL_EXECUTION_HOST_ID
        })
    }
  ) {}

  recordEnd(run: AutomationRun): void {
    const outcome = automationRunOutcome(run.status)
    if (outcome === null || this.recorded.has(run.id) || this.deps.isAvatarStarted(run)) {
      return
    }
    this.recorded.add(run.id)
    if (this.recorded.size > REMEMBERED_RUNS) {
      const [oldest] = this.recorded
      if (oldest !== undefined) {
        this.recorded.delete(oldest)
      }
    }
    this.deps.ledger()?.record(
      automationRunUpdateInput({
        runId: run.id,
        automationId: run.automationId,
        title: run.title,
        workspaceId: run.workspaceId,
        failed: outcome === 'failed',
        error: run.error
      })
    )
  }
}

const hostSource = new AutomationRunSource()

/** Records the end of a run on this host's ledger. */
export function recordAutomationRunEnd(run: AutomationRun): void {
  hostSource.recordEnd(run)
}
