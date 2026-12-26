import type { RaceBinding } from '../../shared/fork-loops/loop-race'
import type { RaceApproach } from '../../shared/fork-loops/loop-race-config'
import type { IterationSettlement } from './iteration-observer'
import type { LoopSessionTotal } from './loop-budget-ledger'
import type { StoredLoop } from './loop-database'

/** One worker's agent, in a terminal and session of its own. */
export type RaceSession = {
  /** What really started, never what was asked for. */
  binding: RaceBinding
  /**
   * Writes the prompt once, composed anew for every try. It throws `LoopPromptOutcomeUnknownError` when the agent may have it;
   * any other error proves that nothing was written. It waits while a person uses the terminal, and
   * throws once `signal` aborts.
   */
  send(compose: () => Promise<string>, signal: AbortSignal): Promise<void>
  /** Follows the turn until it ends, or until `signal` aborts. */
  observe(signal: AbortSignal): Promise<IterationSettlement>
  interrupt(): Promise<void>
  /** Ends the process. True only when the host saw it go. */
  stop(): Promise<boolean>
  /** How long it has waited for a person so far, which its time limit doesn't count. */
  waitedMs(): number
  /** The session's id once it is known. */
  sessionId(): string | null
  /** What the session has used in all; null when nobody can read it. */
  readUsage(): Promise<LoopSessionTotal | null>
}

/** Starts and ends the agents of a race. Each one gets a new terminal and a new session. */
export type RaceSessions = {
  /** Why this agent, model and effort can't work for the loop here now; null when they can. */
  refusal(loop: StoredLoop, approach: RaceApproach): Promise<string | null>
  /** Opens the agent and waits until it can take a prompt. A failure leaves nothing running. */
  open(args: {
    loop: StoredLoop
    approach: RaceApproach
    worktreeId: string
    title: string
    /** Must reach the agent's own environment, so that it can't push by accident. */
    env: Record<string, string>
    signal: AbortSignal
    /** Told when the agent asks something that only a person can answer, and when that is over. */
    onAsking(isAsking: boolean): void
  }): Promise<RaceSession>
  /** Ends whatever still runs in a worktree of an earlier process. True only with proof. */
  closeIn(worktreeId: string, ran: RaceBinding | null): Promise<boolean>
  /** Ends one agent and nothing else in its worktree, which a person may use by now. */
  endLeftBehind(ran: RaceBinding): Promise<boolean>
}
