export const WORKSTREAMS_SCHEMA_VERSION = 1 as const

export type WorkstreamStatus = 'active' | 'stopped' | 'closing' | 'archived'
export type MemberKind = 'home' | 'owned' | 'attached'
export type TodoState = 'open' | 'in-progress' | 'done'
export type DecisionState = 'awaiting-liaison' | 'waiting-on-you' | 'settled'
export type DecisionFloor = 'scope-change' | 'irreversible'

export type TrackerLink = {
  namespace: string
  projectKey: string
  uid: string
  id: string
  revision: number
}

export type WorkstreamMember = {
  memberKey: string
  kind: MemberKind
  workspaceId: string
  hostId: string
  repoId: string | null
  branch: string | null
  label: string
  isFolder: boolean
  attachedAt: number
  createdByOpId: string | null
}

export type WorkstreamTodo = {
  id: string
  text: string
  state: TodoState
  ownerSessionId: string | null
  position: number
  createdAt: number
  updatedAt: number
}

export type WorkstreamActivity = {
  id: string
  kind: 'milestone' | 'log' | 'report' | 'directive' | 'decision' | 'lifecycle' | 'attachment'
  actor: string
  summary: string
  payload: Record<string, unknown> | null
  createdAt: number
}

export type WorkstreamDecisionOption = {
  id: string
  label: string
  description?: string
}

export type WorkstreamDecision = {
  id: string
  state: DecisionState
  question: string
  options: WorkstreamDecisionOption[]
  floor: DecisionFloor | null
  todoId: string | null
  correlationId: string | null
  requestedBy: string
  requestedAt: number
  answerOptionId: string | null
  answerText: string | null
  answeredBy: string | null
  answeredAt: number | null
  precedentId: string | null
  approvalId: string | null
  /** Also the question's generation: each reopen is asked under its own correlation id. */
  reopenCount: number
  withdrawnByCloseAt?: number
  /** Saved before the owner is asked, so a retry after a crash submits under the same ids. */
  submitOperationId?: string
  lifecycleEpoch?: number
  unsentReason?: UnsentReason
  /** Filed for a domain owner, who alone answers it until it is passed to you. */
  consultation?: { domain: string }
  /** Asks you to close this workstream for an agent on a paired device. */
  closeRequest?: WorkstreamCloseRequest
}

/** One checkout a close request would delete, as it was when you were asked. */
export type RequestedCheckout = {
  memberKey: string
  workspaceId: string
  label: string
  branch: string | null
  headOid: string
  /** Null when the host couldn't tell. */
  unpushedCommits: number | null
}

/** What you were asked to close, and what became of it after you approved. */
export type WorkstreamCloseRequest = {
  /** The members and their commits when you were asked. */
  evidence: string
  /** The evidence with what would be deleted, so the same request is recognized. */
  digest: string
  memberKeys: string[]
  checkouts: RequestedCheckout[]
  /** Only an approval from Needs you sets this, and nothing closes without it. */
  run?: {
    state: 'approved' | 'closed' | 'partly_closed' | 'not_closed'
    reason: string | null
    approvedAt: number
    tries: number
  }
}

export type UnsentReason = 'refused' | 'no_inbox' | 'unreachable'

export const LIAISON_ROUTING_POLICY = {
  batchWindowMs: 180_000,
  requireOwnerForFloors: ['scope-change', 'irreversible'] as readonly DecisionFloor[],
  fallbackToOwnerNotice: 'Liaison unavailable; routed directly to owner.',
  timedOutNotice: 'The liaison did not answer in time; passed to the owner.'
}

export type WorkstreamRule = {
  id: string
  text: string
  fromDecisionId: string | null
  createdBy: string
  createdAt: number
}

export type WorkstreamSummary = {
  version: number
  stand: string
  next: string
  risks: string | null
  reason: string
  updatedBy: string
  updatedAt: number
  seenVersion: number
}

export type WorkstreamSessionRecord = {
  sessionId: string
  leaseId?: string
  surface?: 'chat' | 'terminal'
  role: 'orchestrator' | 'liaison' | 'worker'
  memberKey: string | null
  hostId: string
  agent: string
  model: string | null
  startedAt: string
  stoppedAt: string | null
}

export type WorkstreamRecord = {
  id: string
  slug: string
  projectKey: string
  ownerHostId: string
  name: string
  goal: string
  status: WorkstreamStatus
  restricted: boolean
  lifecycleEpoch: number
  revision: number
  membershipRevision: number
  homeWorkspaceId: string | null
  homePath: string | null
  orchestratorAgent: string
  orchestratorModel: string | null
  orchestratorSessionId: string | null
  orchestratorRestartCount: number
  orchestratorRestart?: { ownerId: string; lifecycleEpoch: number } | null
  liaisonEnabled: boolean
  liaisonAgent: string
  liaisonModel: string | null
  liaisonSessionId: string | null
  /** A launch with no recorded outcome yet; absent on records from before it was saved. */
  liaisonLaunch?: { operationId: string; systemPrompt: string }
  branchPrefix: string
  workerCap: number
  tracker: TrackerLink | null
  stopReason: string | null
  /** The close that set `closing`, which only that close may resume. */
  closingOperationId?: string
  createdResources: { kind: 'folder' | 'worktree'; workspaceId: string; hostId: string }[]
  members: WorkstreamMember[]
  todos: WorkstreamTodo[]
  activity: WorkstreamActivity[]
  decisions: WorkstreamDecision[]
  rules: WorkstreamRule[]
  summary: WorkstreamSummary | null
  sessions: WorkstreamSessionRecord[]
  createdAt: number
  updatedAt: number
  archivedAt: number | null
}

export type ScopeLeaseRecord = {
  leaseId: string
  token: string
  scopeId: string
  projectKey: string
  consumerPluginKey: string
  operationId: string
  restricted: boolean
  lifecycleEpoch: number
  acquiredAt: number
  expiresAt: number
  releasedAt: number | null
}

export type ClosePreviewMemberAssessment = {
  memberKey: string
  workspaceId: string
  hostId: string
  kind: MemberKind
  label: string
  exists: boolean
  reachable: boolean
  dirty: boolean | null
  unpushedCommits: number | null
  merged: boolean | null
  activeSessions: number
  headOid: string | null
  branch: string | null
  canRemove: boolean
  preselectedRemove: boolean
  safetyReason: string
}

export type ClosePreviewRecord = {
  previewId: string
  workstreamId: string
  projectKey: string
  revision: number
  membershipRevision: number
  lifecycleEpoch: number
  memberDigest: string
  members: ClosePreviewMemberAssessment[]
  createdAt: number
  expiresAt: number
}

export function slugifyWorkstreamName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return base || 'workstream'
}

export function uniqueWorkstreamSlug(
  name: string,
  taken: ReadonlySet<string>,
  nowMs: () => number
): string {
  const base = slugifyWorkstreamName(name)
  if (!taken.has(base)) {
    return base
  }
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${base}-${i}`
    if (!taken.has(candidate)) {
      return candidate
    }
  }
  return `${base}-${nowMs()}`
}

export function allocateMemberBranch(
  branchPrefix: string,
  slug: string,
  existingBranches: ReadonlySet<string>
): string {
  const cleanPrefix = branchPrefix.replace(/^\/+|\/+$/g, '') || 'ws'
  const candidate = `${cleanPrefix}/${slug}`
  if (!existingBranches.has(candidate)) {
    return candidate
  }
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const next = `${candidate}-${suffix}`
    if (!existingBranches.has(next)) {
      return next
    }
  }
  return `${candidate}-${Date.now()}`
}

export function buildSeedDocuments(input: {
  name: string
  goal: string
  tracker: TrackerLink | null
}): { relativePath: string; content: string }[] {
  const trackerLine = input.tracker
    ? `\nTracker: ${input.tracker.namespace} ${input.tracker.id}\n`
    : ''
  return [
    {
      relativePath: 'brief.md',
      content: `# ${input.name}\n\n${input.goal || 'Goal pending.'}\n${trackerLine}`
    },
    {
      relativePath: 'plan.md',
      content: `# Plan\n\n- [ ] Break down milestones and member worktrees\n`
    },
    {
      relativePath: 'log.md',
      content: `# Decision & Activity Log\n\n- Workstream initialized.\n`
    }
  ]
}

export function buildOrchestratorPreamble(ws: WorkstreamRecord): string {
  const memberLines = ws.members
    .map((m) => `- ${m.memberKey} (${m.kind}, host=${m.hostId}, branch=${m.branch ?? 'none'})`)
    .join('\n')
  const refusedRepoLines = ws.activity
    .filter((entry) => entry.payload?.refusedRepoId)
    .map((entry) => `- ${entry.summary}`)
    .join('\n')
  return [
    `You are the Orchestrator for Workstream "${ws.name}" (${ws.id}, epoch ${ws.lifecycleEpoch}).`,
    `Goal: ${ws.goal || '(none)'}`,
    ...(ws.tracker?.namespace === 'quirky.issues'
      ? [
          `Linked issue: ${ws.tracker.namespace} ${ws.tracker.id}, project ${ws.tracker.projectKey}. Read the full issue with that project's issue tools before starting. When the work is complete, update the issue to done using its current revision.`
        ]
      : []),
    `Worker cap: ${ws.workerCap}. Liaison: ${ws.liaisonEnabled ? 'enabled' : 'disabled'}.`,
    `Members:\n${memberLines || '- (home only)'}`,
    ...(refusedRepoLines
      ? [
          `Repos requested at creation that could not be added:\n${refusedRepoLines}\nUnless one is listed under Members now, it has no workspace here. Do not assume its part of the goal is covered.`
        ]
      : []),
    `Coordinate workers within approved member workspaces, keep todos updated, and route decisions through workstream decision tools.`,
    `When a pipeline is applied, read stage_show with scopeId=${ws.id} in quirky.pipelines. Use stage_launch for stage workers and stage_advance after handoff. Interactive stages open for the owner; do not start another worker for them.`,
    `Before starting work, record its tasks with workstreams_todo_add, including review and merge steps required by the goal. When the goal is achieved, mark those tasks done with workstreams_todo_update and report the final outcome with workstreams_summary_set. Register every work workspace below. Completed tasks and merged member reviews let Workstreams move finished work to Archive automatically without deleting files or stopping agents. Idle or ended agents alone do not prove completion.`,
    `After each CLI worktree creation or agent launch, register it with workstreams_member_attach so the owner can see its agents and PR/MR. Discover the tool schema with quirky plugin tools quirky.workstreams --project ${JSON.stringify(ws.projectKey)} --json. Call it with quirky plugin call quirky.workstreams workstreams_member_attach --project ${JSON.stringify(ws.projectKey)} --input '<JSON>' --json. Use id=${ws.id}, expectedRevision from workstreams_show, workspaceId from the create result, hostId, label, isFolder, repoId and branch. Open agents on that workspace are registered automatically by the attachment tool. You can also include workers with sessionId and agent for ended or remote agents; use quirky agent list --json to find a terminal agent's session id, not its terminal handle. Register reviewers and later agents by calling the attachment tool again on the same member. On stale_revision, reread and retry the attachment, never relaunch the agent. CLI creation and launch alone do not populate Workstreams progress.`
  ].join('\n\n')
}

export function buildLiaisonPreamble(ws: WorkstreamRecord): string {
  const rulesText = ws.rules.length
    ? ws.rules.map((r) => `- [${r.id}] ${r.text}`).join('\n')
    : '- No standing rules yet.'
  return [
    `You are the Liaison for Workstream "${ws.name}" (${ws.id}, epoch ${ws.lifecycleEpoch}).`,
    `Your role is strategic oversight, answering routine orchestrator decisions against standing rules, passing irreversible or scope-change decisions to the owner, and maintaining the 3-part summary.`,
    `Each decision is sent to you as a message. Settle it with workstreams_decision_settle when a standing rule answers it; otherwise pass it to the owner at once with workstreams_decision_pass.`,
    `Standing rules:\n${rulesText}`,
    `Never launch workers directly; issue directives to the orchestrator instead.`
  ].join('\n\n')
}
