// What every brainstorm operation shares: finding a chat's brainstorm, writing a revision to the
// session folder and the journal, and delivering an event to the agent as a queued user turn.

import { randomUUID } from 'node:crypto'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalTurnScope
} from '../../../shared/agent-session-journal-types'
import {
  formatBrainstormEventTurn,
  type BrainstormEvent
} from '../../../shared/agent-session-brainstorm/brainstorm-events'
import {
  brainstormStateIdentity,
  brainstormStepIdentity,
  type AgentJournalBrainstormStepItem
} from '../../../shared/agent-session-brainstorm/brainstorm-journal-items'
import { createStructuredAgentSessionOperationId } from '../../../shared/structured-agent-session-mutation'
import { sendAgentTurn } from '../../runtime/orchestration/send-agent-turn'
import type { StructuredAgentSessionLogFields } from '../agent-session-wire/structured-agent-session-logger'
import type {
  ActiveBrainstorm,
  BrainstormJournal,
  StructuredAgentSessionBrainstormsDeps
} from './brainstorm-host-types'
import { BrainstormSessionStore } from './brainstorm-session-store'

const SCOPE = 'brainstorm'

function runningTurnScope(journal: BrainstormJournal): AgentJournalTurnScope {
  const running = journal.runningTurn()
  return running ? { kind: 'turn', turnItemId: running.item.itemId } : AGENT_JOURNAL_THREAD_SCOPE
}

export class BrainstormSessionRuntime {
  readonly store: BrainstormSessionStore
  /** A chat's brainstorm, or null once the chat is known to have none. */
  private readonly known = new Map<string, ActiveBrainstorm | null>()
  private readonly loading = new Map<string, Promise<ActiveBrainstorm | null>>()
  private readonly deliveries = new Set<Promise<void>>()

  constructor(readonly deps: StructuredAgentSessionBrainstormsDeps) {
    this.store = deps.store ?? new BrainstormSessionStore()
  }

  now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  iso(): string {
    return new Date(this.now()).toISOString()
  }

  newId(): string {
    return this.deps.newId?.() ?? randomUUID()
  }

  warn(message: string, fields: Omit<StructuredAgentSessionLogFields, 'scope'>): void {
    this.deps.logger.warn(message, { scope: SCOPE, ...fields })
  }

  /** Resolves once every event turn started so far has been handed to the host. */
  async idle(): Promise<void> {
    while (this.deliveries.size > 0) {
      await Promise.all(this.deliveries)
    }
  }

  bind(sessionId: string, brainstorm: ActiveBrainstorm | null): void {
    this.known.set(sessionId, brainstorm)
  }

  /** What `find` would answer from memory: undefined while this chat's brainstorm is unread. */
  peek(sessionId: string): ActiveBrainstorm | null | undefined {
    return this.known.get(sessionId)
  }

  /** The newest brainstorm a chat holds: the unfinished one, else the last finished. */
  find(sessionId: string): Promise<ActiveBrainstorm | null> {
    if (this.known.has(sessionId)) {
      return Promise.resolve(this.known.get(sessionId) ?? null)
    }
    const loading = this.loading.get(sessionId) ?? this.load(sessionId)
    this.loading.set(sessionId, loading)
    return loading.finally(() => this.loading.delete(sessionId))
  }

  private async load(sessionId: string): Promise<ActiveBrainstorm | null> {
    console.error('[diag-load] start', sessionId)
    const workspace = await this.deps.workspace(sessionId).catch((error: unknown) => {
      console.error('[diag-load] workspace threw', sessionId, String(error))
      throw error
    })
    console.error('[diag-load] workspace', sessionId, workspace?.path ?? null)
    if (!workspace) {
      // remembered so the permission gate answers a workspace-less chat in the same tick
      return this.remember(sessionId, null)
    }
    console.error('[diag-load] listing', sessionId)
    const stored = (await this.store.listSessions(workspace.path)).filter(
      (each) => each.session.chatSessionId === sessionId
    )
    const withState = await Promise.all(
      stored.map(async (each) => ({ ...each, state: await this.store.readState(each.dir) }))
    )
    const newest = withState
      .flatMap((each) => (each.state ? [{ ...each, state: each.state }] : []))
      .sort(
        (left, right) =>
          Number(left.state.done) - Number(right.state.done) ||
          right.session.createdAt.localeCompare(left.session.createdAt)
      )[0]
    if (!newest) {
      console.error('[diag-load] none', sessionId)
      return this.remember(sessionId, null)
    }
    const steps = await this.store.listSteps(newest.dir)
    const active: ActiveBrainstorm = {
      sessionId,
      dir: newest.dir,
      session: newest.session,
      state: newest.state,
      steps: new Map(steps.map((each) => [each.stepId, each])),
      workspace,
      turnsWithoutStep: 0,
      scannedSequence: -1
    }
    return this.remember(sessionId, active)
  }

  /** Keeps what a start or a rebind bound while this read was in flight, which is newer. */
  private remember(sessionId: string, found: ActiveBrainstorm | null): ActiveBrainstorm | null {
    if (!this.known.has(sessionId)) {
      this.known.set(sessionId, found)
    }
    return this.known.get(sessionId) ?? null
  }

  /** Runs `run` on the chat's unfinished brainstorm, after every earlier operation on it. */
  async withActive<T>(
    sessionId: string,
    run: (active: ActiveBrainstorm) => Promise<T>
  ): Promise<T | { ok: false; reason: 'no-brainstorm' }> {
    const active = await this.find(sessionId)
    if (!active || active.state.done) {
      return { ok: false, reason: 'no-brainstorm' }
    }
    return this.store.withLock(active.session.brainstormId, () => run(active))
  }

  /** Writes the state and the changed steps to the session folder, then revises their journal items. */
  async persist(
    active: ActiveBrainstorm,
    changed: readonly AgentJournalBrainstormStepItem[] = []
  ): Promise<void> {
    await this.store.writeState(active.dir, active.state)
    for (const step of changed) {
      active.steps.set(step.stepId, step)
      await this.store.writeStep(active.dir, step)
    }
    await this.reviseJournal(active, changed)
  }

  /** Appends the brainstorm's items to `sessionId`'s journal, which a rebind points at. */
  async reviseJournal(
    active: ActiveBrainstorm,
    steps: readonly AgentJournalBrainstormStepItem[]
  ): Promise<void> {
    const journal = await this.deps.journal(active.sessionId)
    const fence = this.deps.fence(active.sessionId)
    for (const step of steps) {
      const identity = brainstormStepIdentity(step.brainstormId, step.stepId)
      await journal.appendItem(identity, step, {
        fence,
        turnScope:
          journal.item(agentJournalItemKey(identity))?.turnScope ?? runningTurnScope(journal)
      })
    }
    const identity = brainstormStateIdentity(active.state.brainstormId)
    await journal.appendItem(identity, active.state, {
      fence,
      turnScope:
        journal.item(agentJournalItemKey(identity))?.turnScope ?? AGENT_JOURNAL_THREAD_SCOPE
    })
  }

  /**
   * Hands one event to the agent as a queued user turn without holding the owner's action open for
   * the agent to start. A turn the host refuses leaves the brainstorm stalled, which the owner can
   * answer with Remind again.
   */
  deliver(active: ActiveBrainstorm, event: BrainstormEvent): void {
    const delivery = this.send(active, event).then(async (sent) => {
      if (!sent) {
        await this.markStalled(active)
      }
    })
    const tracked = delivery.catch((error: unknown) =>
      this.warn('marking a brainstorm stalled failed', { sessionId: active.sessionId, error })
    )
    this.deliveries.add(tracked)
    void tracked.finally(() => this.deliveries.delete(tracked))
  }

  private async send(active: ActiveBrainstorm, event: BrainstormEvent): Promise<boolean> {
    const { sessionId } = active
    try {
      const outcome = await sendAgentTurn({
        kind: 'structured-session',
        host: this.deps.turnHost,
        sessionId,
        callerKey: this.deps.callerKey,
        turn: {
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: formatBrainstormEventTurn(event) }]
          },
          operationId: createStructuredAgentSessionOperationId(randomUUID, this.now()),
          expectedRuntimeFence: this.deps.fence(sessionId),
          delivery: 'queue'
        }
      })
      if (outcome.kind === 'refused') {
        this.warn('the host refused a brainstorm event turn', {
          sessionId,
          event: event.kind,
          refusal: outcome.refusal.code
        })
        return false
      }
      return true
    } catch (error) {
      this.warn('sending a brainstorm event turn failed', { sessionId, event: event.kind, error })
      return false
    }
  }

  private markStalled(active: ActiveBrainstorm): Promise<void> {
    return this.store.withLock(active.session.brainstormId, async () => {
      if (!active.state.stalled) {
        active.state = { ...active.state, stalled: true }
        await this.persist(active)
      }
    })
  }
}
