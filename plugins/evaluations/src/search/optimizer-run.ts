import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { DatasetProblem } from '../dataset/case-store'
import { canonicalDigest, type JsonValue } from '../evidence/canonical-digest'
import {
  actorSchema,
  decisionReason,
  epochMsSchema,
  sha256Schema,
  tokenSchema,
  type Actor,
  type DecisionReason
} from '../evidence/evidence-records'
import { searchObjectiveDigest } from '../evidence/search-objective'
import type { RecordedStore } from '../experiments/attempt-recording'
import type { StateKey } from '../records/evaluation-records'
import type { DeliveredDraft } from './attempt-events'
import { isReadableJson } from './draft-validation'
import { loadManualSearch, MANUAL_SEARCH, searchState, startedSearch } from './manual-search'
import {
  optimizerGuaranteeProblems,
  optimizerWorker,
  type LiveApproval,
  type OptimizerSupport
} from './optimizer-worker'
import { draftCandidate, protectedInputs, type SearchFile } from './search-file'
import type { SearchPolicy } from './search-policy'
import { draftRequestSchema, type DraftRequest, type SearchService } from './search-ports'

/** The optimizer approval binding of one search, under the search's own ID. */
export const OPTIMIZER_RUN = 'optimizer-run'
/** One draft send's disposable folder and session, keyed by a digest of its operation ID. */
export const OPTIMIZER_DRAFT = 'optimizer-draft'

const agentName = z.string().min(1).max(64)

/**
 * A scoped, immutable owner approval to draft one approved search's drafts with an agent
 * instead of a person. It binds the search objective, the provider, the per-draft spend and
 * time caps, and the host contracts and guarantees probed when it was given. Nothing dispatches
 * without it, a resumed search re-verifies it before every start, and manual drafting stays
 * the mode whenever it is absent, disabling or unprovable on this host.
 */
export const optimizerBindingSchema = z.strictObject({
  version: z.literal(1),
  searchId: tokenSchema,
  objectiveDigest: sha256Schema,
  agent: agentName,
  model: tokenSchema,
  costMicros: z.number().int().positive(),
  activeMs: z.number().int().positive(),
  contracts: z.record(tokenSchema, z.number().int().positive()),
  support: z.strictObject({
    isolated: z.literal(true),
    filesOutsideWorkspace: z.literal('denied'),
    workspaceWrites: z.literal('confined'),
    hardCostCap: z.literal(true),
    readOnlyTools: z.array(tokenSchema).min(1).max(32)
  }),
  by: actorSchema,
  at: epochMsSchema,
  /** No draft starts after this. A resumed search re-verifies it at dispatch, not only at approval. */
  expiresAt: epochMsSchema,
  /** `disabling` starts no new draft; in-flight drafts drain, then the binding goes away. */
  state: z.enum(['enabled', 'disabling']),
  disabledAt: epochMsSchema.nullable()
})

export type OptimizerBinding = z.infer<typeof optimizerBindingSchema>

/** What one draft send was given and what came of it. The request and parent artifact are stored with it. */
export const optimizerRowSchema = z.strictObject({
  version: z.literal(1),
  searchId: tokenSchema,
  sendOperationId: tokenSchema,
  attemptId: tokenSchema,
  request: draftRequestSchema,
  artifact: z.custom<JsonValue>((value) => isReadableJson(value)),
  folderOperationId: tokenSchema,
  hostWorkspaceId: z.string().min(1).max(256).nullable(),
  sessionId: z.string().min(1).max(256).nullable(),
  phase: z.enum(['opening', 'running', 'closing', 'done', 'failed']),
  problem: tokenSchema.nullable(),
  at: epochMsSchema
})

export type OptimizerRow = z.infer<typeof optimizerRowSchema>

export type OptimizerProbe = {
  contracts: Readonly<Record<string, number>>
  support: OptimizerSupport
}

export type OptimizerChoice = {
  agent: string
  model: string
  costMicros: number
  activeMs: number
}

const bindingKey = ({ projectKey }: RecordedStore, searchId: string): StateKey => ({
  projectKey,
  kind: OPTIMIZER_RUN,
  stateId: searchId
})

/** The state ID of the row one send owns, derived so a restart finds the same row. */
export const optimizerRowId = (sendOperationId: string): string =>
  `draft-${canonicalDigest('optimizer-draft', sendOperationId).slice(0, 40)}`

const rowKey = (store: RecordedStore, sendOperationId: string): StateKey => ({
  projectKey: store.projectKey,
  kind: OPTIMIZER_DRAFT,
  stateId: optimizerRowId(sendOperationId)
})

const loadBinding = (store: RecordedStore, searchId: string): OptimizerBinding | null => {
  const stored = store.records.state(bindingKey(store, searchId))
  return stored ? optimizerBindingSchema.parse(stored.state) : null
}

/** The approval binding of a search, or null when nobody approved an optimizer for it. */
export function loadOptimizerBinding(
  store: RecordedStore,
  searchId: string
): OptimizerBinding | null {
  return loadBinding(store, searchId)
}

function saveBinding(store: RecordedStore, binding: OptimizerBinding): void {
  const key = bindingKey(store, binding.searchId)
  const stored = store.records.state(key)
  if (stored) {
    store.records.saveState(key, stored.revision, { state: binding, isOpen: true, at: binding.at })
  } else {
    store.records.openState(key, { documentDigest: null, state: binding, at: binding.at })
  }
}

/** Digest of the fields approval binds and re-approval cannot quietly change under a draft. */
export function optimizerBindingDigest(binding: OptimizerBinding): string {
  const { state: _state, disabledAt: _disabledAt, ...immutable } = binding
  return canonicalDigest('optimizer-binding', immutable)
}

/**
 * Binds an approved, started search to optimizer drafting, if the host as probed qualifies on
 * every guarantee and no approval still stands for it. The reasons say what is missing; an
 * empty list means the binding is saved. Call it for a desktop invocation: the caller owns the actor.
 */
export function approveOptimizerRun(
  store: RecordedStore,
  searchId: string,
  probe: OptimizerProbe,
  choice: OptimizerChoice,
  by: Actor,
  now: number
): DecisionReason[] {
  const { value } = loadManualSearch(store, searchId)
  if (value.start === null) {
    return [decisionReason('optimizer_search_not_started', searchId)]
  }
  const existing = loadBinding(store, searchId)
  if (existing?.state === 'enabled') {
    return [decisionReason('optimizer_already_approved', searchId)]
  }
  if (existing?.state === 'disabling') {
    return [decisionReason('optimizer_disabling', searchId)]
  }
  const problems = optimizerGuaranteeProblems(probe.contracts, probe.support)
  if (problems.length > 0) {
    return problems
  }
  const { objective } = value.start
  if (choice.costMicros <= 0) {
    return [decisionReason('optimizer_cost_cap_missing', searchId)]
  }
  if (choice.activeMs <= 0) {
    return [decisionReason('optimizer_time_cap_missing', searchId)]
  }
  if (choice.costMicros > value.file.limits.costMicros) {
    return [decisionReason('optimizer_cap_above_search_budget', 'costMicros')]
  }
  if (choice.activeMs > objective.limits.deadlineAt - now) {
    return [decisionReason('optimizer_cap_above_search_budget', 'activeMs')]
  }
  if (now >= objective.limits.deadlineAt) {
    return [decisionReason('optimizer_approval_expired', searchId)]
  }
  const binding: OptimizerBinding = {
    version: 1,
    searchId,
    objectiveDigest: searchObjectiveDigest(objective),
    agent: choice.agent,
    model: choice.model,
    costMicros: choice.costMicros,
    activeMs: choice.activeMs,
    contracts: { ...probe.contracts },
    support: {
      isolated: true,
      filesOutsideWorkspace: 'denied',
      workspaceWrites: 'confined',
      hardCostCap: true,
      readOnlyTools: [...(probe.support.readOnlyTools ?? [])]
    },
    by,
    at: now,
    expiresAt: objective.limits.deadlineAt,
    state: 'enabled',
    disabledAt: null
  }
  store.records.transaction(() => saveBinding(store, binding))
  return []
}

/** Marks the binding disabling: no new draft starts, in-flight drafts drain, manual drafting resumes. */
export function disableOptimizerRun(store: RecordedStore, searchId: string, now: number): void {
  store.records.transaction(() => {
    const binding = loadBinding(store, searchId)
    if (binding?.state === 'enabled') {
      saveBinding(store, { ...binding, state: 'disabling', disabledAt: now })
    }
  })
}

/** Takes the binding back, so manual drafting drives the search again. */
export function removeOptimizerBinding(store: RecordedStore, searchId: string): void {
  store.records.transaction(() => {
    const key = bindingKey(store, searchId)
    if (store.records.state(key)) {
      store.records.removeState(key)
    }
  })
}

function saveRow(store: RecordedStore, row: OptimizerRow): void {
  const key = rowKey(store, row.sendOperationId)
  const isOpen = row.phase !== 'done' && row.phase !== 'failed'
  const stored = store.records.state(key)
  if (stored) {
    store.records.saveState(key, stored.revision, { state: row, isOpen, at: row.at })
  } else if (isOpen) {
    store.records.openState(key, { documentDigest: null, state: row, at: row.at })
  }
}

function allRows(store: RecordedStore): OptimizerRow[] {
  const { projectKey } = store
  const keys = [
    ...store.records.openStates(projectKey, OPTIMIZER_DRAFT),
    ...store.records.closedStates(projectKey, OPTIMIZER_DRAFT)
  ]
  return keys.flatMap((key) => {
    const stored = store.records.state(key)
    return stored ? [optimizerRowSchema.parse(stored.state)] : []
  })
}

/** The row a dispatched send registered before its session started, if it still has one. */
export function optimizerRowBySend(
  store: RecordedStore,
  sendOperationId: string
): OptimizerRow | null {
  const rows = allRows(store).filter((row) => row.sendOperationId === sendOperationId)
  return rows.find((row) => row.phase === 'opening' || row.phase === 'running') ?? rows[0] ?? null
}

/** The row of the session a start or a receipt lookup named. */
export function optimizerRowBySession(
  store: RecordedStore,
  sessionId: string
): OptimizerRow | null {
  return allRows(store).find((row) => row.sessionId === sessionId) ?? null
}

/** Draft sends of one search whose folder or session may still be live. */
export function openOptimizerRows(store: RecordedStore, searchId: string): OptimizerRow[] {
  return allRows(store).filter(
    (row) => row.searchId === searchId && (row.phase === 'opening' || row.phase === 'running')
  )
}

const phaseAfterClose = (row: OptimizerRow): OptimizerRow['phase'] =>
  row.phase === 'running' || (row.phase === 'closing' && row.sessionId !== null) ? 'done' : 'failed'

const folderSpec = (projectKey: string, row: OptimizerRow) => ({
  operationId: row.folderOperationId,
  projectKey,
  // The host refuses a name that another draft's folder still has.
  name: row.folderOperationId,
  seedFiles: [
    { relativePath: 'parent-artifact.json', content: JSON.stringify(row.artifact) },
    { relativePath: 'brief.json', content: JSON.stringify(row.request.brief) }
  ]
})

/**
 * Closes one send's folder, marking the row closed only on the host's positive proof that
 * the folder is deleted. Any failure leaves the row `closing` with the cleanup outstanding,
 * persisted, so a later pass can reconcile it by operation ID after a restart.
 */
async function closeRow(
  store: RecordedStore,
  context: OptimizerContext,
  row: OptimizerRow
): Promise<void> {
  if (row.phase === 'done' || row.phase === 'failed') {
    return
  }
  const { projectKey } = store
  let hostWorkspaceId = row.hostWorkspaceId
  if (hostWorkspaceId === null) {
    const made = await context.workspaces
      .createFolder(folderSpec(projectKey, row))
      .catch(() => null)
    if (made?.status === 'created') {
      hostWorkspaceId = made.workspaceId
    }
  }
  if (hostWorkspaceId !== null) {
    const deleted = await context.workspaces
      .deleteFolder({
        operationId: `optimizer-delete-${canonicalDigest('optimizer-delete', row.sendOperationId).slice(0, 40)}`,
        projectKey,
        workspaceId: hostWorkspaceId
      })
      .catch(() => null)
    if (
      deleted?.status === 'deleted' ||
      (deleted?.status === 'refused' && deleted.code === 'not_found')
    ) {
      saveRow(store, {
        ...row,
        hostWorkspaceId,
        phase: phaseAfterClose(row),
        problem: null,
        at: Date.now()
      })
      return
    }
  }
  saveRow(store, {
    ...row,
    hostWorkspaceId,
    phase: 'closing',
    problem: 'cleanup_outstanding',
    at: Date.now()
  })
}

/** Retries every outstanding folder cleanup of one search. Safe to call on every pass. */
export async function reconcileOptimizerScopes(
  store: RecordedStore,
  searchId: string,
  context: OptimizerContext
): Promise<void> {
  for (const row of allRows(store)) {
    if (row.searchId !== searchId || row.phase !== 'closing') {
      continue
    }
    const fresh = optimizerRowBySend(store, row.sendOperationId)
    if (fresh !== null) {
      await closeRow(store, context, fresh)
    }
  }
}

/** Retries the cleanup of a draft whose search is over. An open search's own pass does the others. */
export async function reconcileOptimizerDraft(
  store: RecordedStore,
  stateId: string,
  context: OptimizerContext
): Promise<void> {
  const { records, projectKey } = store
  const stored = records.state({ projectKey, kind: OPTIMIZER_DRAFT, stateId })
  const row = stored ? optimizerRowSchema.parse(stored.state) : null
  if (
    row?.phase === 'closing' &&
    !records.state({ projectKey, kind: MANUAL_SEARCH, stateId: row.searchId })?.isOpen
  ) {
    await closeRow(store, context, row)
  }
}

/** Whether a search was frozen for this approval. One frozen before it keeps its manual drafting. */
export const isOptimizerPolicy = (
  { models, draftBound }: SearchPolicy,
  { model, costMicros, activeMs }: OptimizerBinding
): boolean =>
  models.length === 1 &&
  models[0] === model &&
  draftBound.costMicros === costMicros &&
  draftBound.activeMs === activeMs

type OptimizerContext = Pick<Context, 'sessions' | 'workspaces' | 'contracts'>

/**
 * The optimizer worker for one search, or null when the search may not use one: no approval,
 * an objective the approval does not bind, or a policy frozen for manual drafting
 * (an older host's search, or one created before approval). Null always means manual drafting.
 * A disabling approval still returns a worker: in-flight drafts settle through it while new
 * starts refuse on the live reload, until the binding drains away.
 */
export function optimizerWorkerForSearch(
  store: RecordedStore,
  searchId: string,
  file: SearchFile,
  context: OptimizerContext
): SearchService<DraftRequest, DeliveredDraft> | null {
  const binding = loadBinding(store, searchId)
  if (!binding) {
    return null
  }
  const state = searchState(store, searchId)
  if (state === null) {
    return null
  }
  if (!isOptimizerPolicy(state.policy, binding)) {
    return null
  }
  const { objective } = startedSearch(store, searchId).value.start
  if (searchObjectiveDigest(objective) !== binding.objectiveDigest) {
    return null
  }
  const { projectKey } = store
  const closeScope = async (sendOperationId: string): Promise<void> => {
    const row = optimizerRowBySend(store, sendOperationId)
    if (row !== null) {
      await closeRow(store, context, row)
    }
  }
  return optimizerWorker({
    hosts: context.sessions,
    contractsOf: () => context.contracts,
    projectKey,
    agent: binding.agent,
    model: binding.model,
    enforcesLimits: binding.support.hardCostCap,
    approvalDigest: optimizerBindingDigest(binding),
    materialize: async (request, artifact) => {
      let row = optimizerRowBySend(store, request.operationId)
      if (row === null) {
        const created: OptimizerRow = {
          version: 1,
          searchId,
          sendOperationId: request.operationId,
          attemptId: request.brief.attemptId,
          request,
          artifact: artifact as JsonValue,
          folderOperationId: `optimizer-folder-${canonicalDigest('optimizer-folder', request.operationId).slice(0, 40)}`,
          hostWorkspaceId: null,
          sessionId: null,
          phase: 'opening',
          problem: null,
          at: Date.now()
        }
        store.records.transaction(() => saveRow(store, created))
        row = created
      } else if (row.phase !== 'opening' && row.phase !== 'running') {
        // An earlier start of this send was refused, and its folder is gone or on its way out.
        const isGone = row.phase !== 'closing'
        row = {
          ...row,
          hostWorkspaceId: isGone ? null : row.hostWorkspaceId,
          phase: 'opening',
          problem: null,
          at: Date.now()
        }
        saveRow(store, row)
      }
      if (row.hostWorkspaceId !== null) {
        return { hostWorkspaceId: row.hostWorkspaceId }
      }
      const made = await context.workspaces.createFolder(folderSpec(projectKey, row))
      if (made.status === 'refused') {
        throw new DatasetProblem('optimizer_workspace_refused')
      }
      saveRow(store, { ...row, hostWorkspaceId: made.workspaceId, at: Date.now() })
      return { hostWorkspaceId: made.workspaceId }
    },
    candidateFor: (artifact, attemptId) => draftCandidate(file, attemptId, artifact),
    protectedInputsOf: () => protectedInputs(file, objective.dataset),
    contextOf: async (reference) => {
      const row = optimizerRowBySession(store, reference)
      return row === null ? null : { request: row.request, artifact: row.artifact }
    },
    noteSession: async (sendOperationId, reference) => {
      const row = optimizerRowBySend(store, sendOperationId)
      if (row === null) {
        console.error('Optimizer session without a draft row', sendOperationId)
        return
      }
      saveRow(store, {
        ...row,
        sessionId: reference,
        phase: row.phase === 'opening' ? 'running' : row.phase,
        at: Date.now()
      })
    },
    closeScope,
    liveApproval: async (): Promise<LiveApproval | null> => {
      const live = loadBinding(store, searchId)
      return live?.state === 'enabled'
        ? {
            costMicros: live.costMicros,
            activeMs: live.activeMs,
            digest: optimizerBindingDigest(live),
            projectKey,
            agent: live.agent,
            model: live.model
          }
        : null
    }
  })
}
