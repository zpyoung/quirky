import { randomUUID } from 'node:crypto'
import { buildLiaisonPreamble } from '../../shared/fork-workstreams/liaison-preamble'
import type { LiaisonPreambleMode } from '../../shared/fork-workstreams/liaison-preamble'
import {
  LIAISON_ENVELOPE_BODY_MAX,
  type DecisionRefs,
  type LiaisonEnvelope,
  type LiaisonSignal,
  type LiaisonState
} from '../../shared/fork-workstreams/workstream-decision-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { liaisonAvatarRules } from './workstream-avatar-rules'
import { readWorkstreamDoc } from './workstream-folder'
import type { WorkstreamRecordBook } from './workstream-record-book'
import type {
  WorkstreamPorts,
  WorkstreamSignal,
  WorkstreamSignalSender
} from './workstream-service-ports'

/** Called when a liaison settles as `running` or `stopped`, so the decision ledger can move waiting decisions. */
export type LiaisonStateListener = (workstreamId: string, state: LiaisonState) => void

let installedListener: LiaisonStateListener | null = null

export function setLiaisonStateListener(listener: LiaisonStateListener | null): void {
  installedListener = listener
}

/** Reports a liaison state to the listener; only `running` and `stopped` are news to it. */
export function notifyLiaisonState(workstreamId: string, state: LiaisonState): void {
  if (state !== 'running' && state !== 'stopped') {
    return
  }
  try {
    installedListener?.(workstreamId, state)
  } catch (error) {
    console.warn('[workstreams] liaison state listener failed', workstreamId, error)
  }
}

let replacementSessionStopper: ((sessionId: string) => Promise<void>) | null = null

export function setReplacementSessionStopper(
  stopper: ((sessionId: string) => Promise<void>) | null
): void {
  replacementSessionStopper = stopper
}

/** Closes a session a restart started and the workstream no longer wants, through the stop port the lifecycle uses. */
export function stopReplacementSession(sessionId: string): Promise<void> {
  return replacementSessionStopper?.(sessionId) ?? Promise.resolve()
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Starts, stops, enables and disables the liaison: a second chat session per workstream on its
 * own Run, which has no workstream so it is never mistaken for the orchestrator's Run.
 */
export class WorkstreamLiaisonLifecycle {
  constructor(
    private readonly book: WorkstreamRecordBook,
    private readonly ports: WorkstreamPorts
  ) {
    setReplacementSessionStopper((sessionId) => ports.stopOrchestrator(sessionId))
  }

  /**
   * Starts a liaison on a new Run and settles its state; a failed start leaves it `stopped` so the
   * decisions fall back to the orchestrator. The caller holds the record's lock.
   */
  async launch(id: string, mode: LiaisonPreambleMode): Promise<void> {
    const record = this.book.require(id)
    const previous = record.liaison ?? null
    const agent = previous?.agent ?? record.orchestrator.agent
    const model = previous ? previous.model : record.orchestrator.model
    const sessionId = this.ports.mintOrchestratorSessionId(agent)
    let runId: string
    try {
      runId = this.ports.createRun({
        objective: `Workstream ${record.name} liaison`,
        coordinatorSessionId: sessionId
      })
    } catch (error) {
      await this.noteStartFailure(id, error)
      return
    }
    const preamble = buildLiaisonPreamble({
      workstreamName: record.name,
      folderPath: record.home.folderPath,
      mode,
      avatarRules: await liaisonAvatarRules(record)
    })
    const brief =
      mode === 'fresh' ? (await readWorkstreamDoc(record.home.folderPath, 'brief')).trim() : ''
    // persisted before the launch so a failed launch never loses the record
    await this.book.commit(id, (draft) => {
      draft.liaison = {
        agent,
        model,
        agentSessionId: sessionId,
        providerSessionId: null,
        runId,
        state: 'starting',
        restarts: []
      }
    })
    try {
      await this.ports.launchOrchestrator({
        agent,
        model,
        homeWorkspaceKey: record.home.workspaceKey,
        sessionId,
        prompt: brief ? `${preamble}\n\n${brief}` : preamble,
        role: 'liaison'
      })
    } catch (error) {
      await this.noteStartFailure(id, error)
      return
    }
    await this.book.commit(id, (draft) => {
      if (draft.liaison) {
        draft.liaison.state = 'running'
      }
    })
    notifyLiaisonState(id, 'running')
  }

  /** Turns the liaison on or off for an active workstream; `changed` is false when it already was. */
  setEnabled(id: string, enabled: boolean): Promise<{ workstream: Workstream; changed: boolean }> {
    return this.book.serialize(id, async () => {
      const record = this.book.requireActive(id)
      const wasEnabled = record.settings.liaisonEnabled === true
      if (enabled) {
        const needsLaunch = !record.liaison || record.liaison.state === 'stopped'
        if (wasEnabled && !needsLaunch) {
          return { workstream: structuredClone(record), changed: false }
        }
        if (!wasEnabled) {
          await this.book.commit(id, (draft) => {
            draft.settings.liaisonEnabled = true
            this.book.pushActivity(draft, 'liaison-toggled', 'The liaison was turned on', null)
          })
        }
        if (needsLaunch) {
          await this.launch(id, record.liaison ? 'restart' : 'fresh')
        }
        return { workstream: structuredClone(this.book.require(id)), changed: !wasEnabled }
      }
      if (!wasEnabled) {
        return { workstream: structuredClone(record), changed: false }
      }
      const sessionId = record.liaison?.agentSessionId ?? null
      // the state is settled before the session closes, so its exit never reads as a death
      const updated = await this.book.commit(id, (draft) => {
        draft.settings.liaisonEnabled = false
        if (draft.liaison) {
          draft.liaison.state = 'stopped'
        }
        this.book.pushActivity(draft, 'liaison-toggled', 'The liaison was turned off', null)
      })
      notifyLiaisonState(id, 'stopped')
      await this.closeSession(sessionId)
      return { workstream: updated, changed: true }
    })
  }

  /**
   * Launches the seat of a liaison that is enabled but has none. The record is judged inside the
   * lock, so a disable or archive queued ahead wins; the enabled setting is never written here.
   */
  recoverMissingSeat(id: string): Promise<boolean> {
    return this.book.serialize(id, async () => {
      const record = this.book.all().find((entry) => entry.id === id)
      if (
        !record ||
        record.ownerHostId !== this.book.hostId ||
        record.archivedAt !== null ||
        record.settings.liaisonEnabled !== true ||
        record.liaison
      ) {
        return false
      }
      await this.launch(id, 'fresh')
      return true
    })
  }

  /** Closes the liaison's session at workstream close; the caller records the stopped state. */
  closeSession(sessionId: string | null): Promise<void> {
    if (!sessionId) {
      return Promise.resolve()
    }
    return this.ports.stopOrchestrator(sessionId).catch((error: unknown) => {
      console.warn('[workstreams] liaison did not stop cleanly', sessionId, error)
    })
  }

  private async noteStartFailure(id: string, error: unknown): Promise<void> {
    await this.book.commit(id, (draft) => {
      if (draft.liaison) {
        draft.liaison.state = 'stopped'
      }
      this.book.pushActivity(
        draft,
        'milestone',
        `The liaison did not start: ${errorMessage(error)}`,
        null
      )
    })
    notifyLiaisonState(id, 'stopped')
  }
}

const SIGNAL_SUMMARY_MAX = 160

/** The first line of free text, trimmed to what a one-line wake summary can carry. */
export function firstLine(text: string): string {
  return (text.split('\n', 1)[0] ?? '').trim().slice(0, SIGNAL_SUMMARY_MAX)
}

/**
 * The wakes the service sends between the user, the orchestrator and the liaison. Each wake is
 * distinct news, so its subject is fresh and its full text rides in the envelope.
 */
export class WorkstreamLiaisonSignals {
  constructor(
    private readonly book: WorkstreamRecordBook,
    private sender: WorkstreamSignalSender | undefined
  ) {}

  setSender(sender: WorkstreamSignalSender | undefined): void {
    this.sender = sender
  }

  liaisonIsRunning(id: string): boolean {
    const record = this.book.all().find((entry) => entry.id === id)
    return record?.settings.liaisonEnabled === true && record.liaison?.state === 'running'
  }

  envelope(kind: string, body: string, refs?: Partial<DecisionRefs>): LiaisonEnvelope {
    return {
      kind,
      threadId: null,
      refs: {
        todoIds: refs?.todoIds ?? [],
        workerSessionIds: refs?.workerSessionIds ?? [],
        decisionIds: []
      },
      body: body.slice(0, LIAISON_ENVELOPE_BODY_MAX)
    }
  }

  send(
    id: string,
    signal: WorkstreamSignal | LiaisonSignal,
    target: 'orchestrator' | 'liaison'
  ): void {
    try {
      this.sender?.(id, signal, target)
    } catch (error) {
      console.warn(`[workstreams] could not wake the ${target}`, id, error)
    }
  }

  /** Tells the orchestrator the user answered an approval it stopped waiting on. */
  lateApproval(id: string, input: { summary: string; approved: boolean }): void {
    this.send(
      id,
      {
        kind: 'approval-answered',
        subject: randomUUID(),
        summary: input.approved
          ? `The user approved: ${input.summary}. Re-run the same command; it goes through without asking again.`
          : `The user declined: ${input.summary}. Don't retry it unless the user asks.`
      },
      'orchestrator'
    )
  }

  /** Tells a running orchestrator, whose preamble was fixed at launch, that the user changed mark-ready. */
  markReadyChanged(id: string, allowed: boolean): void {
    this.send(
      id,
      {
        kind: 'settings-changed',
        subject: randomUUID(),
        summary: allowed
          ? 'The user now lets you mark your draft PR ready for review once your QA passes on its final head. Never merge it.'
          : 'The user turned off marking PRs ready for review. Leave PRs as drafts.'
      },
      'orchestrator'
    )
  }

  /** Wakes the liaison with an orchestrator report, only while it is running. */
  orchestratorReport(id: string, text: string, refs?: Partial<DecisionRefs>): void {
    if (!this.liaisonIsRunning(id)) {
      return
    }
    this.send(
      id,
      {
        kind: 'orchestrator-report',
        subject: randomUUID(),
        summary: 'Orchestrator report',
        envelope: this.envelope('orchestrator-report', text, refs)
      },
      'liaison'
    )
  }

  /** The person messaged an orchestrator whose liaison is running, so the liaison learns of it. */
  userMessagedOrchestrator(input: { sessionId: string; text: string }): void {
    const record = this.book
      .all()
      .find(
        (entry) =>
          entry.archivedAt === null &&
          entry.ownerHostId === this.book.hostId &&
          entry.orchestrator.agentSessionId === input.sessionId
      )
    if (!record || !this.liaisonIsRunning(record.id)) {
      return
    }
    this.send(
      record.id,
      {
        kind: 'user-messaged-orchestrator',
        subject: randomUUID(),
        summary: `The user messaged the orchestrator: ${firstLine(input.text)}`,
        by: 'user',
        envelope: this.envelope('user-messaged-orchestrator', input.text)
      },
      'liaison'
    )
  }
}
