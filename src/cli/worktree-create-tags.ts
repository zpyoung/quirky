import { randomUUID } from 'node:crypto'
import type { RuntimeStatus } from '../shared/runtime-session-contracts'
import type {
  RuntimeWorktreeCreateResult,
  RuntimeWorktreeSetResult
} from '../shared/runtime-worktree-contracts'
import {
  WORKTREE_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY,
  WORKTREE_TAGS_RUNTIME_CAPABILITY
} from '../shared/worktree-runtime-capabilities'
import { missingCreateTags } from '../shared/worktree-tags/worktree-create-tags'
import { isValidTagName, TAG_NAME_MAX } from '../shared/worktree-tags/worktree-tag-types'
import { getRepeatedStringFlag } from './flags'
import {
  RuntimeClientError,
  RuntimeRpcFailureError,
  type RuntimeClient,
  type RuntimeRpcSuccess
} from './runtime-client'
import { isRequestUnsent } from './runtime/client-error-recovery'
import { quoteCliCommandArgument } from './shell-command-quote'

const LOST_REPLY_CODES = new Set([
  'runtime_unavailable',
  'remote_runtime_unavailable',
  'runtime_timeout'
])
// The replay still has to reach the host before its record of the create expires.
const REPLAY_FLIGHT_MARGIN_MS = 10_000

export function getTagNames(
  flags: Map<string, string | boolean>,
  flag: 'tag' | 'untag' = 'tag'
): string[] {
  const names = getRepeatedStringFlag(flags, flag).map((name) => name.trim())
  if (flags.has(flag) && (names.length === 0 || !names.every(isValidTagName))) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--${flag} requires a name of 1 to ${TAG_NAME_MAX} characters.`
    )
  }
  return names
}

/** Runs before the create, so a host without tags, or one that is offline, makes no checkout. */
export async function requireTagSupport(client: RuntimeClient): Promise<RuntimeStatus> {
  const { result } = await client.call<RuntimeStatus>('status.get')
  if (!result.capabilities?.includes(WORKTREE_TAGS_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Quirky host does not support tags yet. Update Quirky on the execution host, or omit --tag. Nothing was created.'
    )
  }
  return result
}

function isReplyLost(error: unknown): boolean {
  return (
    error instanceof RuntimeClientError &&
    !(error instanceof RuntimeRpcFailureError) &&
    LOST_REPLY_CODES.has(error.code) &&
    !isRequestUnsent(error)
  )
}

/** The host's record of a create is in memory, so only the same process inside its window has it. */
async function canReplay(
  client: RuntimeClient,
  host: RuntimeStatus,
  sentAt: number
): Promise<boolean> {
  const windowMs = (host.worktreeCreateIdempotency?.dedupeTtlMs ?? 0) - REPLAY_FLIGHT_MARGIN_MS
  try {
    const { result } = await client.call<RuntimeStatus>('status.get')
    return result.runtimeId === host.runtimeId && Date.now() - sentAt < windowMs
  } catch {
    return false
  }
}

/** Sends a tagged create. A lost reply is replayed under one key, which returns the same workspace. */
export async function createTaggedWorktree(
  client: RuntimeClient,
  host: RuntimeStatus,
  create: Record<string, unknown> & { repo: string; name: string; tags: string[] }
): Promise<RuntimeRpcSuccess<RuntimeWorktreeCreateResult>> {
  const replayable = host.capabilities?.includes(WORKTREE_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY)
  const params = replayable ? { ...create, clientMutationId: randomUUID() } : create
  const send = () => client.call<RuntimeWorktreeCreateResult>('worktree.create', params)
  const sentAt = Date.now()
  try {
    return await send()
  } catch (error) {
    if (!isReplyLost(error)) {
      throw error
    }
    if (replayable && (await canReplay(client, host, sentAt))) {
      try {
        return await send()
      } catch (replayError) {
        if (!isReplyLost(replayError)) {
          throw replayError
        }
      }
    }
    throw new RuntimeClientError(
      'worktree_create_unconfirmed',
      `Quirky could not confirm whether it created "${create.name}".`,
      {
        nextSteps: [
          // Not filtered by tag: an older host creates the workspace without them.
          `Run quirky worktree list --repo ${quoteCliCommandArgument(create.repo)} --json on the same host and look for "${create.name}".`,
          'Run worktree create again only if it is not listed; repeating it can make a second checkout.'
        ],
        cause: error instanceof Error ? error.message : String(error)
      }
    )
  }
}

/** Confirms the host stored every tag, assigning them when it created the workspace without them. */
export async function confirmCreatedWorktreeTags<T extends { tags?: string[] }>(
  client: RuntimeClient,
  created: { worktreeId: string; worktree: T | undefined; launch?: unknown },
  tags: string[]
): Promise<T | RuntimeWorktreeSetResult['worktree']> {
  const { worktreeId, worktree, launch } = created
  if (worktree && missingCreateTags(worktree.tags, tags).length === 0) {
    return worktree
  }
  const selector = `id:${worktreeId}`
  let cause = 'The host did not store them.'
  try {
    const { result } = await client.call<RuntimeWorktreeSetResult>('worktree.set', {
      worktree: selector,
      addTags: tags
    })
    if (missingCreateTags(result.worktree.tags, tags).length === 0) {
      return worktree ? { ...worktree, tags: result.worktree.tags } : result.worktree
    }
  } catch (error) {
    cause = error instanceof Error ? error.message : String(error)
  }
  const tagFlags = tags.map((name) => `--tag ${quoteCliCommandArgument(name)}`).join(' ')
  throw new RuntimeClientError(
    'worktree_tags_not_assigned',
    `Created ${worktreeId}, but could not assign its tags. ${cause}`,
    {
      worktreeId,
      ...(launch === undefined ? {} : { launch }),
      nextSteps: [
        `Run quirky worktree set --worktree ${quoteCliCommandArgument(selector)} ${tagFlags} to add the tags.`,
        'Do not run worktree create again; it would make a second checkout.'
      ]
    }
  )
}
