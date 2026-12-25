import { agentPlanRelaxations } from '../../shared/fork-loops/loop-agent-plan-changes'
import { loopLimitRelaxations } from '../../shared/fork-loops/loop-budget-changes'
import type { LoopConfig, PauseReason } from '../../shared/fork-loops/loop-types'
import type { LoopAgentPane } from './loop-adaptive-columns'
import { isLoopsOwnAgent, type LoopCaller } from './loop-caller'
import { LoopStoreError, type StoredLoop } from './loop-database'
import type { LoopDriverRuntime } from './loop-driver-types'

const OWN_AGENT_REFUSED =
  "A loop's own agent can't change its limits or approve anything for it. Ask the person who runs the loop."
const PAUSE_FIRST = 'Pause the loop first, or raise it in the app.'

/**
 * Keeps a loop from loosening its own limits. This stops an agent that uses the CLI as intended; it
 * is not a security boundary: a process can hide which terminal it runs in, and an agent that the
 * loop's agent started in another terminal counts as someone else.
 */
type LoopLimitGuardArgs = {
  loop: StoredLoop
  /** Absent for the host's own calls. */
  caller: LoopCaller | undefined
  /** The panes of this loop's race workers, which are its own agents too. */
  raceWorkers?: readonly LoopAgentPane[]
  runtime: Pick<LoopDriverRuntime, 'getTerminalPtyIdForHandle' | 'getTerminalHandleForPaneKey'>
}

function refuse(message: string): never {
  throw new LoopStoreError('loop_limit_refused', message)
}

/** Approvals and accepted usage always need someone other than an agent the loop started. */
export function assertNotOwnAgent({
  loop,
  caller,
  raceWorkers,
  runtime
}: LoopLimitGuardArgs): void {
  if (caller && isLoopsOwnAgent(caller, loop, runtime, raceWorkers)) {
    refuse(OWN_AGENT_REFUSED)
  }
}

/** Pauses that wait for a person to resume, review or answer, which the loop's own agent can't do. */
const WAITS_FOR_PERSON: ReadonlySet<PauseReason> = new Set([
  'user',
  'no-progress',
  'agent-blocked',
  'protected-path',
  'ask-before-next',
  'agent-decide',
  'checkpoint-recovery',
  'handoff'
])

export function assertMayResumeLoop(args: LoopLimitGuardArgs): void {
  const { config, pauseReason, pauseRequested } = args.loop
  if (config.adaptive && (pauseRequested || (pauseReason && WAITS_FOR_PERSON.has(pauseReason)))) {
    assertNotOwnAgent(args)
  }
}

export function assertMayEditLoop(
  args: LoopLimitGuardArgs & {
    after: LoopConfig
    addsIterations?: boolean
    isEdit: boolean
    isIterationRunning: boolean
  }
): void {
  const { loop, caller, after, addsIterations = false } = args
  if (!caller) {
    return
  }
  const isAdaptive = loop.config.adaptive !== undefined
  const loosens =
    addsIterations ||
    loopLimitRelaxations(loop.config, after).length > 0 ||
    agentPlanRelaxations(loop.config.agents, after.agents).length > 0 ||
    (isAdaptive && loop.config.resetApproval !== undefined && !after.resetApproval)
  if (loosens || (isAdaptive && args.isEdit)) {
    assertNotOwnAgent(args)
  }
  const isAnonymousCli =
    caller.kind === 'local-cli' && caller.paneKey === null && caller.terminalHandle === null
  if (loosens && isAdaptive && isAnonymousCli && args.isIterationRunning) {
    refuse(PAUSE_FIRST)
  }
}
