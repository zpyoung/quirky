import { PERSON_NEEDED_PREFIX } from '../../shared/fork-loops/adaptive-observation'
import { agentPlanRelaxations } from '../../shared/fork-loops/loop-agent-plan-changes'
import { loopLimitRelaxations } from '../../shared/fork-loops/loop-budget-changes'
import type { LoopConfig, PauseReason } from '../../shared/fork-loops/loop-types'
import type { LoopAgentPane } from './loop-adaptive-columns'
import { isLoopsOwnAgent, type LoopCaller } from './loop-caller'
import { LoopStoreError, type StoredIteration, type StoredLoop } from './loop-database'
import type { LoopDriverRuntime } from './loop-driver-types'
import { isTurnUnconfirmed } from './loop-unconfirmed-turn'

const OWN_AGENT_REFUSED =
  "A loop's own agent can't change its limits or approve anything for it. Ask the person who runs the loop."
const PAUSE_FIRST = 'Pause the loop first, or raise it in the app.'

/**
 * Keeps a loop from loosening its own limits. This stops an agent that uses the CLI as intended; it
 * is not a security boundary: a process can hide which terminal it runs in, and an agent that wasn't
 * started through Quirky counts as someone else.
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

/** `last` is the newest iteration, for a caller that would send its prompt again. */
export function assertMayResumeLoop(
  args: LoopLimitGuardArgs & { last?: StoredIteration | undefined }
): void {
  const { config, pauseReason, pauseDetail, pauseRequested } = args.loop
  const needsPerson =
    pauseReason === 'measurement-unavailable'
      ? pauseDetail?.includes(PERSON_NEEDED_PREFIX)
      : (pauseReason && WAITS_FOR_PERSON.has(pauseReason)) ||
        isTurnUnconfirmed(args.loop, args.last)
  if (config.adaptive && (pauseRequested || needsPerson)) {
    assertNotOwnAgent(args)
  }
}

/** Whether the host may now do on its own what it had to ask a person about. */
function dropsApproval(before: LoopConfig, after: LoopConfig): boolean {
  const restoresAlone = ({ checkpoints }: LoopConfig): boolean =>
    checkpoints?.recovery === 'automatic'
  return (
    (before.resetApproval !== undefined && !after.resetApproval) ||
    (restoresAlone(after) && !restoresAlone(before))
  )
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
    (isAdaptive && dropsApproval(loop.config, after))
  if (loosens || (isAdaptive && args.isEdit)) {
    assertNotOwnAgent(args)
  }
  const isAnonymousCli =
    caller.kind === 'local-cli' && caller.paneKey === null && caller.terminalHandle === null
  if (loosens && isAdaptive && isAnonymousCli && args.isIterationRunning) {
    refuse(PAUSE_FIRST)
  }
}
