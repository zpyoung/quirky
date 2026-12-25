import { evidenceScopeOf, queueClaimKey } from '../../shared/fork-loops/adaptive-evidence-groups'
import type { LoopAgentBinding } from '../../shared/fork-loops/loop-agent-plan'
import {
  AGENT_DID_NOT_STOP,
  type LoopChangeDetail
} from '../../shared/fork-loops/loop-agent-change-detail'
import type { LoopFinding } from '../../shared/fork-loops/loop-finding'
import type {
  LoopAgentChange,
  LoopAgentChangeStore,
  LoopChangeBasis,
  LoopChangeTrigger,
  NewLoopAgentChange
} from './loop-agent-change-store'
import { actingLoop, sessionBindingOf, type LoopSessionPane } from './loop-agent-sessions'
import type { LoopBudgetLedger } from './loop-budget-ledger'
import type { StoredLoop } from './loop-database'
import type { LoopStore } from './loop-store'
import type { LoopWorkerHandoffPort } from './loop-worker-handoff'

/** What a change does to terminals. Each call may be the last thing this process does. */
export type LoopAgentChangePorts = {
  /** Starts an agent without a prompt and leaves every other tab open. Throws when it can't. */
  launch(loop: StoredLoop): Promise<LoopSessionPane>
  /** Waits for its composer. A start-up dialog is a person's to answer, however long that takes. */
  awaitReady(
    loop: StoredLoop,
    pane: LoopSessionPane,
    signal: AbortSignal
  ): Promise<'ready' | 'crashed' | 'aborted'>
  /** Whether someone types in it, it waits for an answer, or its agent works. */
  isInUse(pane: LoopSessionPane): boolean
  /** Ends the agent's process. `unknown` when the host has lost track of it. */
  stop(pane: LoopSessionPane): Promise<'gone' | 'running' | 'unknown'>
  /** Closes a terminal that nobody has used; false when it stays open. */
  closeUnused(pane: LoopSessionPane): Promise<boolean>
  isLive(pane: LoopSessionPane): boolean
}

export type LoopAgentChangeControl = {
  /** Aborts when a person pauses or stops the loop, and when Quirky closes. */
  signal: AbortSignal
  /** Quirky is closing, so nothing more may be stored: the next start settles the change. */
  isClosing(): boolean
}

export type LoopAgentChangeRequest = {
  step: 'reset' | 'rotate'
  /** `binding` is null for the loop's own agent, which is started as the person set it up. */
  to: { member: string; binding: LoopAgentBinding | null; permission: string | null }
  trigger: LoopChangeTrigger
  skipped: NewLoopAgentChange['skipped']
}

/** No prompt may be sent until a change is `changed` or `kept`. */
export type LoopAgentChangeResult =
  /** Another agent or session works now. `note` belongs in its first prompt. */
  | { kind: 'changed'; note: string[] }
  /** The old agent still works. The loop should decide again. */
  | { kind: 'kept'; state: 'failed' | 'abandoned'; detail: string }
  /** Nothing was started. */
  | { kind: 'refused'; reason: string }
  /** The old agent may still run: pause for a person, with this detail. */
  | { kind: 'blocked'; detail: typeof AGENT_DID_NOT_STOP }
  | { kind: 'closing' }

type ChangerDeps = {
  loops: Pick<LoopStore, 'getLoop' | 'updateLoop' | 'listQueue'>
  agents: LoopAgentChangeStore
  ledger?: Pick<LoopBudgetLedger, 'chargeReset' | 'resetsLeft'>
  handoff: LoopWorkerHandoffPort
  openFindings(loop: StoredLoop): LoopFinding[]
  ports: LoopAgentChangePorts
}

const CLOSING = { kind: 'closing' } as const

/**
 * Replaces the session or the agent of a loop, between iterations. The new agent is started first and
 * gets no prompt until the host saw the old one end, so two agents never work at once. Each state is
 * stored before what it does, and `settle` finishes or drops a change that a restart cut short.
 */
export class LoopAgentChanger {
  constructor(private readonly deps: ChangerDeps) {}

  /** What a change taken now would be decided about. */
  basisOf(loop: StoredLoop): LoopChangeBasis {
    const queue = this.deps.loops.listQueue(loop.id)
    const item = queue.find(({ state }) => state === 'in-flight')
    return {
      scope: evidenceScopeOf(loop.config, queue),
      claim: item ? queueClaimKey(item) : null,
      objectiveRevision: loop.objective?.revision ?? 0,
      configRevision: loop.revisions.config,
      restoreEpoch: loop.restoreEpoch,
      afterN: loop.iterationsCompleted
    }
  }

  async change(
    loopId: string,
    { step, to, trigger, skipped }: LoopAgentChangeRequest,
    control: LoopAgentChangeControl
  ): Promise<LoopAgentChangeResult> {
    const { agents, handoff, openFindings, ports } = this.deps
    const loop = this.loop(loopId)
    const from = agents.working(loopId)
    if (!from) {
      throw new Error(`Loop ${loopId} has no agent session to change from`)
    }
    const { member, binding: chosen, permission } = to
    const binding = sessionBindingOf(loop, member, chosen && { binding: chosen, permission })
    const prepared = handoff.prepare({
      step,
      from,
      to: { member, binding },
      findings: openFindings(loop)
    })
    if (!prepared.ok) {
      return { kind: 'refused', reason: prepared.reason }
    }
    const change = agents.begin(
      loopId,
      { ...this.basisOf(loop), step, toMember: member, trigger, skipped },
      binding
    )
    const acting = actingLoop(loop, { member, binding })
    let pane: LoopSessionPane
    try {
      pane = await ports.launch(acting)
    } catch (error) {
      if (control.isClosing()) {
        return CLOSING
      }
      const detail = error instanceof Error ? error.message : String(error)
      agents.ended(loopId, change, { state: 'failed', detail }, { state: 'failed', detail })
      return { kind: 'kept', state: 'failed', detail }
    }
    if (control.isClosing()) {
      return CLOSING
    }
    agents.launched(loopId, change, pane)
    const readiness = await ports.awaitReady(acting, pane, control.signal)
    if (control.isClosing()) {
      return CLOSING
    }
    if (readiness === 'crashed') {
      return this.drop(loopId, change, 'failed', 'did-not-start', control)
    }
    const moved =
      readiness === 'aborted' || control.signal.aborted
        ? 'pause-or-stop'
        : this.whatMoved(loopId, change)
    if (moved) {
      return this.drop(loopId, change, 'abandoned', moved, control)
    }
    agents.atomically(() => {
      agents.releasing(loopId, change)
      this.charge(loopId, change)
    })
    return this.release(loopId, change, control, prepared.note)
  }

  /**
   * Settles what a restart or a pause left of a change, before the loop decides anything. Null when
   * nothing was open.
   */
  async settle(
    loopId: string,
    control: LoopAgentChangeControl
  ): Promise<LoopAgentChangeResult | null> {
    const { agents, ports } = this.deps
    agents.adoptPane(this.loop(loopId))
    const change = agents.open(loopId)
    if (!change) {
      return null
    }
    if (agents.working(loopId)?.seq !== change.fromSession) {
      return this.drop(loopId, change, 'abandoned', 'session-changed', control)
    }
    if (change.state === 'launching' || change.state === 'launched') {
      return this.drop(loopId, change, 'abandoned', 'interrupted', control)
    }
    const old = agents.session(loopId, change.fromSession)
    // nobody was told yet that this terminal would be closed
    if (change.state === 'releasing' && old && ports.isLive(old) && ports.isInUse(old)) {
      return this.block(loopId, change)
    }
    return this.release(loopId, change, control, [])
  }

  /** Drops an open change of a loop a person has stopped. The old agent is left as it is. */
  async abandon(loopId: string, control: LoopAgentChangeControl): Promise<void> {
    const change = this.deps.agents.open(loopId)
    if (change) {
      await this.drop(loopId, change, 'abandoned', 'loop-stopped', control)
    }
  }

  /** What makes the change pointless or unsafe by now. Starting an agent can take minutes. */
  private whatMoved(loopId: string, change: LoopAgentChange): LoopChangeDetail | null {
    const { agents, ledger, ports } = this.deps
    const loop = this.loop(loopId)
    const now = this.basisOf(loop)
    const old = agents.session(loopId, change.fromSession)
    if (loop.pauseRequested) {
      return 'pause-or-stop'
    }
    if (old?.state !== 'active') {
      return 'session-changed'
    }
    if (now.claim !== change.claim || now.scope !== change.scope) {
      return 'queue-changed'
    }
    if (now.objectiveRevision !== change.objectiveRevision) {
      return 'goal-changed'
    }
    if (now.configRevision !== change.configRevision) {
      return 'settings-changed'
    }
    if (now.restoreEpoch !== change.restoreEpoch) {
      return 'files-restored'
    }
    if (change.trigger.kind !== 'settings' && ledger?.resetsLeft(loop) === 0) {
      return 'reset-limit'
    }
    return ports.isInUse(old) ? 'old-agent-in-use' : null
  }

  private charge(loopId: string, { seq, trigger }: LoopAgentChange): void {
    if (trigger.kind !== 'settings') {
      this.deps.ledger?.chargeReset(loopId, seq)
    }
  }

  /** Ends the old agent and hands over. Doing it again after a crash changes nothing twice. */
  private async release(
    loopId: string,
    change: LoopAgentChange,
    control: LoopAgentChangeControl,
    note: string[]
  ): Promise<LoopAgentChangeResult> {
    const { agents, loops, ports } = this.deps
    const old = agents.session(loopId, change.fromSession)
    const next = agents.session(loopId, change.toSession ?? 0)
    if (!old || !next) {
      throw new Error(
        `Agent change ${change.seq} of loop ${loopId} names a session that is missing`
      )
    }
    const end = await ports.stop(old)
    if (control.isClosing()) {
      return CLOSING
    }
    const isConfirmed = end === 'unknown' && change.isConfirmedByPerson
    if (end !== 'gone' && !isConfirmed) {
      return this.block(loopId, change)
    }
    const { tabId, paneKey, ptyId } = next
    agents.atomically(() => {
      this.charge(loopId, change)
      agents.done(loopId, change, isConfirmed ? 'confirmed-by-person' : 'exited')
      loops.updateLoop(
        loopId,
        // an empty pane makes the next iteration start this member again
        ports.isLive(next) ? { tabId, paneKey, ptyId } : { tabId: null, paneKey: null, ptyId: null }
      )
    })
    return { kind: 'changed', note }
  }

  private block(loopId: string, change: LoopAgentChange): LoopAgentChangeResult {
    this.deps.agents.blocked(loopId, change, AGENT_DID_NOT_STOP)
    return { kind: 'blocked', detail: AGENT_DID_NOT_STOP }
  }

  /** Ends a change that keeps the old agent, and the new one's terminal unless someone uses it. */
  private async drop(
    loopId: string,
    change: LoopAgentChange,
    state: 'failed' | 'abandoned',
    detail: LoopChangeDetail,
    control: LoopAgentChangeControl
  ): Promise<LoopAgentChangeResult> {
    const { agents, ports } = this.deps
    const next = agents.session(loopId, change.toSession ?? 0)
    if (!next?.ptyId) {
      agents.ended(
        loopId,
        change,
        { state, detail: 'start-interrupted' },
        {
          state: 'lost',
          detail: 'start-interrupted'
        }
      )
      return { kind: 'kept', state, detail: 'start-interrupted' }
    }
    const isClosed = await ports.closeUnused(next)
    if (control.isClosing()) {
      return CLOSING
    }
    agents.ended(
      loopId,
      change,
      { state, detail },
      state === 'failed'
        ? { state: 'failed', detail: isClosed ? detail : 'tab-left-open' }
        : isClosed
          ? { state: 'released', detail }
          : { state: 'lost', detail: 'tab-left-open' }
    )
    return { kind: 'kept', state, detail }
  }

  private loop(loopId: string): StoredLoop {
    const loop = this.deps.loops.getLoop(loopId)
    if (!loop) {
      throw new Error(`Loop ${loopId} not found`)
    }
    return loop
  }
}
