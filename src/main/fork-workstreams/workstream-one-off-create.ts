import { rm } from 'node:fs/promises'
import { normalizeAutomationLaunchOverrides } from '../../shared/fork-automation-launch-settings/automation-launch-overrides-migration'
import { folderWorkspaceKey } from '../../shared/workspace-scope'
import { workstreamBranchBase, workstreamSlug } from '../../shared/fork-workstreams/workstream-slug'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import type { OneOffRunErrorCode } from '../../shared/fork-workstreams/one-off-run-contract'
import type { StableErrorCode } from '../../shared/public-rpc/error-contract'
import type {
  PipelineDefinition,
  PipelineRun
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { WorkflowOrigin } from '../../shared/issues/workflows/workflow-run-types'
import type {
  OneOffOutcome,
  OneOffRunInfo,
  OneOffStarter,
  TrackerRef,
  Workstream,
  WorkstreamActor,
  WorkstreamCreateParams
} from '../../shared/fork-workstreams/workstream-types'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import { workstreamError } from './workstream-escalation-port'
import {
  createWorkstreamFolder,
  ensureWorkstreamFolder,
  planWorkstreamFolder,
  readWorkstreamDoc,
  seedWorkstreamDocs,
  workstreamsRootForWorkspaceDir,
  type TrackerBriefDetails
} from './workstream-folder'
import type { ProvisioningEntry } from './workstream-provisioning-journal'
import type { WorkstreamLifecyclePipelineHooks } from './workstream-lifecycle'
import type { WorkstreamRecordBook } from './workstream-record-book'
import type { WorkstreamPorts } from './workstream-service-ports'
import { createWorkstreamId } from './workstream-store'

export type OneOffCreateInput = {
  workspaceKey: WorkspaceKey
  hostId: string
  workspaceLabel: string
  pipelineId: string
  pipelineName: string
  goal: string
  tracker: TrackerRef | null
  startStageId: string | null
  orchestratorAgent: string
  orchestratorModel: string | null
  startedBy: OneOffStarter
  /** A workflow step's identity; a second create with the same step key returns the first run. */
  origin?: WorkflowOrigin
  /** Applied in place of the library's pipeline, so later library edits cannot change the launch. */
  pinnedDefinition?: PipelineDefinition
}

export type AttachSingleMember = (
  id: string,
  target: { hostId: string; workspaceKey: WorkspaceKey },
  actor: WorkstreamActor
) => Promise<Workstream>

export type ProvisionRecordArgs = {
  name: string
  tracker: TrackerRef | null
  details: TrackerBriefDetails | null
  orchestratorAgent: string
  orchestratorModel: string | null
  orchestratorLaunchOverrides?: WorkstreamCreateParams['orchestratorLaunchOverrides']
  anchorRepoId: string | null
  liaisonEnabled: boolean
  oneOff: OneOffRunInfo | null
  origin?: WorkflowOrigin
  workerBase?: Workstream['workerBase']
  /** The identity a workflow-origin create chose first; effects are looked up by it before they are made. */
  journaled?: ProvisioningEntry
}

export type ProvisionedRecord = {
  id: string
  folder: { slug: string; folderPath: string }
  homeWorkspaceId: string
}

/** The lifecycle steps a one-off create reuses from an ordinary create. */
export type RecordCreationDeps = { book: WorkstreamRecordBook; ports: WorkstreamPorts }

export type OneOffCreateDeps = RecordCreationDeps & {
  hooks: WorkstreamLifecyclePipelineHooks | undefined
  attachMember: AttachSingleMember | undefined
  launchOrchestrator: (id: string, mode: 'fresh' | 'reopen', brief: string) => Promise<void>
  /** Finishes a half-made record in place; the create lock is already held. */
  resumeCreate: (
    id: string,
    pinned: PipelineDefinition | undefined,
    options: { attempt?: number; pipelineId?: string }
  ) => Promise<Workstream>
}

const STABLE_CODE_FOR_ONE_OFF_ERROR = {
  one_off_goal_required: 'invalid_argument',
  one_off_run_active: 'conflict',
  one_off_pipeline_unavailable: 'conflict',
  one_off_orchestrator_unavailable: 'unavailable',
  not_found: 'not_found',
  not_one_off: 'invalid_argument',
  already_archived: 'conflict'
} as const satisfies Record<
  Exclude<OneOffRunErrorCode, 'workspace_in_other_workstream' | 'pipeline_not_found'>,
  StableErrorCode
>

/** A one-off refusal whose `reason` is the contract's error code and whose message is shown to the user. */
export function oneOffError(
  code: keyof typeof STABLE_CODE_FOR_ONE_OFF_ERROR,
  message: string,
  data?: Record<string, unknown>
): PublicRpcError {
  return new PublicRpcError(STABLE_CODE_FOR_ONE_OFF_ERROR[code], code, [], data, message)
}

/** The active one-off run on a workspace, if any. */
export function findActiveOneOff(
  records: readonly Workstream[],
  target: { hostId: string; workspaceKey: string }
): Workstream | undefined {
  return records.find(
    (record) =>
      record.archivedAt === null &&
      record.oneOff?.workspaceKey === target.workspaceKey &&
      record.oneOff.hostId === target.hostId
  )
}

/** The record with the highest attempt for a workflow step key, archived ones included. */
export function findRecordByOrigin(
  records: readonly Workstream[],
  stepKey: string
): Workstream | null {
  let best: Workstream | null = null
  for (const record of records) {
    if (record.origin?.stepKey !== stepKey) {
      continue
    }
    const better =
      best === null ||
      record.origin.attempt > (best.origin?.attempt ?? 0) ||
      (record.origin.attempt === (best.origin?.attempt ?? 0) && record.createdAt > best.createdAt)
    if (better) {
      best = record
    }
  }
  return best
}

const DRAFT_PR_URL = /\((https?:\/\/[^)\s]+)\)/

/** The draft PR URL the run's draft-pr gate recorded, or null when no such gate passed. */
export function draftPrUrlOf(run: PipelineRun | undefined): string | null {
  let url: string | null = null
  for (const stage of run?.definition.stages ?? []) {
    if (stage.gate.kind !== 'evidence' || stage.gate.check !== 'draft-pr-open') {
      continue
    }
    for (const result of run?.stages[stage.id]?.gateResults ?? []) {
      const match = result.status === 'passed' ? DRAFT_PR_URL.exec(result.summary) : null
      url = match?.[1] ?? url
    }
  }
  return url
}

/** Records how a one-off run ended on its draft, with the draft PR its gates produced. */
export function recordOneOffEnd(draft: Workstream, outcome: OneOffOutcome): void {
  if (draft.oneOff) {
    draft.oneOff.outcome = outcome
    draft.oneOff.prUrl = draftPrUrlOf(draft.pipelineRun ?? undefined)
  }
}

/**
 * Starts a pipeline run on one existing workspace: the workspace is the run's only member and the
 * pipeline opens at `startStageId`. The caller holds the create lock.
 */
export async function createOneOffRun(
  deps: OneOffCreateDeps,
  input: OneOffCreateInput
): Promise<Workstream> {
  const { book, ports, hooks, attachMember } = deps
  if (!attachMember) {
    throw new Error('one_off_attach_unavailable')
  }
  const { origin } = input
  const earlier = origin
    ? findRecordByOrigin(
        book.all().filter((record) => record.oneOff),
        origin.stepKey
      )
    : null
  if (origin && earlier) {
    if (earlier.archivedAt === null) {
      return deps.resumeCreate(earlier.id, input.pinnedDefinition, {
        attempt: origin.attempt,
        pipelineId: input.pipelineId
      })
    }
    if ((earlier.origin?.attempt ?? 0) >= origin.attempt) {
      return structuredClone(earlier)
    }
  }
  const target = { hostId: input.hostId, workspaceKey: input.workspaceKey }
  const active = findActiveOneOff(book.all(), target)
  if (active) {
    throw oneOffError(
      'one_off_run_active',
      `${active.name} is already running on ${input.workspaceLabel}.`,
      { workstreamId: active.id }
    )
  }
  const holder = book.findOtherHolder(target, '')
  if (holder) {
    throw workstreamError(
      'workspace_in_other_workstream',
      `In workstream ${holder.name}. Use its pipeline instead.`,
      { workstreamId: holder.id }
    )
  }
  await hooks?.validatePipelineBeforeCreate?.(input.pipelineId, input.pinnedDefinition)

  const tracker = input.tracker
  const trackerDetails = tracker ? await ports.fetchTracker(tracker) : null
  const description = [input.goal, trackerDetails?.description?.trim()]
    .filter((part): part is string => Boolean(part))
    .join('\n\n')
  const details: TrackerBriefDetails | null =
    trackerDetails || description
      ? { ...trackerDetails, ...(description ? { description } : {}) }
      : null

  const name = `${input.workspaceLabel} · ${input.pipelineName}`
  const journaled = origin
    ? await beginProvisioning(deps, origin, {
        name,
        trackerKey: tracker?.key,
        workspaceKey: input.workspaceKey,
        orchestratorAgent: input.orchestratorAgent
      })
    : undefined
  const { id, folder, homeWorkspaceId } = await provisionRecord(deps, {
    name,
    tracker,
    details,
    orchestratorAgent: input.orchestratorAgent,
    orchestratorModel: input.orchestratorModel,
    anchorRepoId: null,
    liaisonEnabled: false,
    ...(origin ? { origin } : {}),
    ...(journaled ? { journaled } : {}),
    oneOff: {
      workspaceKey: input.workspaceKey,
      hostId: input.hostId,
      workspaceLabel: input.workspaceLabel,
      goal: input.goal,
      startedBy: input.startedBy,
      startedAt: book.now().toISOString(),
      outcome: null,
      prUrl: null
    }
  })
  try {
    // stage launch resolves its member, so the member must be attached before the pipeline opens
    await attachMember(id, target, 'user')
    await hooks?.onPipelineApplyOnCreate?.(
      id,
      input.pipelineId,
      input.startStageId,
      input.pinnedDefinition
    )
  } catch (error) {
    if (!origin) {
      await rollbackCreatedWorkstream(deps, id, folder.folderPath, homeWorkspaceId, hooks)
    }
    throw error
  }
  const brief = await readWorkstreamDoc(folder.folderPath, 'brief')
  let launchFailure: string | null = null
  await book.serialize(id, async () => {
    const current = book.require(id)
    // an immediately completed pipeline queues its archive ahead of this launch
    if (current.archivedAt !== null || current.pipelineRun?.status === 'completed') {
      return
    }
    await deps.launchOrchestrator(id, 'fresh', brief.trim())
    const launched = book.require(id)
    if (launched.orchestrator.state === 'stopped') {
      launchFailure = launched.activity.at(-1)?.summary ?? 'The orchestrator did not start.'
    }
  })
  if (launchFailure !== null) {
    if (origin) {
      // a stopped result does not show that no session began, so recovery asks before it launches again
      throw new Error(launchFailure)
    }
    await rollbackCreatedWorkstream(deps, id, folder.folderPath, homeWorkspaceId, hooks)
    throw oneOffError('one_off_orchestrator_unavailable', launchFailure)
  }
  return structuredClone(book.require(id))
}

/**
 * Chooses and persists the identity a workflow-origin create will use, or returns the one an
 * earlier attempt of the same step key already chose.
 */
export async function beginProvisioning(
  { book, ports }: RecordCreationDeps,
  origin: WorkflowOrigin,
  subject: {
    name: string
    trackerKey: string | undefined
    workspaceKey: string | null
    orchestratorAgent: string
  }
): Promise<ProvisioningEntry> {
  const existing = book.journal.find(origin.stepKey)
  if (existing) {
    return existing
  }
  const taken = new Set([
    ...book.all().map((record) => record.slug),
    ...book.journal.list().map((entry) => entry.slug)
  ])
  const folder = await planWorkstreamFolder({
    workspaceDir: ports.workspaceDir(),
    slug: workstreamSlug(subject.name, subject.trackerKey),
    takenSlugs: taken
  })
  const entry: ProvisioningEntry = {
    stepKey: origin.stepKey,
    attempt: origin.attempt,
    workstreamId: createWorkstreamId(book.now().getTime()),
    slug: folder.slug,
    folderPath: folder.folderPath,
    orchestratorSessionId: ports.mintOrchestratorSessionId(subject.orchestratorAgent),
    createdAt: book.now().toISOString(),
    name: subject.name,
    workspaceKey: subject.workspaceKey
  }
  await book.journal.begin(entry)
  return entry
}

/**
 * Creates the folder, docs, home workspace and the persisted record. A create without an identity
 * undoes its own partial work on failure; one with a journaled identity leaves what exists, finds
 * each effect by that identity on the next call, and never removes anything it cannot prove unused.
 */
export async function provisionRecord(
  { book, ports }: RecordCreationDeps,
  args: ProvisionRecordArgs
): Promise<ProvisionedRecord> {
  const { name, tracker, details, journaled } = args
  let folder: { slug: string; folderPath: string }
  if (journaled) {
    await ensureWorkstreamFolder(journaled.folderPath)
    folder = { slug: journaled.slug, folderPath: journaled.folderPath }
  } else {
    folder = await createWorkstreamFolder({
      workspaceDir: ports.workspaceDir(),
      slug: workstreamSlug(name, tracker?.key),
      takenSlugs: new Set(book.all().map((record) => record.slug))
    })
  }
  let homeWorkspaceId: string | null = null
  try {
    await seedWorkstreamDocs({ folderPath: folder.folderPath, name, tracker, details })
    const projectGroupId = await ports.ensureProjectGroup(
      workstreamsRootForWorkspaceDir(ports.workspaceDir())
    )
    const found = journaled ? await ports.findFolderWorkspaceByPath?.(folder.folderPath) : null
    const home =
      found ??
      (await ports.createFolderWorkspace({
        projectGroupId,
        name,
        folderPath: folder.folderPath
      }))
    homeWorkspaceId = home.id

    const id = journaled?.workstreamId ?? createWorkstreamId(book.now().getTime())
    const sessionId =
      journaled?.orchestratorSessionId ?? ports.mintOrchestratorSessionId(args.orchestratorAgent)
    const runId =
      (journaled ? ports.findRunByWorkstreamId?.(id) : null) ??
      ports.createRun({
        objective: `Workstream ${name}`,
        coordinatorSessionId: sessionId,
        workstreamId: id
      })
    const at = book.now().toISOString()
    const launchOverrides = normalizeAutomationLaunchOverrides(args.orchestratorLaunchOverrides)
    const record: Workstream = {
      id,
      schemaVersion: 1,
      name,
      slug: folder.slug,
      ownerHostId: book.hostId,
      createdAt: at,
      updatedAt: at,
      archivedAt: null,
      tracker,
      branchBase: workstreamBranchBase(await ports.branchPrefix(folder.folderPath), folder.slug),
      settings: { workerCap: 4, defaultWorkerAgent: null, liaisonEnabled: args.liaisonEnabled },
      home: {
        hostId: book.hostId,
        workspaceKey: folderWorkspaceKey(home.id),
        folderPath: folder.folderPath,
        projectGroupId
      },
      orchestrator: {
        agent: args.orchestratorAgent,
        model: launchOverrides?.model ?? args.orchestratorModel ?? null,
        ...(launchOverrides ? { launchOverrides } : {}),
        agentSessionId: sessionId,
        providerSessionId: null,
        state: 'starting',
        restarts: []
      },
      runId,
      members: [],
      todos: [],
      activity: [],
      anchorRepoId: args.anchorRepoId,
      authorshipTrackedSince: at,
      ...(args.oneOff ? { oneOff: args.oneOff } : {}),
      ...(args.origin ? { origin: args.origin } : {}),
      ...(args.workerBase ? { workerBase: args.workerBase } : {})
    }
    // persisted before the launch so a failed launch never loses the record
    await book.insert(record)
    if (journaled) {
      await book.journal.finish(journaled.stepKey)
    }
    return { id, folder, homeWorkspaceId: home.id }
  } catch (error) {
    if (!journaled) {
      await discardPartialCreate(ports, folder.folderPath, homeWorkspaceId)
    }
    throw error
  }
}

async function discardPartialCreate(
  ports: WorkstreamPorts,
  folderPath: string,
  homeWorkspaceId: string | null
): Promise<void> {
  if (homeWorkspaceId) {
    await ports.removeFolderWorkspace(homeWorkspaceId).catch(() => undefined)
  }
  await rm(folderPath, { recursive: true, force: true }).catch(() => undefined)
}

/** Removes a workstream whose create failed after its record was persisted, and its folder and home workspace. */
export async function rollbackCreatedWorkstream(
  { book, ports }: RecordCreationDeps,
  id: string,
  folderPath: string,
  homeWorkspaceId: string | null,
  hooks: WorkstreamLifecyclePipelineHooks | undefined
): Promise<void> {
  let recordRemoved = false
  await book.serialize(id, async () => {
    const current = book.require(id)
    await hooks?.onWorkstreamClosed?.(current).catch(() => undefined)
    await ports.releaseWorkers?.(current.runId).catch(() => undefined)
    try {
      await book.remove(id)
      recordRemoved = true
    } catch (error) {
      console.warn('[workstreams] could not remove rolled-back workstream record', id, error)
    }
  })
  if (recordRemoved) {
    await discardPartialCreate(ports, folderPath, homeWorkspaceId)
  }
}
