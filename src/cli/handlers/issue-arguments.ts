import {
  DECISION_STATUSES,
  ISSUE_CANCEL_REASONS,
  ISSUE_KINDS,
  ISSUE_PRIORITIES,
  ISSUE_STATUSES
} from '../../shared/issues/issue-types'
import type { IssueTarget } from '../../shared/rpc-contract/issues-params'
import { REPEATED_FLAG_SEPARATOR } from '../args'
import type { HandlerContext } from '../dispatch'
import { RuntimeClientError } from '../runtime-client'
import { resolveCurrentWorktreeSelector } from '../selectors'

const WORKTREE_SELECTOR_PREFIX = 'id:'

export function valueFlag(ctx: HandlerContext, name: string): string | undefined {
  if (!ctx.flags.has(name)) {
    return undefined
  }
  const value = ctx.flags.get(name)
  if (typeof value !== 'string' || value.length === 0) {
    throw new RuntimeClientError('invalid_argument', `--${name} requires a value`)
  }
  return value
}

export function requiredFlag(ctx: HandlerContext, name: string): string {
  const value = valueFlag(ctx, name)
  if (value === undefined) {
    throw new RuntimeClientError('invalid_argument', `Missing required --${name}`)
  }
  return value
}

/** Lowercases and maps `test-gap` to `test_gap`, so ledger-style spellings keep working. */
function normalizeEnumValue(value: string): string {
  return value.trim().toLowerCase().replaceAll('-', '_')
}

export function enumFlag<T extends string>(
  ctx: HandlerContext,
  name: string,
  values: readonly T[]
): T | undefined {
  const raw = valueFlag(ctx, name)
  return raw === undefined ? undefined : parseEnum(name, raw, values)
}

function parseEnum<T extends string>(name: string, raw: string, values: readonly T[]): T {
  const normalized = normalizeEnumValue(raw)
  const match = values.find((value) => value === normalized)
  if (!match) {
    throw new RuntimeClientError('invalid_argument', `--${name} must be one of ${values.join('|')}`)
  }
  return match
}

/** Repeated and comma-separated values, so `--label a --label b` and `--label a,b` agree. */
export function listFlag(ctx: HandlerContext, name: string): string[] | undefined {
  const raw = valueFlag(ctx, name)
  if (raw === undefined) {
    return undefined
  }
  return raw
    .split(REPEATED_FLAG_SEPARATOR)
    .flatMap((part) => part.split(','))
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
}

export function enumListFlag<T extends string>(
  ctx: HandlerContext,
  name: string,
  values: readonly T[]
): T[] | undefined {
  return listFlag(ctx, name)?.map((raw) => parseEnum(name, raw, values))
}

export function revisionFlag(ctx: HandlerContext): number | undefined {
  const raw = valueFlag(ctx, 'if-revision')
  if (raw === undefined) {
    return undefined
  }
  const parsed = Number(raw)
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new RuntimeClientError('invalid_argument', '--if-revision must be a positive integer')
  }
  return parsed
}

export function itemId(ctx: HandlerContext): string {
  const id = valueFlag(ctx, 'id')
  if (id) {
    return id
  }
  throw new RuntimeClientError('invalid_argument', 'Missing issue id')
}

export const issueKindFlag = (ctx: HandlerContext) => enumFlag(ctx, 'kind', ISSUE_KINDS)
export const issueStatusFlag = (ctx: HandlerContext) => enumFlag(ctx, 'status', ISSUE_STATUSES)
export const issuePriorityFlag = (ctx: HandlerContext) =>
  enumFlag(ctx, 'priority', ISSUE_PRIORITIES)
export const cancelReasonFlag = (ctx: HandlerContext) =>
  enumFlag(ctx, 'cancel-reason', ISSUE_CANCEL_REASONS)
export const decisionStatusFlag = (ctx: HandlerContext) =>
  enumFlag(ctx, 'status', DECISION_STATUSES)

function explicitTarget(ctx: HandlerContext): IssueTarget | undefined {
  const group = ctx.flags.get('group')
  if (group === true) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--group needs a value here: use --group=<name|id> or --group-selector <name|id>'
    )
  }
  const workspace = valueFlag(ctx, 'workspace')
  const project = valueFlag(ctx, 'project')
  const groupSelector = typeof group === 'string' ? group : valueFlag(ctx, 'group-selector')
  const given = [workspace, project, groupSelector].filter((value) => value !== undefined)
  if (given.length > 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass at most one of --workspace, --project or --group'
    )
  }
  if (workspace !== undefined) {
    return {
      workspace: workspace.startsWith(WORKTREE_SELECTOR_PREFIX) ? workspace.slice(3) : workspace
    }
  }
  if (project !== undefined) {
    return { project }
  }
  return groupSelector !== undefined ? { group: groupSelector } : undefined
}

async function currentWorkspaceTarget(ctx: HandlerContext): Promise<IssueTarget> {
  const selector = await resolveCurrentWorktreeSelector(ctx.cwd, ctx.client)
  return { workspace: selector.slice(WORKTREE_SELECTOR_PREFIX.length) }
}

/** The target named by flags, else the worktree the command runs in. */
export async function issueTarget(ctx: HandlerContext): Promise<IssueTarget> {
  const workspace = valueFlag(ctx, 'workspace')
  if (workspace === 'active' || workspace === 'current') {
    return currentWorkspaceTarget(ctx)
  }
  return explicitTarget(ctx) ?? (await currentWorkspaceTarget(ctx))
}

/**
 * Target for commands that name an issue id, whose prefix already identifies the project; outside
 * any managed worktree the lookup simply goes without one.
 */
export async function optionalIssueTarget(ctx: HandlerContext): Promise<IssueTarget | undefined> {
  const workspace = valueFlag(ctx, 'workspace')
  if (workspace === 'active' || workspace === 'current') {
    return currentWorkspaceTarget(ctx)
  }
  const explicit = explicitTarget(ctx)
  if (explicit) {
    return explicit
  }
  try {
    return await currentWorkspaceTarget(ctx)
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'selector_not_found') {
      return undefined
    }
    throw error
  }
}
