// A brainstorm is host state attached to one native chat: the session folder, two journal items
// the clients draw, and the rules the host checks without trusting the agent. This model
// records what the owner does and delivers each action to the agent as one queued turn.

import {
  BRAINSTORM_START_DIRECTIVE,
  type BrainstormOwnerAction
} from '../../../shared/agent-session-brainstorm/brainstorm-events'
import type { Decision } from '../../../shared/agent-session-brainstorm/brainstorm-journal-items'
import {
  validateBrainstormStep,
  type Stage
} from '../../../shared/agent-session-brainstorm/brainstorm-steps'
import type { AgentJournalTurnOutcome } from '../../../shared/agent-turn-outcome'
import { brainstormPathsOutside } from './brainstorm-codex-detection'
import { askModeForBrainstorm, handOffBrainstorm, resumeBrainstorm } from './brainstorm-continuity'
import type {
  ActiveBrainstorm,
  BrainstormDecisionRefusal,
  BrainstormJournal,
  BrainstormMutationRefusal,
  BrainstormOwnerActionResult,
  BrainstormOwnerContext,
  BrainstormPostStepResult,
  BrainstormStartInput,
  BrainstormStartResult,
  StructuredAgentSessionBrainstormsDeps
} from './brainstorm-host-types'
import { runBrainstormOwnerAction } from './brainstorm-owner-actions'
import { brainstormPauseFromRow, type BrainstormPause } from './brainstorm-pause'
import type { BrainstormReadOnlyGate } from './brainstorm-read-only-gate'
import { BrainstormSessionRuntime } from './brainstorm-session-runtime'
import { readBrainstormScratchText } from './brainstorm-session-store'
import {
  confirmedDecisionsChangedBy,
  initialBrainstormState,
  nextStepId,
  openStepOf,
  upsertDecisions,
  withAgentReply,
  withMock,
  withRailStages
} from './brainstorm-state-transitions'

export { brainstormReadOnlyGate } from './brainstorm-read-only-gate'

/** Every brainstorm a chat holds keeps its state row in the chat's journal. */
function holdsBrainstormState(journal: Pick<BrainstormJournal, 'visitItems'>): boolean {
  let found = false
  journal.visitItems((_itemId, _sequence, body) => {
    found ||= body.kind === 'brainstorm-state'
  })
  return found
}

export type BrainstormStatusInput = {
  text?: string
  stage?: Stage
  progress?: string
  interruptible?: boolean
  clear?: boolean
  research?: 'ran' | 'skipped'
}

export type BrainstormReply = {
  threadId: string
  text: string
  resolve?: 'addressed' | 'not-addressed'
}

export type BrainstormMockInput = {
  html: string
  version: number
  screens: unknown
  changed?: unknown
}

type Refusal = BrainstormMutationRefusal | { ok: false; reason: 'no-brainstorm' }

export class StructuredAgentSessionBrainstorms {
  private readonly runtime: BrainstormSessionRuntime

  constructor(deps: StructuredAgentSessionBrainstormsDeps) {
    this.runtime = new BrainstormSessionRuntime(deps)
  }

  /** Resolves once every event turn queued so far has reached the host; for tests. */
  idle = (): Promise<void> => this.runtime.idle()

  async start(sessionId: string, input: BrainstormStartInput): Promise<BrainstormStartResult> {
    const { runtime } = this
    return runtime.store.withLock(`start:${sessionId}`, () => this.startLocked(sessionId, input))
  }

  private async startLocked(
    sessionId: string,
    input: BrainstormStartInput
  ): Promise<BrainstormStartResult> {
    const { runtime } = this
    const existing = await runtime.find(sessionId)
    if (existing && !existing.state.done) {
      return input.operationId !== undefined &&
        existing.session.startOperationId === input.operationId
        ? { ok: true, brainstormId: existing.state.brainstormId, slug: existing.session.slug }
        : { ok: false, reason: 'already-active' }
    }
    input.admit?.()
    const workspace = await runtime.deps.workspace(sessionId)
    if (!workspace) {
      return { ok: false, reason: 'no-workspace' }
    }
    const brainstormId = runtime.newId()
    return runtime.store.withLock(brainstormId, async (): Promise<BrainstormStartResult> => {
      let prior: string | undefined
      try {
        ;({ prior } = await askModeForBrainstorm(runtime, sessionId, workspace.agent))
        const stored = await runtime.store.createSession(workspace.path, workspace.kind, {
          brainstormId,
          chatSessionId: sessionId,
          agent: workspace.agent,
          createdAt: runtime.iso(),
          idea: input.idea,
          ...(prior === undefined ? {} : { priorPermissionMode: prior }),
          ...(input.operationId === undefined ? {} : { startOperationId: input.operationId })
        })
        const active: ActiveBrainstorm = {
          sessionId,
          dir: stored.dir,
          session: stored.session,
          state: initialBrainstormState({
            brainstormId,
            idea: input.idea,
            slug: stored.session.slug,
            workspaceKind: workspace.kind,
            agentHasQuirk: await runtime.deps.hasQuirkSkills(workspace.path).catch(() => false)
          }),
          steps: new Map(),
          workspace,
          turnsWithoutStep: 0,
          scannedSequence: -1
        }
        runtime.bind(sessionId, active)
        await runtime.persist(active)
        active.scannedSequence = (await runtime.deps.journal(sessionId)).cursor().sequence
        runtime.deliver(active, {
          kind: 'brainstorm-start',
          brainstormId,
          payload: {
            idea: input.idea,
            instructions: input.instructions,
            directive: BRAINSTORM_START_DIRECTIVE
          }
        })
        return { ok: true, brainstormId, slug: stored.session.slug }
      } catch (error) {
        runtime.warn('starting a brainstorm failed', { sessionId, error })
        return { ok: false, reason: 'unwritable' }
      }
    })
  }

  async postStep(sessionId: string, rawStep: unknown): Promise<BrainstormPostStepResult> {
    const { runtime } = this
    return runtime.withActive(sessionId, async (active): Promise<BrainstormPostStepResult> => {
      const checked = validateBrainstormStep(rawStep)
      if (!checked.ok) {
        runtime.warn('refused an invalid brainstorm step', {
          sessionId,
          field: checked.field,
          error: checked.error
        })
        return { ok: false, reason: 'invalid-step', error: checked.error, field: checked.field }
      }
      const { step } = checked
      if (step.kind === 'done' && !active.state.handedOff) {
        return {
          ok: false,
          reason: 'invalid-step',
          error: 'post the hand-off step first',
          field: 'kind'
        }
      }
      if (openStepOf(active.steps.values(), step.kind === 'edit-card')) {
        return { ok: false, reason: 'step-open' }
      }
      const stepId = nextStepId(active.steps)
      const item = {
        kind: 'brainstorm-step' as const,
        brainstormId: active.state.brainstormId,
        stepId,
        step,
        state: step.kind === 'done' ? ('answered' as const) : ('open' as const)
      }
      const { status: _status, paused: _paused, stalled: _stalled, ...kept } = active.state
      const steps = new Map(active.steps).set(stepId, item)
      active.state = withRailStages(
        {
          ...kept,
          stage: step.stage,
          done: kept.done || step.kind === 'done',
          ...(step.kind === 'hand-off'
            ? {
                agentHasQuirk: await runtime.deps
                  .hasQuirkSkills(active.workspace.path)
                  .catch(() => kept.agentHasQuirk)
              }
            : {})
        },
        steps.values()
      )
      active.turnsWithoutStep = 0
      await runtime.persist(active, [item])
      return { ok: true, stepId }
    })
  }

  /** Records one owner action and queues the one turn it owes the agent, if any. */
  async ownerAction(
    sessionId: string,
    action: BrainstormOwnerAction,
    context: BrainstormOwnerContext = {}
  ): Promise<BrainstormOwnerActionResult> {
    const { runtime } = this
    const result = await runtime.withActive(sessionId, (active) => {
      if (action.kind === 'resume') {
        return resumeBrainstorm(runtime, active, action.agent, context.instructions)
      }
      if (action.kind === 'submit' && action.answer.kind === 'hand-off') {
        return handOffBrainstorm(runtime, active, action.stepId, action.answer)
      }
      return runBrainstormOwnerAction(runtime, active, action)
    })
    return result
  }

  async status(sessionId: string, input: BrainstormStatusInput): Promise<{ ok: true } | Refusal> {
    return this.revise(sessionId, (active) => {
      const { status, ...rest } = active.state
      const base = {
        ...rest,
        ...(input.stage ? { stage: input.stage } : {}),
        ...(input.research ? { research: input.research } : {})
      }
      if (input.clear) {
        return base
      }
      const touchesLine =
        input.text !== undefined ||
        input.progress !== undefined ||
        input.interruptible !== undefined
      if (!touchesLine) {
        return status ? { ...base, status } : base
      }
      const stage = input.stage ?? status?.stage
      const progress = input.progress ?? status?.progress
      return {
        ...base,
        status: {
          text: input.text ?? status?.text ?? '',
          ...(stage ? { stage } : {}),
          ...(progress ? { progress } : {}),
          interruptible: input.interruptible ?? status?.interruptible ?? false,
          startedAt: status?.startedAt ?? this.runtime.iso()
        }
      }
    })
  }

  /**
   * Records decisions the agent settled. A confirmed decision keeps its value and status here; only
   * an owner-confirmed edit card changes it, and the host applies that change itself.
   */
  async decide(
    sessionId: string,
    decisions: readonly Decision[]
  ): Promise<{ ok: true; count: number } | Refusal | BrainstormDecisionRefusal> {
    const { runtime } = this
    const result = await runtime.withActive(
      sessionId,
      async (active): Promise<{ ok: true } | BrainstormDecisionRefusal> => {
        const changed = confirmedDecisionsChangedBy(active.state.decisions, decisions)
        if (changed.length > 0) {
          return { ok: false, reason: 'decision-confirmed', decisionIds: changed }
        }
        active.state = {
          ...active.state,
          decisions: upsertDecisions(active.state.decisions, decisions)
        }
        await runtime.persist(active)
        return { ok: true }
      }
    )
    return result.ok ? { ok: true, count: decisions.length } : result
  }

  async reply(sessionId: string, input: BrainstormReply): Promise<{ ok: true } | Refusal> {
    return this.revise(sessionId, (active) =>
      withAgentReply(active.state, input.threadId, input.text, input.resolve, this.runtime.iso())
    )
  }

  async mock(
    sessionId: string,
    input: BrainstormMockInput
  ): Promise<{ ok: true; version: number } | Refusal> {
    const { runtime } = this
    const result = await runtime.withActive(sessionId, async (active) => {
      await runtime.store.writeMock(active.dir, input.version, {
        html: input.html,
        screens: input.screens,
        ...(input.changed === undefined ? {} : { changed: input.changed })
      })
      active.state = withRailStages(
        withMock(active.state, input.version, input.screens),
        active.steps.values()
      )
      await runtime.persist(active)
      return { ok: true as const, version: input.version }
    })
    return result
  }

  async spec(sessionId: string, markdown: string): Promise<{ ok: true; path: string } | Refusal> {
    const { runtime } = this
    return runtime.withActive(sessionId, async (active) => {
      const path = await runtime.store.writeSpec(active.dir, markdown)
      active.state = { ...active.state, specPath: path }
      await runtime.persist(active)
      return { ok: true as const, path }
    })
  }

  async readMock(sessionId: string, version: number) {
    const active = await this.runtime.find(sessionId)
    return active ? this.runtime.store.readMock(active.dir, version) : null
  }

  async readSpec(sessionId: string) {
    const active = await this.runtime.find(sessionId)
    return active ? this.runtime.store.readSpec(active.dir) : null
  }

  async readDraft(sessionId: string, stepId: string): Promise<{ draft: unknown } | null> {
    const active = await this.runtime.find(sessionId)
    return active ? { draft: await this.runtime.store.readDraft(active.dir, stepId) } : null
  }

  /** A file the agent wrote in this chat's scratch folder; refuses anything outside it. */
  readScratch(sessionId: string, file: string, maxBytes: number): Promise<string> {
    return readBrainstormScratchText(this.runtime.deps.scratchDir(sessionId), file, maxBytes)
  }

  /**
   * Where the chat's agent may still write, or null when its brainstorm is not read-only. Answers
   * in the same tick once the chat's brainstorm has been read, so a permission request for a
   * chat with none never waits.
   */
  readOnlyGate(
    sessionId: string
  ): BrainstormReadOnlyGate | null | Promise<BrainstormReadOnlyGate | null> {
    const known = this.runtime.peek(sessionId)
    if (known !== undefined) {
      return this.gateOf(sessionId, known)
    }
    const held = this.runtime.deps.heldJournal?.(sessionId)
    if (held && !holdsBrainstormState(held)) {
      return null
    }
    return this.runtime
      .find(sessionId)
      .catch((error: unknown) => {
        // a chat whose workspace cannot be read has no brainstorm to enforce, and must keep working
        this.runtime.warn('reading a chat brainstorm for its read-only gate failed', {
          sessionId,
          error
        })
        return null
      })
      .then((active) => this.gateOf(sessionId, active))
  }

  private gateOf(
    sessionId: string,
    active: ActiveBrainstorm | null
  ): BrainstormReadOnlyGate | null {
    return active && active.state.readOnly
      ? { scratchDir: this.runtime.deps.scratchDir(sessionId), sessionFolder: active.dir }
      : null
  }

  /**
   * A turn of the chat's agent settled. One that ends with no step open earns one reminder, and a
   * second in a row marks the brainstorm stalled. A cancelled or failed turn earns neither.
   */
  async onTurnSettled(
    sessionId: string,
    turnId: string,
    outcome: AgentJournalTurnOutcome
  ): Promise<void> {
    const { runtime } = this
    const present = await runtime.find(sessionId).catch(() => null)
    if (!present || present.state.done) {
      return
    }
    const journal = await runtime.deps.journal(sessionId)
    await runtime.withActive(sessionId, async (active) => {
      const open =
        openStepOf(active.steps.values(), false) ?? openStepOf(active.steps.values(), true)
      const turn = journal.newestTurn()
      const interrupted = turn?.turnId === turnId && turn.state === 'interrupted'
      if (open || active.state.paused || outcome !== 'success' || interrupted) {
        return
      }
      active.turnsWithoutStep += 1
      const { status: _status, ...rest } = active.state
      if (active.turnsWithoutStep === 1) {
        active.state = rest
        await runtime.persist(active)
        runtime.deliver(active, {
          kind: 'brainstorm-reminder',
          brainstormId: active.state.brainstormId,
          payload: {}
        })
      } else {
        active.state = { ...rest, stalled: true }
        await runtime.persist(active)
      }
    })
  }

  /** One journal commit: pauses on the failures an agent stops for, and flags what a Codex turn
   *  changed outside the brainstorm's own folders. */
  observeCommit(sessionId: string, journal: BrainstormJournal): void {
    this.scan(sessionId, journal).catch((error: unknown) =>
      this.runtime.warn('scanning a journal commit for a brainstorm failed', { sessionId, error })
    )
  }

  private async scan(sessionId: string, journal: BrainstormJournal): Promise<void> {
    const { runtime } = this
    // every journal commit of every chat lands here, so a workspace that cannot be read is no news
    const active = await runtime.find(sessionId).catch(() => null)
    if (!active || active.state.done) {
      return
    }
    const floor = active.scannedSequence
    const sequence = journal.cursor().sequence
    active.scannedSequence = sequence
    if (floor === -1 || sequence <= floor) {
      return
    }
    const pauses: BrainstormPause[] = []
    const changedPaths = new Map<string, string[]>()
    const watchChanges = active.workspace.agent === 'codex' && active.state.readOnly
    let switchedTo: string | null = null
    journal.visitItems((_itemId, itemSequence, body) => {
      if (itemSequence <= floor) {
        return
      }
      if (body.kind === 'switch') {
        switchedTo = body.toAgent
      }
      const paused = brainstormPauseFromRow(body)
      if (paused) {
        pauses.push(paused)
      }
      if (watchChanges && body.kind === 'turn-changes') {
        const outside = brainstormPathsOutside(body.files, active.workspace.path, [
          active.dir,
          runtime.deps.scratchDir(sessionId)
        ])
        if (outside.length > 0) {
          changedPaths.set(body.turnId, outside)
        }
      }
    })
    if (switchedTo !== null && switchedTo !== active.workspace.agent) {
      active.workspace = { ...active.workspace, agent: switchedTo }
      if (active.state.readOnly) {
        await askModeForBrainstorm(runtime, sessionId, switchedTo)
      }
    }
    const pause = pauses.at(-1)
    if (pause && !active.state.paused) {
      await runtime.store.withLock(active.session.brainstormId, async () => {
        active.state = { ...active.state, paused: pause }
        await runtime.persist(active)
      })
    }
    for (const [turnId, paths] of changedPaths) {
      await journal.appendItem(
        {
          provider: 'quirky',
          clientMessageId: `brainstorm-codex-changes:${active.state.brainstormId}:${turnId}`
        },
        {
          kind: 'status',
          text: `Codex changed project files during a read-only brainstorm: ${paths.join(', ')}`
        },
        { fence: runtime.deps.fence(sessionId), turnScope: { kind: 'thread' } }
      )
    }
  }

  private async revise(
    sessionId: string,
    next: (active: ActiveBrainstorm) => ActiveBrainstorm['state'] | null
  ): Promise<{ ok: true } | Refusal> {
    const { runtime } = this
    return runtime.withActive(sessionId, async (active) => {
      const state = next(active)
      if (state === null) {
        return { ok: false as const, reason: 'not-open' as const }
      }
      active.state = state
      await runtime.persist(active)
      return { ok: true as const }
    })
  }
}
