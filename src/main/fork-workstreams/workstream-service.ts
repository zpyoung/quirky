import type { WorkspaceKey } from '../../shared/folder-workspace-types'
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
  WorkstreamDocKind,
  WorkstreamSummary
} from '../../shared/fork-workstreams/workstream-types'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import { copyFileIntoWorkspace } from './workstream-attach-file'
import { buildClosePreview } from './workstream-close'
import { workstreamError, type WorkstreamCaller } from './workstream-escalation-port'
import { readWorkstreamDoc, appendWorkstreamLog } from './workstream-folder'
import { WorkstreamLifecycle } from './workstream-lifecycle'
import { WorkstreamMembers } from './workstream-members'
import { WorkstreamRecordBook } from './workstream-record-book'
import type { WorkstreamServiceOptions } from './workstream-service-ports'
import { appendTodo, patchTodo, reorderTodos, type TodoPatch } from './workstream-todos'
import type { WorkstreamWorkerHooks } from '../runtime/orchestration/workstream-worker-hooks'

export type { WorkstreamPorts, WorkstreamServiceOptions } from './workstream-service-ports'

/** The orchestrator fields a supervisor may change; the agent, model and Run stay as created. */
export type OrchestratorPatch = Partial<
  Pick<WorkstreamOrchestrator, 'agentSessionId' | 'providerSessionId' | 'state' | 'restarts'>
>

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

  constructor(private readonly options: WorkstreamServiceOptions) {
    this.book = new WorkstreamRecordBook(options.store, options)
    this.members = new WorkstreamMembers(this.book, options.ports)
    this.lifecycle = new WorkstreamLifecycle(this.book, options.ports)
    this.userTodoChange = options.onUserTodoChange
    this.milestoneListener = options.onMilestone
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

  /** Resolves an omitted id from the verified orchestrator session, else returns the one given. */
  resolveId(id: string | undefined, caller: WorkstreamCaller): string {
    if (id !== undefined) {
      return id
    }
    const found = caller.agentSessionId
      ? this.book.findByOrchestratorSession(caller.agentSessionId)
      : undefined
    if (!found) {
      throw workstreamError(
        'workstream_not_found',
        'This session does not orchestrate a workstream, so name one with its id.'
      )
    }
    return found.id
  }

  /** The id of the active workstream this verified session orchestrates, or null when it runs none. */
  orchestratedWorkstreamId(caller: WorkstreamCaller): string | null {
    return caller.agentSessionId
      ? (this.book.findByOrchestratorSession(caller.agentSessionId)?.id ?? null)
      : null
  }

  /** `orchestrator` only for the verified session that runs this workstream. */
  actorFor(id: string, caller: WorkstreamCaller): WorkstreamActor {
    const session = this.book.all().find((record) => record.id === id)?.orchestrator.agentSessionId
    return caller.agentSessionId !== null && session === caller.agentSessionId
      ? 'orchestrator'
      : 'user'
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
    return this.members.hooks()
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
    const updated = await this.book.mutate(id, (draft) => {
      this.book.pushActivity(draft, 'milestone', text, null)
    })
    this.milestoneListener?.(updated, text)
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

  private notifyUserTodo(id: string, by: WorkstreamActor, todo: Todo | null): void {
    if (by === 'user') {
      this.userTodoChange?.(id, todo)
    }
  }
}
