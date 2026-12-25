import { withoutHostPaths } from '../../packages/plugin-sdk/paired-text'
import type {
  ObjectiveRequirement,
  RequirementRevision
} from '../../shared/fork-heimdall-objective/requirement-contract'
import {
  APPROVED_REQUIREMENT_LIMITS,
  approvedRequirementsListParams,
  approvedRequirementsListResult,
  approvedRequirementsReadParams,
  approvedRequirementsReadResult,
  type ApprovedRequirement,
  type ListedObjective
} from '../../shared/plugins/approved-requirements'
import {
  REQUIREMENT_VERDICT_LIMITS,
  requirementVerdictsParams,
  requirementVerdictsResult,
  type JudgedRequirements,
  type RequirementVerdictsResult
} from '../../shared/plugins/requirement-verdicts'
import type { RequirementFiles } from '../fork-heimdall-objective/requirement-files'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { ProjectSourceAccess, type ProjectWorkspaces } from './plugin-project-source-access'
import type { ProjectGrantsSource, ProjectIdentities } from './plugin-project-scopes'

export type ApprovedRequirementsMethod =
  | 'approvedRequirements.list'
  | 'approvedRequirements.read'
  | 'approvedRequirements.verdicts'

export type ObjectiveApproval =
  | { status: 'not-tracked' | 'unreadable' }
  | { status: 'unsupported'; reason: 'contract-version' | 'read-only-storage' }
  | { status: 'awaiting-approval'; changePending: boolean }
  | {
      status: 'approved'
      revision: number
      sourceDigest: string
      changePending: boolean
      sourceChanged: boolean
    }

export type EnrolledObjective = {
  objectiveId: string
  /** The workspace it was enrolled for, which can be gone by now. */
  workspaceId: string
  repoId: string
  createdAtMs: number
  ended: boolean
  /** Read at once, so nothing can change between the check of a grant and the answer. */
  approval: () => ObjectiveApproval
  /** The current revision, or an older one. Null when that one was never approved. */
  revision: (revision?: number) => RequirementRevision | null
  verification: ObjectiveVerification
}

/** Heimdall's own verifier. Only it compares a review with the files, checks and approved text. */
export type ObjectiveVerification = {
  /** Without any recorded review there is nothing the files could change. */
  hasReviews: () => boolean
  readFiles: (deadlineMs: number) => Promise<RequirementFiles>
  /** Judges at once by what is stored now. Null when nothing is approved. */
  judge: (files: RequirementFiles | null, requirementId?: string) => JudgedRequirements | null
}

export type ApprovedRequirementsPort = {
  /** Every objective on this host, or null while Heimdall isn't running here. */
  objectives: () => Promise<EnrolledObjective[] | null>
}

type PageStart = { revision: number; index: number; offset: number }

const PAGE_CURSOR = /^r([1-9]\d{0,14})\.(\d{1,6})\.(\d{1,9})$/
/** Room for everything in an answer that isn't a list entry. */
const ENVELOPE_BYTES = 2048
const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))

/** Lets a plugin read the requirements the owner approved. Nothing here can change or approve one. */
export class PluginApprovedRequirements {
  private readonly access: ProjectSourceAccess

  constructor(
    catalog: (() => Promise<ProjectIdentities>) | undefined,
    private readonly deps: {
      approvedRequirements?: ApprovedRequirementsPort
      projectGrants?: ProjectGrantsSource
    } = {}
  ) {
    this.access = new ProjectSourceAccess('approvedRequirements', catalog, deps.projectGrants)
  }

  async dispatch(
    plugin: ValidDiscoveredPlugin,
    method: ApprovedRequirementsMethod,
    input: unknown,
    check: () => void
  ) {
    if (method === 'approvedRequirements.list') {
      const { projectKey, cursor } = approvedRequirementsListParams.parse(input)
      const objectives = await this.projectObjectives(plugin, projectKey, check)
      return approvedRequirementsListResult.parse(
        objectives ? { state: 'ok', ...listPage(objectives, cursor) } : { state: 'unavailable' }
      )
    }
    if (method === 'approvedRequirements.verdicts') {
      return requirementVerdictsResult.parse(await this.verdicts(plugin, input, check))
    }
    const { projectKey, objectiveId, revision, cursor } =
      approvedRequirementsReadParams.parse(input)
    const objective = await this.projectObjective(plugin, projectKey, objectiveId, check)
    if (!objective) {
      return approvedRequirementsReadResult.parse({ state: 'unavailable' })
    }
    return approvedRequirementsReadResult.parse({
      state: 'ok',
      objectiveId,
      ...readPage(objective, revision, cursor)
    })
  }

  /** Every call checks the grant itself, so there is nothing to end. */
  revokePlugin(_pluginKey: string): void {}

  private async verdicts(
    plugin: ValidDiscoveredPlugin,
    input: unknown,
    check: () => void
  ): Promise<RequirementVerdictsResult> {
    if (plugin.manifest.requires?.['approvedRequirements.verdicts'] !== 1) {
      throw new Error('unsupported_contract')
    }
    const { projectKey, objectiveId, requirementId } = requirementVerdictsParams.parse(input)
    let read: { files: RequirementFiles; workspaceId: string | null } | null = null
    for (;;) {
      const objective = await this.projectObjective(plugin, projectKey, objectiveId, check)
      if (!objective) {
        return { state: 'unavailable' }
      }
      const { workspaceId, verification } = objective
      if (read || objective.approval().status !== 'approved' || !verification.hasReviews()) {
        // These files say nothing about a workspace the objective doesn't have any more.
        const files = read && read.workspaceId !== workspaceId ? unreadFiles() : read?.files
        return {
          state: 'ok',
          objectiveId,
          workspaceId,
          ...judgedNow(objective, files ?? null, requirementId)
        }
      }
      const files =
        workspaceId === null
          ? unreadFiles()
          : await verification.readFiles(REQUIREMENT_VERDICT_LIMITS.readMs)
      // Reading took time, so the grant, the approval and the reviews are looked up again.
      read = { files, workspaceId }
    }
  }

  /** Null while Heimdall isn't running here. Unknown and foreign objectives are refused alike. */
  private async projectObjective(
    plugin: ValidDiscoveredPlugin,
    projectKey: string,
    objectiveId: string,
    check: () => void
  ): Promise<PlacedObjective | null> {
    const objectives = await this.projectObjectives(plugin, projectKey, check)
    const objective = objectives?.find((each) => each.objectiveId === objectiveId)
    if (objectives && !objective) {
      throw new Error('scope_denied')
    }
    return objective ?? null
  }

  /** The project's objectives, newest first. Nothing awaits between the last check and the answer. */
  private async projectObjectives(
    plugin: ValidDiscoveredPlugin,
    projectKey: string,
    check: () => void
  ): Promise<PlacedObjective[] | null> {
    await this.access.projectWorkspaces(plugin, projectKey, check)
    const objectives = (await this.deps.approvedRequirements?.objectives()) ?? null
    // Opening Heimdall takes time, in which a grant can end or a workspace change its project.
    const places = await this.access.projectWorkspaces(plugin, projectKey, check)
    return (
      objectives
        ?.flatMap((objective) => {
          const workspaceId = placeIn(places, objective)
          return workspaceId === undefined ? [] : [{ ...objective, workspaceId }]
        })
        .toSorted((left, right) => (isBefore(left, right) ? -1 : 1)) ?? null
    )
  }
}

type PlacedObjective = Omit<EnrolledObjective, 'workspaceId'> & { workspaceId: string | null }
type ListPosition = Pick<EnrolledObjective, 'createdAtMs' | 'objectiveId'>

/** Null for a removed worktree, undefined for an objective that isn't surely this project's. */
function placeIn(
  { workspaceIds, soleRepoIds }: ProjectWorkspaces,
  { workspaceId, repoId, ended }: EnrolledObjective
): string | null | undefined {
  if (workspaceId.startsWith('folder:')) {
    return workspaceIds.includes(workspaceId) ? workspaceId : undefined
  }
  if (soleRepoIds.includes(repoId)) {
    return workspaceIds.includes(workspaceId) ? workspaceId : null
  }
  // Another project can have reused the path of an objective that has ended.
  return !ended && workspaceIds.includes(workspaceId) ? workspaceId : undefined
}

function isBefore(left: ListPosition, right: ListPosition): boolean {
  return left.createdAtMs === right.createdAtMs
    ? left.objectiveId < right.objectiveId
    : left.createdAtMs > right.createdAtMs
}

function listPage(objectives: readonly PlacedObjective[], cursor: string | undefined) {
  const after = cursor === undefined ? null : listPosition(cursor)
  const rest = after ? objectives.filter((each) => isBefore(after, each)) : objectives
  const page: ListedObjective[] = []
  let bytes = ENVELOPE_BYTES
  for (const { objectiveId, workspaceId, ended, approval } of rest) {
    const row = { objectiveId, workspaceId, ...approvalFields(approval()), ended }
    bytes += jsonBytes(row) + 1
    if (
      page.length === APPROVED_REQUIREMENT_LIMITS.objectives ||
      (page.length > 0 && bytes > APPROVED_REQUIREMENT_LIMITS.pageBytes)
    ) {
      break
    }
    page.push(row)
  }
  const last = page.length < rest.length ? rest[page.length - 1] : undefined
  return { objectives: page, cursor: last ? `${last.createdAtMs}.${last.objectiveId}` : null }
}

function listPosition(cursor: string): ListPosition {
  const [, createdAtMs, objectiveId] = /^(\d{1,15})\.(.+)$/.exec(cursor) ?? []
  if (!createdAtMs || !objectiveId) {
    throw new Error('invalid_cursor')
  }
  return { createdAtMs: Number(createdAtMs), objectiveId }
}

function approvalFields(approval: ObjectiveApproval) {
  return {
    status: approval.status,
    ...(approval.status === 'unsupported' ? { unsupportedReason: approval.reason } : {}),
    revision: approval.status === 'approved' ? approval.revision : null,
    sourceDigest: approval.status === 'approved' ? approval.sourceDigest : null,
    changePending: 'changePending' in approval && approval.changePending,
    sourceChanged: approval.status === 'approved' && approval.sourceChanged
  }
}

const unreadFiles = (): RequirementFiles => ({ tree: null, read: 'failed', asOfMs: Date.now() })

/** Without a wait, so nothing can land between what was looked up and the answer. */
function judgedNow(
  { approval: readApproval, verification }: PlacedObjective,
  files: RequirementFiles | null,
  requirementId: string | undefined
) {
  const read = {
    asOfMs: files?.asOfMs ?? Date.now(),
    workspaceRead: files?.read ?? ('not_needed' as const)
  }
  const nothing: JudgedRequirements = {
    requirements: [],
    ...(requirementId === undefined ? {} : { history: { entries: [], earlierOmitted: 0 } })
  }
  const approval = readApproval()
  if (approval.status !== 'approved') {
    return { ...approvalFields(approval), ...read, ...nothing }
  }
  try {
    const judged = verification.judge(files, requirementId) ?? nothing
    return { ...approvalFields(approval), ...read, ...judged }
  } catch {
    return { ...approvalFields({ status: 'unreadable' }), ...read, ...nothing }
  }
}

function readPage(
  objective: PlacedObjective,
  requested: number | undefined,
  cursor: string | undefined
) {
  const start = cursor === undefined ? null : pageStart(cursor)
  if (start && requested !== undefined && start.revision !== requested) {
    throw new Error('invalid_cursor')
  }
  const approval = objective.approval()
  const nothing = { current: true, requirements: [], cursor: null }
  if (approval.status !== 'approved') {
    return { ...approvalFields(approval), ...nothing }
  }
  let stored: RequirementRevision | null
  try {
    stored = objective.revision(start?.revision ?? requested)
  } catch {
    return { ...approvalFields({ status: 'unreadable' }), ...nothing }
  }
  if (!stored) {
    throw new Error(start ? 'invalid_cursor' : 'revision_not_found')
  }
  return {
    ...approvalFields(approval),
    // An older revision answers as itself, so its pages still belong together.
    revision: stored.revision,
    sourceDigest: stored.sourceDigest,
    current: stored.revision === approval.revision,
    ...requirementPage(stored, start ?? { revision: stored.revision, index: 0, offset: 0 })
  }
}

function pageStart(cursor: string): PageStart {
  const [, revision, index, offset] = PAGE_CURSOR.exec(cursor) ?? []
  if (!revision || !index || !offset) {
    throw new Error('invalid_cursor')
  }
  return { revision: Number(revision), index: Number(index), offset: Number(offset) }
}

function requirementPage({ requirements }: RequirementRevision, start: PageStart) {
  if (start.offset >= (requirements[start.index]?.text.length ?? 0)) {
    throw new Error('invalid_cursor')
  }
  const page: ApprovedRequirement[] = []
  let room = APPROVED_REQUIREMENT_LIMITS.pageBytes - ENVELOPE_BYTES
  let { index, offset } = start
  while (index < requirements.length) {
    const requirement = requirements[index]!
    const entry = { ...withoutText(requirement), offset, more: true, text: '' }
    room -= jsonBytes(entry) + 1
    entry.text = leadingText(requirement.text, offset, room)
    if (entry.text === '') {
      break
    }
    room -= jsonBytes(entry.text) - 2
    offset += entry.text.length
    entry.more = offset < requirement.text.length
    page.push(entry)
    if (entry.more) {
      break
    }
    index += 1
    offset = 0
  }
  return {
    requirements: page,
    cursor: index < requirements.length ? `r${start.revision}.${index}.${offset}` : null
  }
}

/** As much of the text as fits, never ending inside a character. */
function leadingText(text: string, offset: number, bytes: number): string {
  let end = offset
  let used = 0
  while (end < text.length) {
    const character = String.fromCodePoint(text.codePointAt(end)!)
    used += jsonBytes(character) - 2
    if (used > bytes) {
      break
    }
    end += character.length
  }
  return text.slice(offset, end)
}

/** Each field is named, so what Heimdall stores next to them later never leaves with them. */
function withoutText({ id, kind, required, digest, verification, source }: ObjectiveRequirement) {
  return {
    id,
    kind,
    required,
    digest,
    verificationWording: verification,
    source: {
      kind: source.kind,
      sourceId: shownName(source.sourceId),
      revision: source.revision === null ? null : shownName(source.revision),
      range: source.range
        ? { startLine: source.range.startLine, endLine: source.range.endLine }
        : null,
      digest: source.digest,
      itemDigest: source.itemDigest
    }
  }
}

/** Sources are named in free text, which can hold a title or say where a file is on this host. */
function shownName(name: string): string | null {
  return name.length <= APPROVED_REQUIREMENT_LIMITS.sourceId &&
    !/\s|^[/~\\]|^file:|^[A-Za-z]:[\\/]/i.test(name) &&
    withoutHostPaths(name) === name
    ? name
    : null
}
