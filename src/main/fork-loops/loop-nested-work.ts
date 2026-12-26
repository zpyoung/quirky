import type { RpcContext } from '../runtime/rpc/core'
import type { RpcCallerIdentity } from '../runtime/rpc/rpc-caller-identity'
import type { LoopNestedReport } from '../../shared/fork-loops/loop-budget-report'
import type { ProviderSessionCost } from '../usage/provider-session-cost'
import type { LoopBudgetLedger } from './loop-budget-ledger'
import type { LoopBudgetStore } from './loop-budget-store'
import { isLoopsOwnAgent, loopCallerOf, type LoopCaller } from './loop-caller'
import type { LoopAgentPane } from './loop-adaptive-columns'
import type { StoredLoop } from './loop-database'
import type { LoopDriverRuntime } from './loop-driver-types'
import { nestedRefusal, nestedRefusalText, type NestedRefusal } from './loop-nested-admission'
import type { NestedAgents } from './loop-nested-agents'
import { isLetGo, LoopNestedFollowing, NOTHING_SPENT } from './loop-nested-following'
import {
  bindNestedSource,
  dropNestedRun,
  nestedOperationId,
  recordNestedRun
} from './loop-nested-spending'
import { isAtWork, type LoopNestedWorkStore, type NestedSession } from './loop-nested-work-store'
import { LoopStartUnknownError } from './loop-start-refusals'
import { isEnded, type LoopStore } from './loop-store'
import type {
  LoopPayer,
  LoopWorkCause,
  NestedAddress,
  NestedAdmission,
  NestedOrigin,
  NestedRun,
  NestedStart,
  NestedWorkHost
} from './loop-nested-start'

const PERSON_CALLERS: readonly RpcCallerIdentity['kind'][] = ['desktop', 'paired-device']

/** Where a command came from. Everything in it is the caller's claim, so it can only cost it. */
export type NestedCaller = LoopCaller & { chatSessionId: string | null }

export function nestedCallerOf(
  context: Parameters<typeof loopCallerOf>[0] & Pick<RpcContext, 'orchestrationCaller'>
): NestedCaller {
  // most methods only carry the chat's claim, which nobody verified
  const claimed = context.orchestrationCompatibilityEvidence?.agentSessionId
  return {
    ...loopCallerOf(context),
    chatSessionId: context.orchestrationCaller?.sessionId ?? claimed ?? null
  }
}

export type LoopNestedWorkDeps = {
  /** Loops left running by an earlier process are paused before anyone is told that they pay. */
  ensureStarted(): void
  loops: Pick<LoopStore, 'getLoop' | 'listLoops' | 'listIterations'>
  store: LoopNestedWorkStore
  budget: LoopBudgetStore
  ledger: Pick<LoopBudgetLedger, 'readLateUsage' | 'read'>
  agents: NestedAgents
  raceWorkers(loopId: string): readonly (LoopAgentPane & { raceId: string })[]
  runtime: Pick<LoopDriverRuntime, 'getTerminalPtyIdForHandle' | 'getTerminalHandleForPaneKey'>
  changed(loopId: string): void
  now(): number
}

/**
 * Charges a loop for the agents that its own agents start through Quirky, and refuses more of them
 * once the loop ended, is paused or has nothing left.
 */
export class LoopNestedWork implements NestedWorkHost {
  private readonly stopping = new Set<string>()
  private readonly filed = new Set<string>()
  private wasRead = false
  private hasWarned = false
  private readonly following: LoopNestedFollowing

  constructor(private readonly deps: LoopNestedWorkDeps) {
    this.following = new LoopNestedFollowing(deps)
  }

  /** Call once the loops of an earlier process are settled. */
  start(): void {
    this.following.recover()
  }

  close(): void {
    this.following.close()
  }

  /** Decided when a command arrives, because its loop may be stopped before it starts anything. */
  causeOf(caller: NestedCaller): LoopWorkCause {
    const isPerson = PERSON_CALLERS.some((kind) => kind === caller.kind)
    try {
      return { payer: this.payerOf(caller), isPerson, problem: null }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      return { payer: null, isPerson, problem: `Loops can't be read: ${detail}` }
    }
  }

  /** The loop whose agent asked. Work started by started work belongs to the same loop. */
  payerOf(caller: NestedCaller): LoopPayer | null {
    if (!caller.paneKey && !caller.terminalHandle && !caller.chatSessionId) {
      return null
    }
    if (!this.canRead()) {
      return null
    }
    const linked = this.linkTo(caller)
    if (linked) {
      return linked
    }
    const { loops, raceWorkers, runtime } = this.deps
    for (const loop of loops.listLoops()) {
      if (!loop.config.adaptive || (loop.state !== 'running' && loop.state !== 'needs-you')) {
        continue
      }
      const worker = raceWorkers(loop.id).find((pane) =>
        isLoopsOwnAgent(caller, { ...pane, agentPanes: [] }, runtime)
      )
      if (worker) {
        // a race is no part of the attempt before it, so its cost isn't either
        return { loopId: loop.id, n: null, attempt: null, raceId: worker.raceId }
      }
      if (isLoopsOwnAgent(caller, loop, runtime)) {
        const newest = loops.listIterations(loop.id, { limit: 1 }).at(-1)
        return {
          loopId: loop.id,
          n: newest?.n ?? null,
          attempt: newest?.attempt ?? null,
          raceId: null
        }
      }
    }
    return null
  }

  /** The loop that pays for this caller, which is thereby one of its own agents. */
  startedFor(caller: NestedCaller): string | undefined {
    return this.linkTo(caller)?.loopId
  }

  /** Call before a pipeline scope is asked for, so an answer that gets lost still finds its loop. */
  scopeRequested(projectKey: string, operationId: string, { payer, problem }: LoopWorkCause): void {
    if (problem) {
      throw new Error(problem)
    }
    // read here, because once it is granted its lease would be held for work that can't start
    if (this.canRead() && payer) {
      this.deps.store.saveScopeRequest({ projectKey, operationId }, payer, this.deps.now())
    }
  }

  scopeGranted(projectKey: string, operationId: string, leaseId: string): void {
    if (this.canRead()) {
      this.deps.store.linkLease({ projectKey, operationId }, leaseId)
    }
  }

  scopeRefused(projectKey: string, operationId: string): void {
    if (this.canRead()) {
      this.deps.store.dropScopeRequest({ projectKey, operationId })
    }
  }

  /** Files an agent with the loop that pays for it, before it starts. */
  async begin(start: NestedStart): Promise<NestedAdmission> {
    const { origin, cause, continues } = start
    if (cause?.problem) {
      throw new Error(cause.problem)
    }
    const leaseId = origin.kind === 'plugin' ? origin.leaseId : null
    // no loop can pay for it, so loops that can't be read don't hold it up
    if (!cause?.payer && !leaseId && !continues) {
      return { status: 'free' }
    }
    if (!this.canRead()) {
      return { status: 'free' }
    }
    const { store, loops, budget } = this.deps
    const leased =
      origin.kind === 'plugin' && leaseId ? store.leasePayer(origin.projectKey, leaseId) : null
    const linked = continues ? this.linkTo(callerAt(continues)) : null
    const payer = linked ?? leased ?? cause?.payer ?? null
    const loop = payer && loops.getLoop(payer.loopId)
    if (!payer || !loop?.config.adaptive || (continues && this.isOwnAgent(continues, loop))) {
      return { status: 'free' }
    }
    const isPerson = cause?.isPerson ?? false
    // a loop that is being stopped can't take on a new agent of theirs either
    const isEnding = !continues && this.stopping.has(loop.id)
    if (isPerson && (isEnded(loop.state) || isEnding)) {
      // from here on the run is theirs, or its next stage would be refused again
      if (origin.kind === 'plugin' && leaseId) {
        store.releaseLease(origin.projectKey, leaseId)
      }
      if (linked) {
        store.updateSession(linked, { closedAt: this.deps.now() })
      }
      return { status: 'free' }
    }
    // nothing refuses a person, whose chat may be held shut while it is replaced
    if (!isPerson) {
      await this.following.refresh(loop.id)
    }
    const joining =
      continues && !linked
        ? { ...continues, before: await this.costBefore(continues, start.agent) }
        : null
    // asked before, whose outcome nobody learned
    const earlier = linked ?? store.sessionAskedBy(loop.id, origin)
    const opId = earlier?.opId ?? nestedOperationId(payer, origin)
    const refusal = budget.update(loop.id, (transaction) => {
      const refused = this.refusalOf(transaction.loop.id)
      if (refused && !isPerson) {
        if (!this.filed.has(opId)) {
          transaction.refused(`refused another agent: ${refused}`)
        }
        return refused
      }
      if (!linked) {
        recordNestedRun(transaction, opId, payer, this.deps.now())
        this.saveStarting({ ...start, payer, opId, address: joining })
      }
      return null
    })
    if (refusal) {
      this.filed.add(opId)
      if (earlier && !linked && earlier.lastSeen !== 'exited') {
        throw new LoopStartUnknownError()
      }
      return { status: 'refused', reason: nestedRefusalText(refusal, leaseId !== null) }
    }
    const run = { loopId: loop.id, opId }
    this.following.starting(run)
    const known = { isLinked: linked !== null, isRepeated: earlier !== null }
    return { status: 'paid', run: this.runOf(run, origin, joining, known) }
  }

  /** Why the agent of this chat may use no more; null for a chat no loop pays for. */
  chatRefusal(chatSessionId: string): NestedRefusal | null {
    const linked = this.canRead() ? this.linkTo({ ...NOBODY, chatSessionId }) : null
    const loop = linked && this.deps.loops.getLoop(linked.loopId)
    if (loop && !loop.config.adaptive) {
      return null
    }
    // only a person starts one again that ended with its loop
    const isTheirs = linked?.stop === 'proven' && isAtWork(linked.lastSeen)
    return linked && !isTheirs ? this.refusalOf(linked.loopId, linked.opId) : null
  }

  correctionRefusal(chatSessionId: string): 'stopped' | 'cost-limit' | null {
    const refusal = this.chatRefusal(chatSessionId)
    return refusal && (refusal === 'ended' || refusal === 'paused' ? 'stopped' : 'cost-limit')
  }

  /** Reads what this chat has cost by now, if a loop pays for it. */
  async readChat(chatSessionId: string): Promise<void> {
    const linked = this.canRead() ? this.linkTo({ ...NOBODY, chatSessionId }) : null
    if (linked) {
      await this.following.refresh(linked.loopId, { readsAll: true })
    }
  }

  /** Looks at every started agent of the loop and charges what it has cost by now. */
  refresh(loopId: string, options?: { readsAll: boolean }): Promise<void> {
    return this.following.refresh(loopId, options)
  }

  /** A cost limit can't be judged while an agent still spends from it. */
  mustWaitFor(loop: StoredLoop): boolean {
    const isLimited = (loop.config.adaptive && loop.config.caps.maxCostUsd) !== undefined
    return isLimited && this.deps.ledger.read(loop).atWork.size > 0
  }

  /** Nothing more starts from here on. The agents are stopped once the loop has ended. */
  stopRequested(loopId: string): void {
    this.stopping.add(loopId)
    for (const session of this.deps.store.openSessions(loopId)) {
      if (session.lastSeen !== 'exited') {
        this.deps.store.updateSession(session, { stop: 'requested' })
      }
    }
  }

  /** A loop that crashed while it was being stopped goes on. */
  resumed(loopId: string): void {
    this.stopping.delete(loopId)
    this.following.withdrawStops(loopId)
  }

  loopEnded(loopId: string): void {
    this.stopping.delete(loopId)
    this.following.loopEnded(loopId)
  }

  report(loopId: string): LoopNestedReport {
    const sessions = this.deps.store.sessionsOf(loopId)
    const open = sessions.filter(({ closedAt }) => closedAt === null)
    return {
      working: open.filter(
        ({ lastSeen, stop }) =>
          stop !== 'unproven' && ['starting', 'working', 'waiting'].includes(lastSeen)
      ).length,
      unverified: open.filter(
        ({ lastSeen, stop }) =>
          lastSeen === 'unknown' || (stop === 'unproven' && lastSeen !== 'exited')
      ).length,
      agents: Object.fromEntries(
        sessions.map(({ opId, agent, origin, address }) => [
          opId,
          {
            agent,
            startedAs:
              origin.kind === 'plugin' && origin.leaseId !== null
                ? ('pipeline-stage' as const)
                : address?.surface === 'chat'
                  ? ('chat' as const)
                  : ('terminal' as const)
          }
        ])
      )
    }
  }

  /**
   * False while this process never could read its loops: none of them runs then, so they hold up
   * nobody else's work. Once they were read, a failure is an error, because one may run.
   */
  private canRead(): boolean {
    try {
      this.deps.ensureStarted()
    } catch (error) {
      this.warnOnce(error)
    }
    try {
      this.deps.store.openSessions()
      this.wasRead = true
    } catch (error) {
      if (this.wasRead) {
        throw error
      }
      this.warnOnce(error)
    }
    return this.wasRead
  }

  private warnOnce(error: unknown): void {
    if (!this.hasWarned) {
      console.warn('[loops] could not be read, so agents they pay for may go uncounted:', error)
    }
    this.hasWarned = true
  }

  /** Its own turns are charged as such already. */
  private isOwnAgent(address: NestedAddress, loop: StoredLoop): boolean {
    const { runtime, raceWorkers } = this.deps
    return isLoopsOwnAgent(callerAt(address), loop, runtime, raceWorkers(loop.id))
  }

  private refusalOf(loopId: string, except?: string): NestedRefusal | null {
    const loop = this.deps.loops.getLoop(loopId)
    if (!loop) {
      return 'ended'
    }
    const { state, atWork } = this.deps.budget.read(loop)
    return nestedRefusal({
      loop,
      state,
      atWork: except === undefined ? atWork : new Set([...atWork, except]),
      isStopping: this.stopping.has(loopId)
    })
  }

  private linkTo(caller: NestedCaller): NestedSession | null {
    const chat = caller.chatSessionId && this.deps.agents.leadOf(caller.chatSessionId)
    return (
      this.deps.store.openSessions().find((session) => {
        const { address } = session
        if (!address || isLetGo(session, this.deps.now())) {
          return false
        }
        const { surface, sessionId, handle, paneKey } = address
        return surface === 'chat'
          ? sessionId === chat
          : (handle === caller.terminalHandle && caller.terminalHandle !== null) ||
              isLoopsOwnAgent(caller, { paneKey, ptyId: null, agentPanes: [] }, this.deps.runtime)
      }) ?? null
    )
  }

  /** The agent's total before it gets more to do; unknown is not zero. */
  private async costBefore(address: NestedAddress, agent: string): Promise<ProviderSessionCost> {
    const { agents } = this.deps
    const source = agents.sourceOf({ address, agent })
    const total =
      source && (await agents.costOf({ address, agent }, source.sourceKey).catch(() => null))
    return total ?? { costUsd: null, isPartial: true }
  }

  private saveStarting({
    payer,
    opId,
    origin,
    agent,
    model,
    address
  }: NestedStart & {
    payer: LoopPayer
    opId: string
    /** Known before the start only for an agent that is there already. */
    address: NestedAddress | null
  }): void {
    const { store, now } = this.deps
    if (store.session(payer.loopId, opId)) {
      store.updateSession(
        { loopId: payer.loopId, opId },
        { lastSeen: 'starting', stop: null, closedAt: null, ...(address ? { address } : {}) }
      )
      return
    }
    store.addSession({
      ...payer,
      opId,
      origin,
      address,
      agent,
      model,
      lastSeen: 'starting',
      finalMicros: null,
      finalSeenAt: null,
      stop: null,
      closedAt: null,
      createdAt: now()
    })
  }

  private runOf(
    run: Pick<NestedSession, 'loopId' | 'opId'>,
    origin: NestedOrigin,
    joining: NestedAddress | null,
    { isLinked, isRepeated }: { isLinked: boolean; isRepeated: boolean }
  ): NestedRun {
    const { store, budget, agents, changed } = this.deps
    const settle = (): void => {
      this.following.settled(run)
      changed(run.loopId)
    }
    const lost = (): void => {
      if (!store.session(run.loopId, run.opId)?.address) {
        store.updateSession(run, { lastSeen: 'unknown' })
      }
      settle()
    }
    return {
      started: async (known) => {
        const placed = joining ?? known
        const found = placed ? null : await agents.find(origin).catch(() => null)
        const address =
          placed ?? (found !== null && typeof found === 'object' ? found.address : null)
        let isStopped: boolean
        try {
          isStopped = budget.update(run.loopId, (transaction) => {
            const session = store.session(run.loopId, run.opId)
            if (session && !isLinked) {
              const source = address && agents.sourceOf({ address, agent: session.agent })
              if (source) {
                bindNestedSource(
                  transaction,
                  run.opId,
                  source.sourceKey,
                  joining?.before ?? NOTHING_SPENT
                )
              }
            }
            // whoever started it for a plugin stops it; nobody else does it for a command
            const stop = session?.stop
              ? origin.kind === 'direct'
                ? 'requested'
                : 'unproven'
              : null
            store.updateSession(run, {
              ...(address && !isLinked ? { address } : {}),
              lastSeen: !address ? 'unknown' : isLinked || joining ? 'working' : 'starting',
              finalMicros: null,
              finalSeenAt: null,
              stop
            })
            return stop !== null || isEnded(transaction.loop.state)
          })
        } finally {
          // otherwise nobody would look it up again, and its loop would wait for good
          settle()
        }
        if (isStopped && origin.kind === 'direct') {
          this.following.loopEnded(run.loopId)
        }
        return !isStopped
      },
      notStarted: () => {
        // an earlier request for the same agent may still have started it
        if (isRepeated) {
          return lost()
        }
        // an agent that the loop paid for before is looked at again instead
        if (joining || !store.session(run.loopId, run.opId)?.address) {
          budget.update(run.loopId, (transaction) => {
            store.removeSession(run)
            dropNestedRun(transaction, run.opId)
          })
        }
        settle()
      },
      lost
    }
  }
}

const NOBODY: NestedCaller = {
  kind: 'unknown',
  paneKey: null,
  terminalHandle: null,
  chatSessionId: null
}

function callerAt({ surface, sessionId, handle, paneKey }: NestedAddress): NestedCaller {
  return surface === 'chat'
    ? { ...NOBODY, chatSessionId: sessionId }
    : { ...NOBODY, paneKey, terminalHandle: handle }
}
