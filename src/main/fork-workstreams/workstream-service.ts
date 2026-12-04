import { randomUUID } from 'node:crypto'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import type { WorkstreamLiaison } from '../../shared/fork-workstreams/workstream-decision-types'
import {
  LIAISON_SUMMARY_PART_MAX,
  LIAISON_SUMMARY_VERSION_CAP,
  liaisonSummaryInputSchema
} from '../../shared/fork-workstreams/liaison-summary-schema'
import type { LiaisonSummaryVersion } from '../../shared/fork-workstreams/liaison-summary-types'
import { MAX_WORKER_CAP, MIN_WORKER_CAP } from '../../shared/fork-workstreams/workstream-schema'
import type {
  ActivityEntry,
  ClosePreview,
  Member,
  Todo,
  Workstream,
  WorkstreamActor,
  WorkstreamOrchestrator,
  WorkstreamCreateParams,
  WorkstreamDirectiveParams,
  WorkstreamDocKind,
  WorkstreamReportParams,
  WorkstreamSummary,
  WorkstreamSummaryMarkSeenParams,
  WorkstreamSummarySetParams,
  WorkstreamSummarySetResult
} from '../../shared/fork-workstreams/workstream-types'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import { copyFileIntoWorkspace } from './workstream-attach-file'
import { buildClosePreview } from './workstream-close'
import { workstreamError, type WorkstreamCaller } from './workstream-escalation-port'
import { readWorkstreamDoc, appendWorkstreamLog } from './workstream-folder'
import { WorkstreamLifecycle } from './workstream-lifecycle'
import {
  WorkstreamLiaisonSignals,
  firstLine,
  notifyLiaisonState
} from './workstream-liaison-lifecycle'
import { WorkstreamMembers } from './workstream-members'
import { WorkstreamRecordBook } from './workstream-record-book'
import type { WorkstreamServiceOptions, WorkstreamSignalSender } from './workstream-service-ports'
import { appendTodo, patchTodo, reorderTodos, type TodoPatch } from './workstream-todos'
import type { WorkstreamWorkerHooks } from '../runtime/orchestration/workstream-worker-hooks'

export type { WorkstreamPorts, WorkstreamServiceOptions } from './workstream-service-ports'

/** The orchestrator fields a supervisor may change; the agent, model and Run stay as created. */
export type OrchestratorPatch = Partial<
  Pick<WorkstreamOrchestrator, 'agentSessionId' | 'providerSessionId' | 'state' | 'restarts'>
>

/**
 * The liaison fields a supervisor may change; the agent, model and Run stay as created. With
 * `expect`, the patch applies only while the liaison still sits on that Run and session, and with
 * `expect.enabled` only while it is still turned on.
 */
export type LiaisonPatch = Partial<
  Pick<WorkstreamLiaison, 'agentSessionId' | 'providerSessionId' | 'state' | 'restarts'>
> & { expect?: { runId: string; agentSessionId: string | null; enabled?: true } }

type MemberTarget = { hostId: string; workspaceKey: WorkspaceKey }

/**
 * Domain rules for workstreams on the owning host: the record, its folder, members, branches,
 * todos, activity, close and reopen. Every mutation is serialized per workstream, persisted
 * before it is announced, and leaves the record untouched when it refuses.
 */
export class WorkstreamService {
  private readonly book: WorkstreamRecordBook
  private readonly members: WorkstreamMembers
  private readonly lifecycle: WorkstreamLifecycle
  private userTodoChange: ((workstreamId: string, todo: Todo | null) => void) | undefined
  private milestoneListener: ((workstream: Workstream, text: string) => void) | undefined
  private readonly signals: WorkstreamLiaisonSignals

  constructor(private readonly options: WorkstreamServiceOptions) {
    this.book = new WorkstreamRecordBook(options.store, options)
    this.members = new WorkstreamMembers(this.book, options.ports)
    this.lifecycle = new WorkstreamLifecycle(this.book, options.ports)
    this.userTodoChange = options.onUserTodoChange
    this.milestoneListener = options.onMilestone
    this.signals = new WorkstreamLiaisonSignals(this.book, options.onSignal)
  }

  /** Subscribes to record changes; the listener gets the changed workstream's id. */
  onChanged(listener: (id: string) => void): () => void {
    return this.book.onChanged(listener)
  }

  setUserTodoChangeHandler(
    handler: ((workstreamId: string, todo: Todo | null) => void) | undefined
  ): void {
    this.userTodoChange = handler
  }

  setMilestoneHandler(handler: ((workstream: Workstream, text: string) => void) | undefined): void {
    this.milestoneListener = handler
  }

  setSignalHandler(handler: WorkstreamSignalSender | undefined): void {
    this.signals.setSender(handler)
  }

  // reads

  async list(params: { archived?: boolean; query?: string }): Promise<WorkstreamSummary[]> {
    const wantArchived = params.archived === true
    const query = params.query?.trim().toLowerCase() ?? ''
    const newestFirst = this.book
      .all()
      .toSorted((left, right) => right.createdAt.localeCompare(left.createdAt))
    const summaries: WorkstreamSummary[] = []
    for (const record of newestFirst) {
      if ((record.archivedAt !== null) !== wantArchived) {
        continue
      }
      if (query && !(await this.matchesQuery(record, query))) {
        continue
      }
      summaries.push(this.summarize(record))
    }
    return summaries
  }

  get(id: string): { workstream: Workstream; liveWorkerCount: number } {
    const record = this.book.requireOwned(id)
    return { workstream: structuredClone(record), liveWorkerCount: this.liveWorkerCount(record) }
  }

  async readDoc(id: string, doc: WorkstreamDocKind): Promise<string> {
    return await readWorkstreamDoc(this.book.requireOwned(id).home.folderPath, doc)
  }

  /** Resolves an omitted id from the verified orchestrator or liaison session, else returns the one given. */
  resolveId(id: string | undefined, caller: WorkstreamCaller): string {
    if (id !== undefined) {
      return id
    }
    const found = caller.agentSessionId ? this.findByAgentSession(caller.agentSessionId) : undefined
    if (!found) {
      throw workstreamError(
        'workstream_not_found',
        'This session does not orchestrate a workstream, so name one with its id.'
      )
    }
    return found.id
  }

  /** The id of the active workstream this verified session orchestrates or liaises for, or null when it runs none. */
  orchestratedWorkstreamId(caller: WorkstreamCaller): string | null {
    return caller.agentSessionId
      ? (this.findByAgentSession(caller.agentSessionId)?.id ?? null)
      : null
  }

  /** `orchestrator` or `liaison` only for the verified session that runs that role in this workstream. */
  actorFor(id: string, caller: WorkstreamCaller): WorkstreamActor {
    const record = this.book.all().find((entry) => entry.id === id)
    if (caller.agentSessionId === null) {
      return 'user'
    }
    if (record?.orchestrator.agentSessionId === caller.agentSessionId) {
      return 'orchestrator'
    }
    return record?.liaison?.agentSessionId === caller.agentSessionId ? 'liaison' : 'user'
  }

  /** Authorization role: the user only when no verified agent session is attached, so an unrelated agent is never the user. */
  roleFor(id: string, caller: WorkstreamCaller): WorkstreamActor | 'agent' {
    if (caller.agentSessionId === null) {
      return 'user'
    }
    const actor = this.actorFor(id, caller)
    return actor === 'user' ? 'agent' : actor
  }

  // lifecycle

  create(input: WorkstreamCreateParams): Promise<Workstream> {
    return this.lifecycle.create(input)
  }

  async closePreview(id: string): Promise<ClosePreview> {
    const record = this.book.requireOwned(id)
    return await buildClosePreview(record.members, this.options.ports.readMemberEvidence)
  }

  closeCommit(id: string, input: { removeWorkspaceKeys: readonly string[] }): Promise<Workstream> {
    return this.lifecycle.closeCommit(id, input.removeWorkspaceKeys)
  }

  reopen(id: string): Promise<Workstream> {
    return this.lifecycle.reopen(id)
  }

  updateSettings(
    id: string,
    patch: { workerCap?: number; defaultWorkerAgent?: string }
  ): Promise<Workstream> {
    return this.book.mutate(id, (draft) => {
      if (patch.workerCap !== undefined) {
        const cap = patch.workerCap
        if (!Number.isInteger(cap) || cap < MIN_WORKER_CAP || cap > MAX_WORKER_CAP) {
          throw workstreamError(
            'invalid_worker_cap',
            `The worker cap must be a whole number from ${MIN_WORKER_CAP} to ${MAX_WORKER_CAP}.`
          )
        }
        draft.settings.workerCap = cap
      }
      if (patch.defaultWorkerAgent !== undefined) {
        draft.settings.defaultWorkerAgent = patch.defaultWorkerAgent
      }
    })
  }

  /** Records where the orchestrator runs now, for the supervisor's resume and restart. */
  updateOrchestrator(id: string, patch: OrchestratorPatch): Promise<Workstream> {
    return this.book.mutate(id, (draft) => {
      if (patch.agentSessionId !== undefined) {
        draft.orchestrator.agentSessionId = patch.agentSessionId
      }
      if (patch.providerSessionId !== undefined) {
        draft.orchestrator.providerSessionId = patch.providerSessionId
      }
      if (patch.state !== undefined) {
        draft.orchestrator.state = patch.state
      }
      if (patch.restarts !== undefined) {
        draft.orchestrator.restarts = [...patch.restarts]
      }
    })
  }

  /**
   * Records where the liaison runs now, for the supervisor's resume and restart. A patch whose
   * `expect` no longer matches leaves the record as it is and announces nothing.
   */
  updateLiaison(id: string, patch: LiaisonPatch): Promise<Workstream> {
    let applied = false
    return this.book.mutate(
      id,
      (draft) => {
        const { liaison } = draft
        const { expect } = patch
        if (
          !liaison ||
          (expect !== undefined &&
            (liaison.runId !== expect.runId ||
              liaison.agentSessionId !== expect.agentSessionId ||
              (expect.enabled === true && draft.settings.liaisonEnabled !== true)))
        ) {
          return
        }
        applied = true
        if (patch.agentSessionId !== undefined) {
          liaison.agentSessionId = patch.agentSessionId
        }
        if (patch.providerSessionId !== undefined) {
          liaison.providerSessionId = patch.providerSessionId
        }
        if (patch.state !== undefined) {
          liaison.state = patch.state
        }
        if (patch.restarts !== undefined) {
          liaison.restarts = [...patch.restarts]
        }
      },
      () => {
        if (applied && patch.state !== undefined) {
          notifyLiaisonState(id, patch.state)
        }
      }
    )
  }

  /**
   * Turns the liaison on or off, for the user only. Turning it on creates its Run and session when
   * it has none; turning it off closes the session and keeps the decisions and rules. The
   * orchestrator is told either way.
   */
  async setLiaisonEnabled(
    id: string,
    enabled: boolean,
    caller: WorkstreamCaller = { agentSessionId: null }
  ): Promise<Workstream> {
    this.assertCallerIs(id, caller, 'user')
    const { workstream, changed } = await this.lifecycle.liaison.setEnabled(id, enabled)
    if (changed) {
      this.signals.send(
        id,
        {
          kind: 'liaison-changed',
          subject: randomUUID(),
          summary: enabled ? 'The user turned the liaison on' : 'The user turned the liaison off',
          by: 'user',
          envelope: this.signals.envelope('liaison-changed', JSON.stringify({ enabled }))
        },
        'orchestrator'
      )
    }
    return workstream
  }

  /**
   * Startup repair for a liaison that is enabled but has no seat. Launches only if the current
   * record still asks for one, and never changes the setting.
   */
  recoverMissingLiaisonSeat(id: string): Promise<boolean> {
    return this.lifecycle.liaison.recoverMissingSeat(id)
  }

  // members and branches

  attachMember(
    id: string,
    member: MemberTarget,
    actor: WorkstreamActor = 'user'
  ): Promise<Workstream> {
    return this.members.attach(id, member, actor)
  }

  detachMember(id: string, member: MemberTarget): Promise<Workstream> {
    return this.members.detach(id, member)
  }

  /** Detaches and records a member whose worktree was removed outside a close. */
  noteWorktreeRemoved(
    worktreeId: string,
    hostId?: string,
    options?: { changesUnknown?: boolean }
  ): Promise<void> {
    return this.members.noteWorktreeRemoved(worktreeId, hostId, options)
  }

  /** Reads a member worktree's changes just before it is removed, for `noteWorktreeRemoved`. */
  captureRemovalEvidence(target: { worktreeId: string; hostId: string }): Promise<void> {
    return this.members.captureRemovalEvidence(target)
  }

  allocateBranch(
    id: string,
    repo: { hostId: string; repoId: string }
  ): Promise<{ branch: string; suffix: number | null }> {
    return this.members.allocateBranch(id, repo)
  }

  registerOwnedMember(
    id: string,
    member: MemberTarget & { branch: string | null }
  ): Promise<Workstream> {
    return this.members.registerOwned(id, member)
  }

  /** The port the orchestration runtime and public gate call, backed by this service. */
  workerHooks(): WorkstreamWorkerHooks {
    return {
      ...this.members.hooks(),
      onClientChatSend: (input) => this.signals.userMessagedOrchestrator(input)
    }
  }

  // todos and activity

  async addTodo(id: string, input: { text: string; by: WorkstreamActor }): Promise<Workstream> {
    const text = input.text.trim()
    if (!text) {
      throw new PublicRpcError(
        'invalid_argument',
        'invalid_argument',
        [],
        undefined,
        'A todo needs text.'
      )
    }
    let added: Todo | null = null
    return this.book.mutate(
      id,
      (draft) => {
        added = appendTodo(draft, { text, by: input.by, at: this.book.now().toISOString() })
        this.book.pushActivity(draft, 'todo-changed', `Todo added: ${text}`, added.id)
      },
      () => this.notifyUserTodo(id, input.by, added)
    )
  }

  updateTodo(
    id: string,
    todoId: string,
    patch: TodoPatch,
    by: WorkstreamActor = 'user'
  ): Promise<Workstream> {
    let updated: Todo | null = null
    return this.book.mutate(
      id,
      (draft) => {
        updated = patchTodo(draft, todoId, patch, this.book.now().toISOString())
        this.book.pushActivity(draft, 'todo-changed', `Todo updated: ${updated.text}`, todoId)
      },
      () => this.notifyUserTodo(id, by, updated)
    )
  }

  reorderTodos(
    id: string,
    todoIds: readonly string[],
    by: WorkstreamActor = 'user'
  ): Promise<Workstream> {
    return this.book.mutate(
      id,
      (draft) => {
        reorderTodos(draft, todoIds)
        this.book.pushActivity(draft, 'todo-changed', 'Todos reordered', null)
      },
      () => this.notifyUserTodo(id, by, null)
    )
  }

  /** Applies a change to the record under its lock and persists it; the decision ledger writes through this. */
  mutate(id: string, change: (draft: Workstream) => void): Promise<Workstream> {
    return this.book.mutate(id, change)
  }

  /** Appends an activity entry, subject to the same owner and archive rules as any mutation. */
  async appendActivity(id: string, entry: ActivityEntry): Promise<void> {
    await this.book.mutate(id, (draft) => {
      draft.activity.push(entry)
    })
  }

  async log(id: string, text: string): Promise<void> {
    await this.book.serialize(id, async () => {
      const record = this.book.requireActive(id)
      await appendWorkstreamLog(record.home.folderPath, text, this.book.now().toISOString())
      await this.book.commit(id, (draft) => {
        this.book.pushActivity(draft, 'milestone', `Logged: ${text}`, null)
      })
    })
  }

  async milestone(id: string, text: string): Promise<void> {
    await this.recordMilestone(id, text)
    this.signals.orchestratorReport(id, text)
  }

  /**
   * The orchestrator's progress report. A running liaison is woken with the full text; without
   * one the report lands in the activity feed instead, so it is never lost. A milestone report
   * also notifies, as `milestone` does.
   */
  async report(id: string, input: WorkstreamReportParams, caller: WorkstreamCaller): Promise<void> {
    this.book.requireActive(id)
    this.assertCallerIs(id, caller, 'orchestrator')
    const text = input.text.trim()
    if (!text) {
      throw new PublicRpcError(
        'invalid_argument',
        'invalid_argument',
        [],
        undefined,
        'A report needs text.'
      )
    }
    const listening = this.signals.liaisonIsRunning(id)
    this.signals.orchestratorReport(id, text, input.refs)
    await (input.milestone === true
      ? this.recordMilestone(id, text)
      : this.book.mutate(id, (draft) => {
          draft.lastOrchestratorReportAt = this.book.now().toISOString()
          if (!listening) {
            this.book.pushActivity(draft, 'milestone', text, null)
          }
        }))
  }

  /** The liaison's instruction to the orchestrator, delivered as a high-priority wake. */
  async directive(
    id: string,
    input: WorkstreamDirectiveParams,
    caller: WorkstreamCaller
  ): Promise<void> {
    this.book.requireActive(id)
    this.assertCallerIs(id, caller, 'liaison')
    const text = input.text.trim()
    if (!text) {
      throw new PublicRpcError(
        'invalid_argument',
        'invalid_argument',
        [],
        undefined,
        'A directive needs text.'
      )
    }
    const summary = `Liaison directive: ${firstLine(text)}`
    await this.book.mutate(id, (draft) => {
      this.book.pushActivity(draft, 'milestone', summary, null)
    })
    this.signals.send(
      id,
      {
        kind: 'liaison-directive',
        subject: randomUUID(),
        summary,
        by: 'liaison',
        envelope: this.signals.envelope('liaison-directive', text, input.refs)
      },
      'orchestrator'
    )
  }

  private async recordMilestone(id: string, text: string): Promise<void> {
    const updated = await this.book.mutate(id, (draft) => {
      draft.lastOrchestratorReportAt = this.book.now().toISOString()
      this.book.pushActivity(draft, 'milestone', text, null)
    })
    this.milestoneListener?.(updated, text)
  }

  /**
   * The liaison's rewrite of the workstream summary, stored as a new version. A rewrite whose
   * three parts equal the newest version's changes nothing and answers `stored: false`.
   */
  async summarySet(
    id: string,
    input: WorkstreamSummarySetParams,
    caller: WorkstreamCaller
  ): Promise<WorkstreamSummarySetResult> {
    const assertLiaisonMayWrite = (): Workstream => {
      const record = this.book.requireActive(id)
      this.assertCallerIs(id, caller, 'liaison')
      if (record.settings.liaisonEnabled !== true) {
        throw workstreamError('liaison_not_enabled', 'The workstream liaison is turned off.')
      }
      return record
    }
    assertLiaisonMayWrite()
    const parsed = liaisonSummaryInputSchema.safeParse(input)
    if (!parsed.success) {
      throw workstreamError(
        'summary_invalid',
        `The summary needs Where things stand and Next, and each part can be at most ${LIAISON_SUMMARY_PART_MAX} characters.`
      )
    }
    const parts = parsed.data
    const sameAsLatest = (versions: readonly LiaisonSummaryVersion[]): boolean => {
      const latest = versions.at(-1)
      return (
        latest !== undefined &&
        latest.whereThingsStand === parts.whereThingsStand &&
        latest.next === parts.next &&
        latest.risks === parts.risks
      )
    }
    // checks run again inside the queue because a disable, a replacement or an identical write may land first
    return this.book.serialize(id, async () => {
      const current = assertLiaisonMayWrite()
      const versions = current.liaisonSummaries ?? []
      if (sameAsLatest(versions)) {
        return { workstream: structuredClone(current), stored: false }
      }
      const workstream = await this.book.commit(id, (draft) => {
        const written: LiaisonSummaryVersion = {
          ...parts,
          version: (versions.at(-1)?.version ?? 0) + 1,
          reason: versions.length === 0 ? 'first-report' : input.reason,
          writtenAt: this.book.now().toISOString()
        }
        draft.liaisonSummaries = [...versions, written].slice(-LIAISON_SUMMARY_VERSION_CAP)
      })
      return { workstream, stored: true }
    })
  }

  /**
   * Moves the user's seen marker forward to `input.version`, capped at the newest version. The
   * marker never decreases. The RPC layer restricts the caller to user transport.
   */
  async summaryMarkSeen(
    id: string,
    input: Pick<WorkstreamSummaryMarkSeenParams, 'version'>
  ): Promise<{ workstream: Workstream }> {
    const nextSeen = (record: Workstream): number =>
      Math.max(
        record.liaisonSummarySeenVersion ?? 0,
        Math.min(input.version, record.liaisonSummaries?.at(-1)?.version ?? 0)
      )
    const current = this.book.requireActive(id)
    if (nextSeen(current) === (current.liaisonSummarySeenVersion ?? 0)) {
      return { workstream: structuredClone(current) }
    }
    const workstream = await this.book.mutate(id, (draft) => {
      draft.liaisonSummarySeenVersion = nextSeen(draft)
    })
    return { workstream }
  }

  // attached files

  /** Refuses a worker session that does not run in one of this workstream's members. */
  async assertWorkerMember(id: string, workerSessionId: string): Promise<Member> {
    const record = this.book.requireActive(id)
    const workspace = await this.options.ports.sessionWorkspace(workerSessionId)
    const member = workspace
      ? record.members.find(
          (entry) =>
            entry.hostId === workspace.hostId && entry.workspaceKey === workspace.workspaceKey
        )
      : undefined
    if (!member) {
      throw workstreamError('worker_not_member', 'That worker is not in this workstream.')
    }
    return member
  }

  async attachFile(
    id: string,
    input: { workerSessionId: string; path: string }
  ): Promise<{ destinationPath: string }> {
    const member = await this.assertWorkerMember(id, input.workerSessionId)
    return copyFileIntoWorkspace({
      folderPath: this.book.require(id).home.folderPath,
      path: input.path,
      destination: await this.options.ports.attachDestination(member)
    })
  }

  private async matchesQuery(record: Workstream, query: string): Promise<boolean> {
    const fields = [record.name, record.tracker?.key, record.tracker?.title]
    if (fields.some((field) => field?.toLowerCase().includes(query))) {
      return true
    }
    const docs = await Promise.all(
      (['brief', 'plan', 'log'] as const).map((doc) =>
        readWorkstreamDoc(record.home.folderPath, doc).catch(() => '')
      )
    )
    return docs.some((text) => text.toLowerCase().includes(query))
  }

  private summarize(record: Workstream): WorkstreamSummary {
    return {
      id: record.id,
      name: record.name,
      tracker: record.tracker,
      archivedAt: record.archivedAt,
      rollup: this.options.ports.rollup?.(record) ?? { needsYou: 0, working: 0, done: 0 },
      liveWorkerCount: this.liveWorkerCount(record),
      home: record.home,
      orchestrator: {
        agentSessionId: record.orchestrator.agentSessionId,
        state: record.orchestrator.state
      }
    }
  }

  private liveWorkerCount(record: Workstream): number {
    return this.options.ports.liveWorkerCount(record.runId)
  }

  private findByAgentSession(agentSessionId: string): Workstream | undefined {
    return (
      this.book.findByOrchestratorSession(agentSessionId) ??
      this.book
        .all()
        .find(
          (record) =>
            record.archivedAt === null && record.liaison?.agentSessionId === agentSessionId
        )
    )
  }

  private assertCallerIs(id: string, caller: WorkstreamCaller, allowed: WorkstreamActor): void {
    const role = this.roleFor(id, caller)
    if (role !== allowed) {
      throw workstreamError(
        'caller_not_allowed',
        `Only the ${allowed} can do this, and the caller is the ${role}.`,
        { role }
      )
    }
  }

  private notifyUserTodo(id: string, by: WorkstreamActor, todo: Todo | null): void {
    if (by === 'user') {
      this.userTodoChange?.(id, todo)
    }
  }
}
