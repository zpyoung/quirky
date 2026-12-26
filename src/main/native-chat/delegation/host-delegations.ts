// Work a lead agent hands to specialists. One delegation is one consult whose peers each run one task
// under a grant the host keeps, and one tree in the ledger that is closed when the lead has the
// results. The lead decides what to use: nothing here changes its workspace.

import { isLimitedAgentSession } from '../../../shared/agent-session-launch-bounds'
import type { AgentSessionExecutionLocation } from '../../../shared/agent-session-record'
import { peerColorForKey, type ResolvedPeer } from '../../../shared/consult/consult-saved-peer'
import { delegatedPeerKey, DELEGATION_LIMITS } from '../../../shared/delegation/delegated-task'
import { runKeyedSerializedOperation } from '../../cli/keyed-promise-queue'
import { budgetQuestionItemId } from '../consult/consult-budget'
import { dropLeadNote, queueLeadNote } from '../consult/consult-lead-delivery'
import { notifyConsultChanged, type Consult } from '../consult/consult-model'
import type { ConsultSessionLifecycle } from '../consult/consult-session-lifecycle-hooks'
import type { LeadReplacement } from '../consult/lead-replacement'
import { waitForConsultEnvelope } from '../consult/consult-wait-envelope'
import { answerHostQuestion } from '../consult/host-question-prompts'
import type { ChatDelegation, DelegationAnswer, DelegationStart } from './chat-delegation'
import { removeLeftoverCopies, workspaceTree } from './delegated-copies'
import { endDelegatedPrograms } from './delegated-programs'
import { delegatedTasksFolder } from './delegated-task-guard'
import { delegatedSessions, planDelegatedTask } from './delegated-task-plan'
import {
  budgetMicros,
  DelegatedTaskRun,
  type DelegatedTaskPlan,
  type DelegationHostPorts
} from './delegated-task-run'
import { DelegationLedger, type LedgerRoot } from './delegation-ledger'
import { DelegationReports } from './delegation-reports'
import { ALONE_WITHOUT_REVIEW, delegatedTaskName, delegationStatusText } from './delegation-results'

type Delegation = {
  root: LedgerRoot
  leadSessionId: string
  /** The lead's agent as it asked. */
  agent: string
  background: boolean
  /** Null for one that was over before this start of Quirky. */
  consult: Consult | null
  settled: boolean
  /** The foreground tool call it belongs to: stopping that call stops it. */
  startedBy: string | null
  /** The tool call that waits for the results. */
  waiter: string | null
  /** The results are in that call's answer. */
  handed: boolean
  /** Settles once every task is recorded as ended. */
  over: Promise<void>
}

const WAIT_MS = 30_000

const refused = (reason: string): DelegationAnswer => ({
  status: 'refused',
  text: `${reason} ${ALONE_WITHOUT_REVIEW}`
})

const NOT_OWED: DelegationAnswer = {
  status: 'refused',
  text: 'No such results wait for you in this chat. What you had already is on its cards.'
}

const ENDED = refused('Quirky ended this delegation while you waited for it.')

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

export class HostDelegations {
  private readonly ledger: DelegationLedger
  private readonly reports: DelegationReports
  /** Those whose results the lead does not have yet. */
  private readonly delegations = new Map<string, Delegation>()
  private readonly starting = new Map<string, Promise<void>>()
  /** Aborted when a chat is closed or rewound: what its agent asked for before that never starts. */
  private readonly asking = new Map<string, AbortController>()

  constructor(private readonly ports: DelegationHostPorts) {
    this.ledger = new DelegationLedger(ports.journalDatabase, () => ports.engine.ports.now())
    this.reports = new DelegationReports(ports, this.ledger)
  }

  /** Null for a session that may not delegate: one that works for another chat. */
  private of(sessionId: string): ChatDelegation | null {
    const refusal = this.ports.engine.callerRefusal({ kind: 'agent', sessionId }, sessionId)
    return refusal
      ? null
      : {
          // one at a time, so two calls stay under the limit together
          start: (request, signal) => {
            const asked = AbortSignal.any([signal, this.askedNow(sessionId)])
            return runKeyedSerializedOperation(this.starting, sessionId, () =>
              this.start(sessionId, request, asked)
            )
          },
          results: (request, signal) => this.results(sessionId, request, signal),
          // behind a start on its way, which it may be about
          stop: (target) =>
            runKeyedSerializedOperation(this.starting, sessionId, () =>
              this.stop(sessionId, target)
            ),
          toolEnded: (callId, isError) => this.toolEnded(sessionId, callId, isError),
          leadStopped: () => {
            for (const delegation of this.ofLead(sessionId)) {
              this.stopWaiting(delegation)
            }
          }
        }
  }

  private askedNow(leadSessionId: string): AbortSignal {
    const asking = this.asking.get(leadSessionId) ?? new AbortController()
    this.asking.set(leadSessionId, asking)
    return asking.signal
  }

  /** Runs `end` once no start is on its way, so that it finds everything there is to stop. */
  private afterStarts<T>(leadSessionId: string, end: () => Promise<T>): Promise<T> {
    this.asking.get(leadSessionId)?.abort()
    this.asking.delete(leadSessionId)
    return runKeyedSerializedOperation(this.starting, leadSessionId, end)
  }

  private ofLead(leadSessionId: string): Delegation[] {
    return [...this.delegations.values()].filter((each) => each.leadSessionId === leadSessionId)
  }

  private async start(
    leadSessionId: string,
    request: DelegationStart,
    signal: AbortSignal
  ): Promise<DelegationAnswer> {
    const { engine } = this.ports
    const lead = engine.ports.store.getRecord(leadSessionId)
    const workspace = await this.ports.workspaceFolder(leadSessionId)
    if (!lead || workspace === null) {
      return refused('This chat has no workspace here to delegate in.')
    }
    // Its bounds hold its own program only, so a specialist would work outside them.
    if (isLimitedAgentSession(lead)) {
      return refused(
        'This chat was started with limits or without the person’s own settings, and they would not hold a specialist.'
      )
    }
    const replayed = engine.replayed(leadSessionId, request.callId)
    if (replayed !== undefined) {
      const earlier = this.delegations.get(replayed)
      return earlier ? this.status(earlier) : NOT_OWED
    }
    const running = this.ofLead(leadSessionId)
      .filter(({ settled }) => !settled)
      .reduce((sum, { consult }) => sum + (consult?.runs.size ?? 0), 0)
    if (running + request.tasks.length > DELEGATION_LIMITS.running) {
      return refused(`At most ${DELEGATION_LIMITS.running} tasks run at once, and ${running} do.`)
    }
    const plans: DelegatedTaskPlan[] = []
    for (const task of request.tasks) {
      const plan = await planDelegatedTask(
        this.ports,
        leadSessionId,
        workspace,
        task,
        request.leadTools
      )
      if (typeof plan === 'string') {
        return refused(`“${task.title}” can’t be delegated: ${plan}`)
      }
      plans.push(plan)
    }
    const leadModel = await this.ports.leadModel(leadSessionId).catch(() => null)
    const peers: ResolvedPeer[] = []
    for (const { id, request: task } of plans) {
      const key = delegatedPeerKey(id)
      const model = task.model ?? leadModel
      if (!model) {
        return refused(`Quirky doesn’t know your model yet. Name one for “${task.title}”.`)
      }
      peers.push({
        key,
        name: delegatedTaskName(task.kind, task.title),
        agent: lead.provider,
        model,
        effort: null,
        color: peerColorForKey(key),
        saved: false
      })
    }
    const root = { id: engine.ports.randomId(), projectKey: projectKeyOf(lead.location) }
    let start: ReturnType<typeof workspaceTree> | null = null
    const context = {
      ports: this.ports,
      ledger: this.ledger,
      root,
      workspace,
      background: request.background,
      start: () => (start ??= workspaceTree(workspace))
    }
    const turnScope = await engine.writer.leadTurnScope(leadSessionId)
    const unpaid = await engine.ports.payer?.startRefusal(leadSessionId)
    if (unpaid || signal.aborted) {
      return refused(unpaid ?? 'This call or its chat was closed before anything started.')
    }
    try {
      this.ledger.open(
        root,
        { sessionId: leadSessionId, hostId: lead.location.executionHostId },
        plans.map(({ id, request: task }) => ({
          id,
          role: request.background ? 'background' : 'required',
          reviews: task.kind === 'review',
          workspaceId: task.kind === 'edit' ? `copy:${id}` : lead.location.workspaceId,
          writes: task.kind === 'edit',
          budgetMicros: budgetMicros(task)
        }))
      )
    } catch (error) {
      return refused(`Quirky couldn’t record the delegation: ${errorText(error)}.`)
    }
    const consult = engine.begin({
      consultId: root.id,
      leadSessionId,
      operationId: request.callId,
      askedBy: 'lead',
      brief: plans.map(({ request: { title } }) => title).join('; '),
      peers,
      fresh: false,
      effort: null,
      turnScope,
      tasks: new Map(
        plans.map((plan) => [delegatedPeerKey(plan.id), new DelegatedTaskRun(context, plan)])
      )
    })
    const delegation: Delegation = {
      root,
      leadSessionId,
      agent: lead.provider,
      background: request.background,
      consult,
      settled: false,
      startedBy: request.background ? null : request.callId,
      waiter: request.background ? null : request.callId,
      handed: false,
      over: Promise.resolve()
    }
    this.delegations.set(root.id, delegation)
    await engine.startLeadConsult(consult)
    delegation.over = this.follow(delegation, consult).catch((error: unknown) =>
      this.warn('a delegation could not be settled', root.id, error)
    )
    return this.status(delegation)
  }

  /** Until every task is over, then owes the lead the results. */
  private async follow(delegation: Delegation, consult: Consult): Promise<void> {
    const { now } = this.ports.engine.ports
    let ended = await waitForConsultEnvelope(consult, WAIT_MS, now)
    while (ended.status === 'pending') {
      ended = await waitForConsultEnvelope(consult, WAIT_MS, now)
    }
    if (ended.status === 'declined') {
      for (const { id } of this.ledger.view(delegation.root)?.children ?? []) {
        this.ledger.ended(delegation.root, id, {
          outcome: 'cancelled',
          proof: 'not-sent',
          costMicros: null
        })
      }
    }
    delegation.settled = true
    if (delegation.waiter === null) {
      await this.owe(delegation)
    }
    notifyConsultChanged(consult)
  }

  /** Puts the results ahead of the lead's next message. */
  private async owe(delegation: Delegation): Promise<void> {
    const { root, leadSessionId } = delegation
    const text = await this.reports.resultsText(delegation)
    if (delegation.waiter === null && this.delegations.get(root.id) === delegation) {
      queueLeadNote(leadSessionId, noteId(root.id), text, () => void this.delivered(delegation))
    }
  }

  /** Never rejects: nothing waits for a delivery whose record can't be written any more. */
  private async delivered({ root, leadSessionId }: Delegation): Promise<void> {
    this.delegations.delete(root.id)
    try {
      if (!this.ledger.delivered(root)) {
        // it stays open until its programs are proven gone, and must not be told again then
        await this.markTold(root, leadSessionId)
      }
    } catch (error) {
      this.warn('a delivery could not be recorded', root.id, error)
    }
  }

  private async markTold({ id }: LedgerRoot, leadSessionId: string): Promise<void> {
    const { store, now } = this.ports.engine.ports
    for (const { sessionId } of delegatedSessions(this.ports.engine, leadSessionId, id)) {
      await store.updatePeerOf(sessionId, (peerOf) =>
        peerOf.task ? { ...peerOf, task: { ...peerOf.task, toldAt: now() } } : peerOf
      )
    }
  }

  private stopWaiting(delegation: Delegation): void {
    if (delegation.waiter === null) {
      return
    }
    delegation.waiter = null
    delegation.handed = false
    if (delegation.settled) {
      void this.owe(delegation).catch((error: unknown) =>
        this.warn('the results of a delegation could not be queued', delegation.root.id, error)
      )
    }
  }

  private toolEnded(leadSessionId: string, callId: string, isError: boolean): void {
    for (const delegation of this.ofLead(leadSessionId)) {
      if (delegation.waiter !== callId) {
        continue
      }
      if (delegation.handed && !isError) {
        delegation.waiter = null
        void this.delivered(delegation)
      } else {
        this.stopWaiting(delegation)
      }
    }
  }

  private async results(
    leadSessionId: string,
    { callId, id, waitMs }: { callId: string; id: string | null; waitMs: number },
    signal: AbortSignal
  ): Promise<DelegationAnswer> {
    const delegation = this.ofLead(leadSessionId).find(({ root }) => id === null || root.id === id)
    if (!delegation) {
      return NOT_OWED
    }
    const { consult, root } = delegation
    if (consult && !delegation.settled && waitMs > 0) {
      await waitForConsultEnvelope(consult, waitMs, this.ports.engine.ports.now)
      if (this.delegations.get(root.id) !== delegation) {
        return ENDED
      }
    }
    if (!delegation.settled || signal.aborted) {
      return this.status(delegation)
    }
    delegation.waiter = callId
    delegation.handed = true
    dropLeadNote(leadSessionId, noteId(root.id))
    return { status: 'settled', id: root.id, text: await this.reports.resultsText(delegation) }
  }

  private async stop(
    leadSessionId: string,
    { id, taskId, callId }: { id: string | null; taskId: string | null; callId: string }
  ): Promise<DelegationAnswer> {
    const delegation = this.ofLead(leadSessionId).find((each) =>
      id === null ? each.startedBy === callId : each.root.id === id
    )
    const consult = delegation?.consult
    if (!delegation || !consult) {
      return NOT_OWED
    }
    if (taskId !== null && !consult.runs.has(delegatedPeerKey(taskId))) {
      return { status: 'refused', text: `Delegation ${delegation.root.id} has no task ${taskId}.` }
    }
    this.stopTasks(delegation, taskId)
    if (id === null) {
      this.stopWaiting(delegation)
    }
    return this.status(delegation, 'Stopping.')
  }

  /** Stops one task, or all of them for a null `taskId`. */
  private stopTasks(delegation: Delegation, taskId: string | null): void {
    const { root, leadSessionId, consult, settled } = delegation
    if (!consult || settled) {
      return
    }
    if (consult.status === 'asking') {
      answerHostQuestion(leadSessionId, budgetQuestionItemId(consult.consultId), null)
    }
    for (const [key, run] of consult.runs) {
      if (taskId === null || key === delegatedPeerKey(taskId)) {
        this.ports.engine.stopRun(run)
      }
    }
    if (taskId === null) {
      this.ledger.cancel(root)
    }
  }

  private async status(delegation: Delegation, ahead?: string): Promise<DelegationAnswer> {
    const { id } = delegation.root
    const asking =
      delegation.consult?.status === 'asking'
        ? 'It waits for the person to allow it: this message used up its consults.'
        : null
    return {
      status: 'running',
      id,
      text: [
        ...(ahead ? [ahead] : []),
        ...(asking ? [asking] : []),
        delegationStatusText(id, await this.reports.of(delegation))
      ].join('\n')
    }
  }

  /** The person took delegation away from the chats of `agent`. It reaches one whose own program is
   *  gone as well, which its specialists may outlive. */
  private turnedOff(agent: string): void {
    const { store } = this.ports.engine.ports
    const leads = new Set([
      ...[...this.delegations.values()]
        .filter((delegation) => delegation.agent === agent)
        .map(({ leadSessionId }) => leadSessionId),
      ...[...this.starting.keys()].filter((id) => store.getRecord(id)?.provider === agent)
    ])
    for (const leadSessionId of leads) {
      void this.afterStarts(leadSessionId, () => {
        for (const delegation of this.ofLead(leadSessionId)) {
          this.stopTasks(delegation, null)
        }
        return this.abandon(leadSessionId)
      }).catch((error: unknown) =>
        this.warn('the specialists of a chat could not be stopped', leadSessionId, error)
      )
    }
  }

  /** A lead whose chat was closed, rewound or replaced, or that may not delegate any more, takes no
   *  results. */
  private async abandon(leadSessionId: string): Promise<void> {
    await Promise.all(
      this.ofLead(leadSessionId).map(async (delegation) => {
        this.delegations.delete(delegation.root.id)
        await delegation.over
        dropLeadNote(leadSessionId, noteId(delegation.root.id))
        await this.delivered(delegation)
      })
    )
  }

  private replacement(consults: LeadReplacement): LeadReplacement {
    const owedTo = (leadSessionId: string) =>
      this.ledger.owed().filter((root) => root.leadSessionId === leadSessionId)
    const isWorking = (leadSessionId: string): boolean =>
      consults.isWorking(leadSessionId) || this.ofLead(leadSessionId).some((each) => !each.settled)
    return {
      ...consults,
      isWorking,
      isClear: (leadSessionId) =>
        !isWorking(leadSessionId) &&
        !this.starting.has(leadSessionId) &&
        owedTo(leadSessionId).length === 0,
      clear: (leadSessionId) =>
        this.afterStarts(leadSessionId, async () => {
          let isClear = await consults.clear(leadSessionId)
          await this.abandon(leadSessionId)
          for (const root of owedTo(leadSessionId)) {
            const areGone = await endDelegatedPrograms(this.ports, this.ledger, root).catch(
              (error: unknown) => {
                this.warn('a delegation of a replaced chat could not be ended', root.id, error)
                return false
              }
            )
            isClear = areGone && this.ledger.delivered(root) && isClear
          }
          return isClear
        })
    }
  }

  /** `lifecycle` already stops the lead's running work; this forgets what it would be told. */
  lifecycle(lifecycle: ConsultSessionLifecycle): ConsultSessionLifecycle {
    return {
      ...lifecycle,
      replacement: this.replacement(lifecycle.replacement),
      delegationOf: (sessionId) => this.of(sessionId),
      delegationTurnedOff: (agent) => this.turnedOff(agent),
      beforeRewind: async (leadSessionId, cutItemId) => {
        const { afterRewind } = await this.afterStarts(leadSessionId, () =>
          lifecycle.beforeRewind(leadSessionId, cutItemId)
        )
        return {
          afterRewind: async () => {
            await afterRewind()
            await this.abandon(leadSessionId)
          }
        }
      },
      leadClosed: (leadSessionId, ended) =>
        this.afterStarts(leadSessionId, async () => {
          await lifecycle.leadClosed(leadSessionId)
          await this.abandon(leadSessionId)
          // its program may still ask, and a later start must see that it is gone
          await ended
        })
    }
  }

  /** Ends what an earlier start of Quirky left running, and owes its results once. */
  async settleAfterRestart(): Promise<void> {
    const { engine } = this.ports
    const owed = this.ledger.owed().filter(({ id }) => !engine.consults.has(id))
    for (const { leadSessionId, ...root } of owed) {
      try {
        this.ledger.resume(root)
        await endDelegatedPrograms(this.ports, this.ledger, root)
        const lead = engine.ports.store.getRecord(leadSessionId)
        const delegation: Delegation = {
          root,
          leadSessionId,
          agent: lead?.provider ?? '',
          background: true,
          consult: null,
          settled: true,
          startedBy: null,
          waiter: null,
          handed: false,
          over: Promise.resolve()
        }
        const told = delegatedSessions(engine, leadSessionId, root.id).some(
          ({ grant }) => grant.toldAt !== undefined
        )
        if (told || !lead) {
          await this.delivered(delegation)
          continue
        }
        this.delegations.set(root.id, delegation)
        await this.owe(delegation)
      } catch (error) {
        this.warn('a delegation could not be settled after a restart', root.id, error)
      }
    }
    await removeLeftoverCopies(delegatedTasksFolder(engine.ports.stateDirectory()), {
      kept: new Set(owed.map(({ id }) => id)),
      running: new Set(engine.consults.keys()),
      now: engine.ports.now()
    })
  }

  private warn(message: string, delegationId: string, error: unknown): void {
    this.ports.engine.ports.logger.warn(message, {
      scope: 'delegation',
      consultId: delegationId,
      error
    })
  }
}

const projectKeyOf = ({ workspaceKind, workspaceId }: AgentSessionExecutionLocation): string =>
  `${workspaceKind === 'folder' ? 'folder' : 'project'}:${workspaceId}`

const noteId = (delegationId: string): string => `delegation:${delegationId}`
