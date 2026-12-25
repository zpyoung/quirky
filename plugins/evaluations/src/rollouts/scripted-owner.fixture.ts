import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import type { CallFault } from '../experiments/scripted-trials.fixture'
import type { TrialSpend } from './deployment-budget'
import { PROVIDERS, run, selection, START } from './deployment-fixtures'
import type { SelectionState, TrialTerms } from './deployment-record'
import type { LiveOutcome } from './live-outcome'
import { assignRun, type Assignment } from './run-assignment'
import type {
  ApplyReply,
  OutcomeSource,
  OwnerQuestion,
  OwnerReading,
  ReviewRequest,
  SelectionOwner,
  SelectionRequest
} from './selection-owner'

const PAGE = 25
const hangs = <T>(): Promise<T> => new Promise(() => {})

/** Keeps the selection of one cohort and draws arms, on a clock that only the test moves. */
export class ScriptedOwner implements SelectionOwner {
  now = START
  selection: SelectionState = selection
  providers: string | null = PROVIDERS
  spend: TrialSpend | null = {
    costMicros: { spent: 1000, held: 1000 },
    activeMs: { spent: 0, held: 0 }
  }
  isDown = false
  /** Every request that arrived, repeats included. */
  readonly requests: SelectionRequest[] = []
  /** Every state it wrote for a command. */
  readonly writes: SelectionState[] = []
  /** Asked before every call, with its name and place in line. A process that died never answers. */
  faultOf: (call: string, index: number) => CallFault | null = () => null
  refusalOf: (request: SelectionRequest) => DecisionReason | null = () => null
  readonly outcomes = new Map<string, LiveOutcome>()
  readonly outcomeSource: OutcomeSource = {
    read: (runIds) =>
      this.call('outcomes', () =>
        runIds.flatMap((runId) => {
          const outcome = this.outcomes.get(runId)
          return outcome ? [outcome] : []
        })
      )
  }
  private calls = 0
  private readonly reviewed = new Map<string, number>()
  private readonly receipts = new Map<string, { selection: SelectionState; at: number }>()
  private readonly trials = new Map<string, { terms: TrialTerms; startedAt: number }>()
  readonly drawn: Assignment[] = []

  private async call<T>(name: string, work: () => T): Promise<T> {
    this.calls += 1
    const fault = this.faultOf(name, this.calls)
    if (fault === 'hang-before') {
      return hangs()
    }
    if (fault === 'lose-request' || (this.isDown && name !== 'outcomes')) {
      throw new Error('request_lost')
    }
    const answer = work()
    if (fault === 'hang-after') {
      return hangs()
    }
    if (fault === 'lose-answer') {
      throw new Error('answer_lost')
    }
    return answer
  }

  /** What a request does whenever it arrives, however late. */
  deliver(request: SelectionRequest): ApplyReply {
    this.requests.push(request)
    const { command, trial } = request
    const receipt = this.receipts.get(command.commandId)
    if (receipt) {
      return { status: 'applied', ...receipt }
    }
    if (command.expectedRevision !== this.selection.revision) {
      return { status: 'conflict', selection: this.selection }
    }
    const isLate = request.expiresAt !== null && this.now >= request.expiresAt
    const reason = isLate ? decisionReason('request_expired') : this.refusalOf(request)
    if (reason) {
      return { status: 'refused', selection: this.selection, reason }
    }
    this.selection = command.next
    this.writes.push(command.next)
    this.receipts.set(command.commandId, { selection: command.next, at: this.now })
    if (trial) {
      this.trials.set(trial.id, { terms: trial, startedAt: this.now })
    }
    return { status: 'applied', selection: command.next, at: this.now }
  }

  apply(request: SelectionRequest): Promise<ApplyReply> {
    return this.call('apply', () => this.deliver(request))
  }

  read({ deploymentId, commandId, known }: OwnerQuestion): Promise<OwnerReading> {
    return this.call('read', () => {
      const mine = this.drawn.filter((entry) => entry.deploymentId === deploymentId)
      return {
        selection: this.selection,
        applied: (commandId && this.receipts.get(commandId)) || null,
        spend: this.spend,
        providers: this.providers,
        assignments: mine.slice(known, known + PAGE),
        hasMore: mine.length > known + PAGE
      }
    })
  }

  review({ deploymentId, reviewedRuns }: ReviewRequest) {
    return this.call('review', () => {
      if (!this.trials.has(deploymentId)) {
        return { status: 'refused' as const }
      }
      this.reviewed.set(deploymentId, Math.max(reviewedRuns, this.reviewed.get(deploymentId) ?? 0))
      return { status: 'recorded' as const }
    })
  }

  /** Someone changes the selection by hand. */
  edit(active: SelectionState['active']): void {
    this.selection = { ...this.selection, revision: this.selection.revision + 1, active }
  }

  /** Starts the run of a task without asking Evaluations. Null when no trial is active. */
  startRun(taskId: string): Assignment | null {
    const { trialDeploymentId } = this.selection
    const trial = trialDeploymentId === null ? undefined : this.trials.get(trialDeploymentId)
    if (!trial) {
      return null
    }
    const { terms, startedAt } = trial
    const mine = this.drawn.filter(({ deploymentId }) => deploymentId === terms.id)
    const { assignment } = assignRun({
      deployment: terms,
      trialStartedAt: startedAt,
      selection: this.selection,
      run: run(taskId),
      existing: null,
      earlierForTask: mine.filter((entry) => entry.taskId === taskId),
      otherTrials: [],
      candidateRuns: mine.filter(({ arm }) => arm === 'candidate').length,
      reviewedRuns: this.reviewed.get(terms.id) ?? 0,
      spend: this.spend,
      now: this.now
    })
    this.drawn.push(assignment)
    return assignment
  }

  /** Starts runs of new tasks until one is in the arm. */
  startRunIn(arm: Assignment['arm']): Assignment {
    for (let index = 0; index < 200; index += 1) {
      const assignment = this.startRun(`task-${this.drawn.length}`)
      if (assignment?.arm === arm) {
        return assignment
      }
    }
    throw new Error('no_run_in_arm')
  }
}
