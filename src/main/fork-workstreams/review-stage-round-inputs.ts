import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  LensRoundExtraMember,
  LensRoundRecord,
  ReviewRunState
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type {
  PipelineRun,
  PipelineStage,
  StageRunState
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Member, Workstream } from '../../shared/fork-workstreams/workstream-types'
import { gitExecFileAsync } from '../git/runner'
import { lensRoundError } from './lens-round-locate'
import type { PipelineRuntimeContext } from './pipeline-context'
import {
  isLocalHostId,
  resolveOutputAbsolutePath,
  resolveStageInputsContext
} from './pipeline-stage-helpers'

const TASK_CONTRACTS_OUTPUT = 'taskContracts'
const SPEC_DOCS = ['logic.md', 'tech.md'] as const
const NO_CRITERIA =
  'No task contracts, spec or handoff note was found; review the range against its own intent.'
const NO_COMMITS: Record<string, string> = {}

/** A git member of the workstream that a Review round can read on this host. */
export type ReviewTarget = { member: Member; path: string; head: string }

export function emptyReviewState(): ReviewRunState {
  return {
    entryGate: null,
    rounds: [],
    gates: [],
    greenByMember: {},
    integrationHeadByMember: {},
    stageStartByMember: {}
  }
}

/** Resolves `git merge-base <base> HEAD` in a member's checkout, or null when git cannot. */
export async function readMergeBase(directory: string, base: string): Promise<string | null> {
  try {
    const { stdout } = await gitExecFileAsync(['merge-base', base, 'HEAD'], { cwd: directory })
    return stdout.trim() || null
  } catch {
    return null
  }
}

/** Where a full-mode review starts: the member's merge-base with the workstream base, else the stage start. */
export async function reviewRangeBase(input: {
  read: typeof readMergeBase
  branchBase: string
  path: string
  stageStartByMember: Record<string, string>
  memberKey: string
  fallback: string
}): Promise<string> {
  const mergeBase = await input.read(input.path, input.branchBase)
  return mergeBase ?? input.stageStartByMember[input.memberKey] ?? input.fallback
}

/** What one round launch needs about the members it reviews, each with its own range. */
export type ReviewRoundRanges = {
  member: Member
  memberPath: string
  rangeBase: string
  rangeHead: string
  extraMembers: LensRoundExtraMember[]
}

/** The head each member's round reviewed up to, which a closure round starts from. */
export function reviewedHeads(round: LensRoundRecord, primaryKey: string): Record<string, string> {
  const heads: Record<string, string> = { [primaryKey]: round.rangeHead }
  for (const extra of round.launch?.extraMembers ?? []) {
    heads[extra.memberKey] = extra.rangeHead
  }
  return heads
}

/**
 * Ranges for every member a round covers. Full rounds start at each member's merge-base with the
 * workstream base; closure rounds (`previousHeads` set) start at that member's previously
 * reviewed head, falling back to its stage start.
 */
export async function reviewRoundRanges(input: {
  read: typeof readMergeBase
  branchBase: string
  primary: ReviewTarget
  others: ReviewTarget[]
  stageStartByMember: Record<string, string>
  previousHeads: Record<string, string> | null
}): Promise<ReviewRoundRanges> {
  const baseFor = async (target: ReviewTarget): Promise<string> => {
    const memberKey = target.member.workspaceKey
    if (input.previousHeads) {
      return input.previousHeads[memberKey] ?? input.stageStartByMember[memberKey] ?? target.head
    }
    return reviewRangeBase({
      read: input.read,
      branchBase: input.branchBase,
      path: target.path,
      stageStartByMember: input.stageStartByMember,
      memberKey,
      fallback: target.head
    })
  }
  const extraMembers: LensRoundExtraMember[] = []
  for (const other of input.others) {
    extraMembers.push({
      memberKey: other.member.workspaceKey,
      memberPath: other.path,
      rangeBase: await baseFor(other),
      rangeHead: other.head
    })
  }
  return {
    member: input.primary.member,
    memberPath: input.primary.path,
    rangeBase: await baseFor(input.primary),
    rangeHead: input.primary.head,
    extraMembers
  }
}

function pipelineStartCommits(run: PipelineRun): Record<string, string> {
  for (const stage of run.definition.stages) {
    const commits = run.stages[stage.id]?.startingCommitByMember ?? NO_COMMITS
    if (Object.keys(commits).length > 0) {
      return commits
    }
  }
  return NO_COMMITS
}

async function readTarget(
  ctx: PipelineRuntimeContext,
  workstream: Workstream,
  member: Member
): Promise<ReviewTarget | null> {
  if (!isLocalHostId(member.hostId, workstream.ownerHostId)) {
    return null
  }
  const resolved = await ctx.deps.resolveLocalWorkspace(member.workspaceKey)
  if (resolved?.kind !== 'git') {
    return null
  }
  const head = await ctx.readGitHead(resolved.path)
  return head ? { member, path: resolved.path, head } : null
}

/**
 * Local git members whose HEAD moved since the pipeline's first recorded stage start, or every
 * local git member when none moved. Remote and folder members have no range to review here.
 */
export async function resolveReviewTargets(
  ctx: PipelineRuntimeContext,
  workstream: Workstream,
  run: PipelineRun
): Promise<ReviewTarget[]> {
  const targets: ReviewTarget[] = []
  for (const member of workstream.members) {
    const target = await readTarget(ctx, workstream, member)
    if (target) {
      targets.push(target)
    }
  }
  const baseline = pipelineStartCommits(run)
  const changed = targets.filter((target) => baseline[target.member.workspaceKey] !== target.head)
  return changed.length > 0 ? changed : targets
}

/** The one member whose range rounds review, re-read at its current HEAD. */
export async function resolveReviewTarget(
  ctx: PipelineRuntimeContext,
  workstream: Workstream,
  memberKey: string
): Promise<ReviewTarget | null> {
  const member = workstream.members.find((candidate) => candidate.workspaceKey === memberKey)
  return member ? readTarget(ctx, workstream, member) : null
}

/**
 * Stores a round into the Review state inside the mutate that binds its sessions, and refuses
 * unless it directly follows the latest stored round, so a double start cannot open two rounds.
 */
export function persistReviewRound(state: StageRunState, record: LensRoundRecord): void {
  const review = state.review
  if (!review) {
    throw lensRoundError(
      'review_state_missing',
      'The stage has no review state to store a round in.'
    )
  }
  if ((review.rounds.at(-1)?.round ?? 0) !== record.round - 1) {
    throw lensRoundError('review_round_changed', 'The review rounds changed while a round started.')
  }
  review.rounds.push(record)
}

async function readTextFile(path: string): Promise<string | null> {
  try {
    const text = await readFile(path, 'utf8')
    return text.trim() === '' ? null : text
  } catch {
    return null
  }
}

async function singleMemberPath(
  ctx: PipelineRuntimeContext,
  workstream: Workstream
): Promise<string | null> {
  const [only, second] = workstream.members
  if (!only || second || !isLocalHostId(only.hostId, workstream.ownerHostId)) {
    return null
  }
  return (await ctx.deps.resolveLocalWorkspace(only.workspaceKey))?.path ?? null
}

async function readTaskContracts(
  ctx: PipelineRuntimeContext,
  workstream: Workstream,
  declared: string
): Promise<string | null> {
  const fromFile = await readTextFile(
    resolveOutputAbsolutePath(workstream, declared, await singleMemberPath(ctx, workstream))
  )
  if (fromFile) {
    return fromFile
  }
  const inline = declared.trim()
  return inline.startsWith('[') || inline.startsWith('{') ? declared : null
}

/**
 * What lenses judge the range against: the task contracts an earlier stage published, else the
 * logic and tech specs in the workstream folder plus the previous non-skipped handoff note.
 */
export async function buildReviewCriteria(
  ctx: PipelineRuntimeContext,
  workstream: Workstream,
  run: PipelineRun,
  stage: PipelineStage
): Promise<string> {
  const context = resolveStageInputsContext(run, stage)
  const declared = Object.entries(context.resolvedInputs)
    .find(([key, value]) => key.endsWith(`.${TASK_CONTRACTS_OUTPUT}`) && value !== null)
    ?.at(1)
  if (declared) {
    const contracts = await readTaskContracts(ctx, workstream, declared)
    if (contracts) {
      return contracts
    }
  }
  const sections: string[] = []
  for (const name of SPEC_DOCS) {
    const text = await readTextFile(join(workstream.home.folderPath, name))
    if (text) {
      sections.push(`## ${name}\n${text}`)
    }
  }
  if (context.previousHandoff) {
    sections.push(`## Previous handoff note\n${context.previousHandoff}`)
  }
  return sections.length > 0 ? sections.join('\n\n') : NO_CRITERIA
}
